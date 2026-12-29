import { Chess } from 'chess.js';
import type { WebSocket } from 'ws';
import type {
  AIProvider,
  MatchDTO,
  MatchErrorMeta,
  MatchResult,
  MatchStatus,
  MoveDTO,
  ServerWsEvent,
  ThinkingState,
} from '../shared/types.ts';
import { INITIAL_FEN, PROVIDER_CATALOG } from '../shared/types.ts';
import { generateId, scrubSecrets } from './crypto.ts';
import { exchangeFirebaseRefreshToken } from './firebaseAdmin.ts';
import {
  FirestoreRepoError,
  commitMoveAndMatchAtomically,
  findConnectionByIdForUser,
  findMatchById,
  listMatchMoves,
  resolveConnectionApiKey,
  toMatchDTO,
  toMoveDTO,
  updateMatchFields,
  type MatchDoc,
  type MoveDoc,
} from './firestoreRepo.ts';
import { ProviderApiError, classifyProviderError, requestProviderMove } from './providers.ts';

const MAX_MOVE_ATTEMPTS = 3;
const NETWORK_RETRY_DELAY_MS = 2000;
const MAX_NETWORK_RETRIES = 1;
const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;

interface ActiveRunner {
  ownerUid: string;
  idToken: string;
  idTokenExpiresAtMs: number;
  refreshToken: string | null;
  paused: boolean;
  aborted: boolean;
  inFlight: boolean;
  thinking: ThinkingState | null;
  promise: Promise<void> | null;
}

const runners = new Map<string, ActiveRunner>();
// Synchronous lock prevents duplicate runner loops even when two /start calls arrive concurrently.
const startingLocks = new Set<string>();
const rooms = new Map<string, Set<WebSocket>>();

export function getSpectatorCount(matchId: string): number {
  return rooms.get(matchId)?.size ?? 0;
}

export function getThinkingState(matchId: string): ThinkingState | null {
  return runners.get(matchId)?.thinking ?? null;
}

export function hasActiveRunner(matchId: string): boolean {
  const runner = runners.get(matchId);
  return Boolean(runner && !runner.paused && !runner.aborted);
}

/** Reads JWT exp claim without signature validation (used solely to schedule proactive refresh). */
function getJwtExpiryMs(token: string): number {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return Date.now() + 50 * 60 * 1000;
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson) as { exp?: unknown };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {
    // Non-JWT test token or malformed payload; default to 50 min window
  }
  return Date.now() + 50 * 60 * 1000;
}

function wipeRunnerTokens(runner: ActiveRunner): void {
  runner.refreshToken = null;
}

/**
 * Refreshes the verified Firebase ID token (and optional in-memory refresh token) used
 * by any active background AI-vs-AI matches owned by `uid`, keeping matches alive
 * seamlessly both when the browser tab is open AND after it is closed.
 */
export function updateOwnerTokenForRunners(
  uid: string,
  idToken: string,
  refreshToken?: string | null,
): void {
  if (!uid || !idToken) return;
  const expiresAtMs = getJwtExpiryMs(idToken);
  for (const runner of runners.values()) {
    if (runner.ownerUid === uid && !runner.paused && !runner.aborted) {
      runner.idToken = idToken;
      runner.idTokenExpiresAtMs = expiresAtMs;
      if (refreshToken && refreshToken.length >= 20) {
        runner.refreshToken = refreshToken;
      }
    }
  }
}

/** Clears in-memory refresh tokens for a user when they explicitly click Sign Out. */
export function clearOwnerRefreshTokens(uid: string): void {
  if (!uid) return;
  for (const runner of runners.values()) {
    if (runner.ownerUid === uid) {
      wipeRunnerTokens(runner);
    }
  }
}

function isUnauthenticatedError(err: unknown): boolean {
  return (
    err instanceof FirestoreRepoError &&
    (err.httpStatus === 401 || err.code === 'UNAUTHENTICATED')
  );
}

async function ensureFreshRunnerToken(
  runner: ActiveRunner,
  forceRefresh = false,
): Promise<boolean> {
  const needsRefresh =
    forceRefresh || runner.idTokenExpiresAtMs - Date.now() <= TOKEN_REFRESH_BUFFER_MS;
  if (!needsRefresh) return true;
  if (!runner.refreshToken) return !forceRefresh;

  try {
    const refreshed = await exchangeFirebaseRefreshToken(runner.refreshToken, runner.ownerUid);
    runner.idToken = refreshed.idToken;
    runner.refreshToken = refreshed.refreshToken;
    runner.idTokenExpiresAtMs = refreshed.expiresAtMs;
    return true;
  } catch {
    wipeRunnerTokens(runner);
    return false;
  }
}

async function withRunnerAuth<T>(
  runner: ActiveRunner,
  op: (idToken: string) => Promise<T>,
): Promise<T> {
  await ensureFreshRunnerToken(runner, false);
  try {
    return await op(runner.idToken);
  } catch (err) {
    if (isUnauthenticatedError(err) && runner.refreshToken) {
      const ok = await ensureFreshRunnerToken(runner, true);
      if (ok) {
        return await op(runner.idToken);
      }
    }
    throw err;
  }
}

export function joinMatchRoom(matchId: string, ws: WebSocket): void {
  let set = rooms.get(matchId);
  if (!set) {
    set = new Set();
    rooms.set(matchId, set);
  }
  set.add(ws);
  broadcast(matchId, { type: 'match:spectators', count: set.size });
}

export function leaveMatchRoom(matchId: string, ws: WebSocket): void {
  const set = rooms.get(matchId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) {
    rooms.delete(matchId);
  } else {
    broadcast(matchId, { type: 'match:spectators', count: set.size });
  }
}

export function broadcast(matchId: string, event: ServerWsEvent): void {
  const set = rooms.get(matchId);
  if (!set || set.size === 0) return;
  const payload = JSON.stringify(event);
  for (const ws of set) {
    if (ws.readyState === 1 /* OPEN */) {
      try {
        ws.send(payload);
      } catch {
        // Ignore broken sockets; close handler removes them
      }
    }
  }
}

export function enrichMatchDTO(match: MatchDTO): MatchDTO {
  return {
    ...match,
    spectatorCount: getSpectatorCount(match.id),
    runnerActive: hasActiveRunner(match.id),
  };
}

export interface ValidatedMove {
  san: string;
  uci: string;
  from: string;
  to: string;
  promotion: string | null;
  fenAfter: string;
}

export function validateAndNormalizeMove(
  chess: Chess,
  proposed: string,
): ValidatedMove | null {
  const candidate = proposed.trim().replace(/[!?]+$/g, '').replace(/\.$/g, '');
  if (!candidate) return null;

  const legalVerbose = chess.moves({ verbose: true });

  // 1. Exact SAN match
  const exact = legalVerbose.find((m) => m.san === candidate);
  if (exact) {
    const applied = chess.move(exact.san);
    return {
      san: applied.san,
      uci: `${applied.from}${applied.to}${applied.promotion ?? ''}`,
      from: applied.from,
      to: applied.to,
      promotion: applied.promotion ?? null,
      fenAfter: chess.fen(),
    };
  }

  // 2. Unambiguous case-insensitive SAN match (e.g., "o-o" or "nf3")
  const normalized = candidate.replace(/0/g, 'O').toLowerCase();
  const ciMatches = legalVerbose.filter((m) => m.san.toLowerCase() === normalized);
  if (ciMatches.length === 1) {
    const applied = chess.move(ciMatches[0].san);
    return {
      san: applied.san,
      uci: `${applied.from}${applied.to}${applied.promotion ?? ''}`,
      from: applied.from,
      to: applied.to,
      promotion: applied.promotion ?? null,
      fenAfter: chess.fen(),
    };
  }

  // 3. Unambiguous SAN match ignoring trailing check/checkmate suffix (+ or #)
  // Handles AI replies like "Qh4" or "Qh4+" when the authoritative legal SAN is "Qh4#".
  const stripCheckSuffix = (s: string) => s.replace(/[+#]+$/g, '');
  const bareNormalized = stripCheckSuffix(normalized);
  if (bareNormalized) {
    const bareMatches = legalVerbose.filter(
      (m) => stripCheckSuffix(m.san.toLowerCase()) === bareNormalized,
    );
    if (bareMatches.length === 1) {
      const applied = chess.move(bareMatches[0].san);
      return {
        san: applied.san,
        uci: `${applied.from}${applied.to}${applied.promotion ?? ''}`,
        from: applied.from,
        to: applied.to,
        promotion: applied.promotion ?? null,
        fenAfter: chess.fen(),
      };
    }
  }

  // 4. UCI format match (e.g., "e2e4", "e7e8q")
  const uciMatch = candidate.toLowerCase().match(/^([a-h][1-8])([a-h][1-8])([qrbn])?$/);
  if (uciMatch) {
    const [, from, to, promo] = uciMatch;
    const found = legalVerbose.find(
      (m) => m.from === from && m.to === to && (!promo || m.promotion === promo),
    );
    if (found) {
      const applied = chess.move({ from, to, promotion: promo || found.promotion });
      return {
        san: applied.san,
        uci: `${applied.from}${applied.to}${applied.promotion ?? ''}`,
        from: applied.from,
        to: applied.to,
        promotion: applied.promotion ?? null,
        fenAfter: chess.fen(),
      };
    }
  }

  return null;
}

export function rebuildChessForMatch(matchDoc: MatchDoc, moveDocs: MoveDoc[]): Chess {
  if (moveDocs.length === 0) {
    if (matchDoc.currentFen && matchDoc.currentFen !== INITIAL_FEN) {
      try {
        return new Chess(matchDoc.currentFen);
      } catch {
        return new Chess();
      }
    }
    return new Chess();
  }
  const chess = new Chess();
  for (const mv of moveDocs) {
    try {
      chess.move(mv.san);
    } catch {
      // Fallback if historical PGN state diverges
      chess.load(mv.fenAfter);
    }
  }
  return chess;
}

export function determineGameEnd(
  chess: Chess,
  maxPlies: number,
  plyCount: number,
): { result: MatchResult; reason: string } | null {
  const legalCount = chess.moves().length;
  if (chess.isCheckmate() || (chess.inCheck() && legalCount === 0)) {
    const winner = chess.turn() === 'w' ? 'Black' : 'White';
    return {
      result: chess.turn() === 'w' ? '0-1' : '1-0',
      reason: `Checkmate — ${winner} wins.`,
    };
  }
  if (chess.isStalemate() || (!chess.inCheck() && legalCount === 0)) {
    return { result: '1/2-1/2', reason: 'Draw by stalemate.' };
  }
  if (chess.isInsufficientMaterial()) {
    return { result: '1/2-1/2', reason: 'Draw by insufficient material.' };
  }
  if (chess.isThreefoldRepetition()) {
    return { result: '1/2-1/2', reason: 'Draw by threefold repetition.' };
  }
  if (chess.isDrawByFiftyMoves()) {
    return { result: '1/2-1/2', reason: 'Draw by fifty-move rule.' };
  }
  if (chess.isDraw()) {
    return { result: '1/2-1/2', reason: 'Draw by chess rules.' };
  }
  if (plyCount >= maxPlies) {
    return {
      result: '1/2-1/2',
      reason: `Draw — reached configured match limit of ${maxPlies} plies.`,
    };
  }
  return null;
}

function sleep(ms: number, shouldStop: () => boolean): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const step = 100;
    let elapsed = 0;
    const timer = setInterval(() => {
      elapsed += step;
      if (elapsed >= ms || shouldStop()) {
        clearInterval(timer);
        resolve();
      }
    }, step);
  });
}

async function updateMatchStatusInDb(
  matchId: string,
  fields: {
    status: MatchStatus;
    errorMessage?: string | null;
    errorMeta?: MatchErrorMeta | null;
    result?: MatchResult;
    resultReason?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
  },
  idToken: string,
  expectedUpdateTime?: string,
): Promise<MatchDTO> {
  const patch: Parameters<typeof updateMatchFields>[1] = {
    status: fields.status,
    errorMessage: fields.errorMessage ?? null,
    errorMeta: fields.errorMeta ?? null,
  };
  if (fields.result !== undefined) patch.result = fields.result;
  if (fields.resultReason !== undefined) patch.resultReason = fields.resultReason;
  if (fields.startedAt !== undefined) patch.startedAt = fields.startedAt;
  if (fields.completedAt !== undefined) patch.completedAt = fields.completedAt;

  const updated = await updateMatchFields(matchId, patch, idToken, {
    expectedUpdateTime,
  });
  return enrichMatchDTO(toMatchDTO(updated.doc));
}

export async function reconcileMatchIfGameOver(
  matchId: string,
  idToken?: string | null,
): Promise<MatchDTO | null> {
  const existing = await findMatchById(matchId, idToken);
  if (!existing || existing.doc.status === 'completed' || existing.doc.status === 'aborted') {
    return null;
  }
  // Only the authenticated owner can commit a reconciled terminal status to Firestore.
  if (!idToken) {
    return null;
  }
  const moveDocs = await listMatchMoves(matchId, idToken);
  const chess = rebuildChessForMatch(existing.doc, moveDocs);
  const effectivePlies = moveDocs.length > 0 ? moveDocs.length : existing.doc.moveCount;
  const gameEnd = determineGameEnd(chess, existing.doc.maxPlies, effectivePlies);
  if (!gameEnd) {
    return null;
  }

  const runner = runners.get(matchId);
  if (runner) {
    runner.paused = true;
    runner.thinking = null;
    wipeRunnerTokens(runner);
  }

  const done = await updateMatchStatusInDb(
    matchId,
    {
      status: 'completed',
      result: gameEnd.result,
      resultReason: gameEnd.reason,
      completedAt: existing.doc.completedAt ?? new Date().toISOString(),
      errorMessage: null,
      errorMeta: null,
    },
    idToken,
    existing.updateTime,
  );
  broadcast(matchId, { type: 'match:thinking', thinking: null });
  broadcast(matchId, { type: 'match:status', match: done });
  return done;
}

function buildErrorMetaFromError(
  err: unknown,
  color: 'w' | 'b',
  provider: AIProvider,
  model: string,
  apiKey?: string,
): { error: ProviderApiError; meta: MatchErrorMeta } {
  const apiError =
    err instanceof ProviderApiError
      ? err
      : classifyProviderError({
          provider,
          model,
          rawMessage: scrubSecrets(err instanceof Error ? err.message : String(err), apiKey ? [apiKey] : []),
          apiKey,
        });

  const meta: MatchErrorMeta = {
    kind: apiError.kind,
    color,
    provider: apiError.provider,
    model: apiError.model,
    quotaLimit: apiError.quotaLimit ?? null,
    retryAfterMs:
      typeof apiError.retryAfterMs === 'number' && Number.isFinite(apiError.retryAfterMs)
        ? Math.max(0, Math.round(apiError.retryAfterMs))
        : null,
    retryAt: apiError.retryAt ?? null,
    isDailyQuota: Boolean(apiError.isDailyQuota),
  };
  return { error: apiError, meta };
}

async function promoteFallbackForSide(
  matchDoc: MatchDoc,
  color: 'w' | 'b',
  runner: ActiveRunner,
  expectedUpdateTime?: string,
): Promise<
  | {
      promoted: true;
      fromProvider: AIProvider;
      fromModel: string;
      toProvider: AIProvider;
      toModel: string;
      updatedMatch: MatchDTO;
    }
  | { promoted: false; reason: string }
> {
  const isWhite = color === 'w';
  const currentConnId = isWhite ? matchDoc.whiteConnectionId : matchDoc.blackConnectionId;
  const currentProvider = isWhite ? matchDoc.whiteProvider : matchDoc.blackProvider;
  const currentModel = isWhite ? matchDoc.whiteModel : matchDoc.blackModel;

  const fbConnId = isWhite
    ? matchDoc.whiteFallbackConnectionId
    : matchDoc.blackFallbackConnectionId;
  const fbProvider = isWhite ? matchDoc.whiteFallbackProvider : matchDoc.blackFallbackProvider;
  const fbModel = isWhite ? matchDoc.whiteFallbackModel : matchDoc.blackFallbackModel;

  if (!fbConnId || !fbModel) {
    return { promoted: false, reason: 'No fallback configured.' };
  }
  if (fbConnId === currentConnId && fbModel === currentModel) {
    return { promoted: false, reason: 'Fallback matches the active model.' };
  }

  const fbConn = await withRunnerAuth(runner, (tok) =>
    findConnectionByIdForUser(matchDoc.userId, fbConnId, tok),
  );
  if (!fbConn) {
    return { promoted: false, reason: 'Configured fallback connection is no longer available.' };
  }

  try {
    resolveConnectionApiKey(fbConn);
  } catch {
    return {
      promoted: false,
      reason: 'Configured fallback API key could not be decrypted. Re-save it in Providers.',
    };
  }

  // Promote fallback to active player and clear fallback slot so we cannot bounce infinitely.
  // Board position (currentFen, pgn, turn, moveCount) and moves history remain untouched.
  const patch: Parameters<typeof updateMatchFields>[1] = isWhite
    ? {
        whiteConnectionId: fbConn.id,
        whiteProvider: fbConn.provider,
        whiteModel: fbModel,
        whiteLabel: fbConn.label,
        whiteFallbackConnectionId: null,
        whiteFallbackProvider: null,
        whiteFallbackModel: null,
        whiteFallbackLabel: null,
        errorMessage: null,
        errorMeta: null,
      }
    : {
        blackConnectionId: fbConn.id,
        blackProvider: fbConn.provider,
        blackModel: fbModel,
        blackLabel: fbConn.label,
        blackFallbackConnectionId: null,
        blackFallbackProvider: null,
        blackFallbackModel: null,
        blackFallbackLabel: null,
        errorMessage: null,
        errorMeta: null,
      };

  const updated = await withRunnerAuth(runner, (tok) =>
    updateMatchFields(matchDoc.id, patch, tok, { expectedUpdateTime }),
  );
  return {
    promoted: true,
    fromProvider: currentProvider,
    fromModel: currentModel,
    toProvider: fbProvider ?? fbConn.provider,
    toModel: fbModel,
    updatedMatch: enrichMatchDTO(toMatchDTO(updated.doc)),
  };
}

export async function startOrResumeMatch(
  matchId: string,
  idToken: string,
  refreshToken?: string | null,
): Promise<MatchDTO> {
  // Synchronous single-runner lock prevents duplicate loops during concurrent /start calls.
  if (startingLocks.has(matchId)) {
    const current = await findMatchById(matchId, idToken);
    if (!current) throw new Error('Match not found.');
    return enrichMatchDTO(toMatchDTO(current.doc));
  }

  const preExisting = runners.get(matchId);
  if (preExisting && preExisting.promise && !preExisting.paused && !preExisting.aborted) {
    preExisting.idToken = idToken;
    preExisting.idTokenExpiresAtMs = getJwtExpiryMs(idToken);
    if (refreshToken && refreshToken.length >= 20) {
      preExisting.refreshToken = refreshToken;
    }
    const current = await findMatchById(matchId, idToken);
    if (!current) throw new Error('Match not found.');
    return enrichMatchDTO(toMatchDTO(current.doc));
  }

  startingLocks.add(matchId);
  try {
    const found = await findMatchById(matchId, idToken);
    if (!found) throw new Error('Match not found.');
    const doc = found.doc;
    if (doc.status === 'completed' || doc.status === 'aborted') {
      throw new Error(`Match is already ${doc.status} and cannot be resumed.`);
    }

    // Synchronously verify the board is not already at checkmate/stalemate/draw/max-plies
    // before flipping status to running or calling any AI provider.
    const finalized = await reconcileMatchIfGameOver(matchId, idToken);
    if (finalized) {
      return finalized;
    }

    if (!doc.whiteConnectionId || !doc.blackConnectionId) {
      throw new Error('Both AI provider connections must still exist to run this match.');
    }

    // Re-check after awaits just in case another runner state settled
    const existingRunner = runners.get(matchId);
    if (existingRunner && existingRunner.promise && !existingRunner.paused && !existingRunner.aborted) {
      existingRunner.idToken = idToken;
      existingRunner.idTokenExpiresAtMs = getJwtExpiryMs(idToken);
      if (refreshToken && refreshToken.length >= 20) {
        existingRunner.refreshToken = refreshToken;
      }
      return enrichMatchDTO(toMatchDTO(doc));
    }

    const runner: ActiveRunner = {
      ownerUid: doc.userId,
      idToken,
      idTokenExpiresAtMs: getJwtExpiryMs(idToken),
      refreshToken: refreshToken && refreshToken.length >= 20 ? refreshToken : null,
      paused: false,
      aborted: false,
      inFlight: false,
      thinking: null,
      promise: null,
    };
    runners.set(matchId, runner);

    const startedAt = doc.startedAt || new Date().toISOString();
    let updated: MatchDTO;
    try {
      updated = await updateMatchStatusInDb(
        matchId,
        {
          status: 'running',
          errorMessage: null,
          errorMeta: null,
          startedAt,
        },
        idToken,
        found.updateTime,
      );
    } catch (err) {
      wipeRunnerTokens(runner);
      if (runners.get(matchId) === runner) {
        runners.delete(matchId);
      }
      throw err;
    }
    broadcast(matchId, { type: 'match:status', match: updated });

    runner.promise = runMatchLoop(matchId, runner)
      .catch((err) => {
        if (isUnauthenticatedError(err)) {
          broadcast(matchId, {
            type: 'match:error',
            message:
              'Your match session could not be refreshed automatically. Your latest move is safely saved in Cloud Firestore — reopen the match and click Resume Match.',
            errorMeta: null,
            match: { ...updated, runnerActive: false },
          });
        }
        // Avoid unhandled rejection for transient loop termination
      })
      .finally(() => {
        runner.inFlight = false;
        runner.thinking = null;
        wipeRunnerTokens(runner);
        if (runners.get(matchId) === runner) {
          broadcast(matchId, { type: 'match:thinking', thinking: null });
          runners.delete(matchId);
        }
      });

    return updated;
  } finally {
    startingLocks.delete(matchId);
  }
}

export async function pauseMatch(matchId: string, idToken: string): Promise<MatchDTO> {
  const existing = await findMatchById(matchId, idToken);
  if (!existing) {
    throw new Error('Match not found.');
  }
  // Never overwrite a completed or aborted match back to paused
  if (existing.doc.status === 'completed' || existing.doc.status === 'aborted') {
    return enrichMatchDTO(toMatchDTO(existing.doc));
  }
  const runner = runners.get(matchId);
  if (runner) {
    runner.paused = true;
    runner.thinking = null;
    runner.idToken = idToken;
    runner.idTokenExpiresAtMs = getJwtExpiryMs(idToken);
    wipeRunnerTokens(runner);
  }
  const updated = await updateMatchStatusInDb(
    matchId,
    {
      status: 'paused',
      errorMessage: null,
      errorMeta: null,
    },
    idToken,
  );
  broadcast(matchId, { type: 'match:thinking', thinking: null });
  broadcast(matchId, { type: 'match:status', match: updated });
  return updated;
}

export async function abortMatch(matchId: string, idToken: string): Promise<MatchDTO> {
  const existing = await findMatchById(matchId, idToken);
  if (!existing) {
    throw new Error('Match not found.');
  }
  // Preserve final result & status if game already finished by checkmate/draw
  if (existing.doc.status === 'completed' || existing.doc.status === 'aborted') {
    return enrichMatchDTO(toMatchDTO(existing.doc));
  }
  const runner = runners.get(matchId);
  if (runner) {
    runner.aborted = true;
    runner.thinking = null;
    runner.idToken = idToken;
    runner.idTokenExpiresAtMs = getJwtExpiryMs(idToken);
    wipeRunnerTokens(runner);
  }
  const now = new Date().toISOString();
  const updated = await updateMatchStatusInDb(
    matchId,
    {
      status: 'aborted',
      result: null,
      resultReason: 'Match ended by host.',
      completedAt: now,
      errorMessage: null,
      errorMeta: null,
    },
    idToken,
  );
  broadcast(matchId, { type: 'match:thinking', thinking: null });
  broadcast(matchId, { type: 'match:status', match: updated });
  return updated;
}

export function stopAllActiveMatches(): void {
  for (const runner of runners.values()) {
    runner.paused = true;
    wipeRunnerTokens(runner);
  }
}

export async function waitForMatchRunner(matchId: string): Promise<void> {
  const runner = runners.get(matchId);
  if (runner?.promise) {
    await runner.promise;
  }
}

async function runMatchLoop(matchId: string, runner: ActiveRunner): Promise<void> {
  const fallbackUsedByPly = new Map<
    string,
    { fromProvider: AIProvider; fromModel: string; toProvider: AIProvider; toModel: string }
  >();

  while (!runner.paused && !runner.aborted && runners.get(matchId) === runner) {
    const matchWithMeta = await withRunnerAuth(runner, (tok) => findMatchById(matchId, tok));
    if (!matchWithMeta || matchWithMeta.doc.status !== 'running') {
      return;
    }
    const matchDoc = matchWithMeta.doc;

    // Rebuild authoritative Chess instance including move history for threefold repetition detection
    const moveDocs = await withRunnerAuth(runner, (tok) => listMatchMoves(matchId, tok));
    const chess = rebuildChessForMatch(matchDoc, moveDocs);
    const effectivePlies = moveDocs.length > 0 ? moveDocs.length : matchDoc.moveCount;

    // Check if the game has already ended before requesting any AI move
    const gameEnd = determineGameEnd(chess, matchDoc.maxPlies, effectivePlies);
    if (gameEnd || chess.isGameOver() || chess.moves().length === 0) {
      const finalEnd = gameEnd ?? {
        result: '1/2-1/2' as MatchResult,
        reason: 'Draw by chess rules.',
      };
      const done = await withRunnerAuth(runner, (tok) =>
        updateMatchStatusInDb(
          matchId,
          {
            status: 'completed',
            result: finalEnd.result,
            resultReason: finalEnd.reason,
            completedAt: new Date().toISOString(),
            errorMessage: null,
            errorMeta: null,
          },
          tok,
          matchWithMeta.updateTime,
        ),
      );
      runner.paused = true;
      runner.thinking = null;
      broadcast(matchId, { type: 'match:thinking', thinking: null });
      broadcast(matchId, { type: 'match:status', match: done });
      return;
    }

    const color = chess.turn();
    const plyKey = `${moveDocs.length}:${color}`;
    const connectionId = color === 'w' ? matchDoc.whiteConnectionId : matchDoc.blackConnectionId;
    const provider = color === 'w' ? matchDoc.whiteProvider : matchDoc.blackProvider;
    const model = color === 'w' ? matchDoc.whiteModel : matchDoc.blackModel;
    const label = color === 'w' ? matchDoc.whiteLabel : matchDoc.blackLabel;
    const sideName = color === 'w' ? 'White' : 'Black';

    if (!connectionId) {
      const errored = await withRunnerAuth(runner, (tok) =>
        updateMatchStatusInDb(
          matchId,
          {
            status: 'error',
            errorMessage: `${sideName} AI provider connection was removed.`,
            errorMeta: {
              kind: 'auth',
              color,
              provider,
              model,
              quotaLimit: null,
              retryAfterMs: null,
              retryAt: null,
              isDailyQuota: false,
            },
          },
          tok,
        ),
      );
      broadcast(matchId, {
        type: 'match:error',
        message: errored.errorMessage!,
        errorMeta: errored.errorMeta,
        match: errored,
      });
      return;
    }

    // Verify ownership strictly before decrypting
    const connDoc = await withRunnerAuth(runner, (tok) =>
      findConnectionByIdForUser(matchDoc.userId, connectionId, tok),
    );
    if (!connDoc) {
      const errored = await withRunnerAuth(runner, (tok) =>
        updateMatchStatusInDb(
          matchId,
          {
            status: 'error',
            errorMessage: `${sideName} provider connection is unavailable for this account.`,
            errorMeta: {
              kind: 'auth',
              color,
              provider,
              model,
              quotaLimit: null,
              retryAfterMs: null,
              retryAt: null,
              isDailyQuota: false,
            },
          },
          tok,
        ),
      );
      broadcast(matchId, {
        type: 'match:error',
        message: errored.errorMessage!,
        errorMeta: errored.errorMeta,
        match: errored,
      });
      return;
    }

    let apiKey: string;
    try {
      apiKey = resolveConnectionApiKey(connDoc);
    } catch {
      const errored = await withRunnerAuth(runner, (tok) =>
        updateMatchStatusInDb(
          matchId,
          {
            status: 'error',
            errorMessage:
              'Could not decrypt the stored API key. If the server restarted without ENCRYPTION_KEY set, re-save the key in Providers.',
            errorMeta: {
              kind: 'auth',
              color,
              provider,
              model,
              quotaLimit: null,
              retryAfterMs: null,
              retryAt: null,
              isDailyQuota: false,
            },
          },
          tok,
        ),
      );
      broadcast(matchId, {
        type: 'match:error',
        message: errored.errorMessage!,
        errorMeta: errored.errorMeta,
        match: errored,
      });
      return;
    }

    const legalMoves = chess.moves();
    let acceptedMove: ValidatedMove | null = null;
    let chosenRationale: string | null = null;
    let totalLatencyMs = 0;
    let attemptsUsed = 0;
    let networkRetriesUsed = 0;
    let lastErrorFeedback: string | null = null;
    let switchedToFallback = false;

    for (let attempt = 1; attempt <= MAX_MOVE_ATTEMPTS; attempt++) {
      if (runner.paused || runner.aborted || runners.get(matchId) !== runner) return;
      if (runner.inFlight) return;
      attemptsUsed = attempt;

      const thinking: ThinkingState = {
        color,
        provider,
        model,
        label,
        attempt,
        startedAt: new Date().toISOString(),
      };
      runner.thinking = thinking;
      runner.inFlight = true;
      broadcast(matchId, { type: 'match:thinking', thinking });

      try {
        const proposal = await requestProviderMove({
          provider,
          apiKey,
          model,
          color,
          fen: chess.fen(),
          boardAscii: chess.ascii(),
          pgn: chess.pgn(),
          legalMoves,
          inCheck: chess.inCheck(),
          ply: moveDocs.length,
          lastErrorFeedback,
          baseUrl: connDoc.baseUrl ?? null,
          customLabel: connDoc.label,
        });
        totalLatencyMs += proposal.latencyMs;

        if (runner.paused || runner.aborted || runners.get(matchId) !== runner) return;

        // Validate against a clone first so we never mutate the authoritative board on invalid moves
        const sandbox = rebuildChessForMatch(matchDoc, moveDocs);
        const validated = validateAndNormalizeMove(sandbox, proposal.move);
        if (validated) {
          acceptedMove = validated;
          chosenRationale = proposal.rationale;
          // Apply onto the authoritative chess instance
          chess.move(validated.san);
          break;
        }
        lastErrorFeedback = `"${proposal.move}" is not a legal move in this position.`;
      } catch (err) {
        if (runner.paused || runner.aborted || runners.get(matchId) !== runner) return;

        const isNetworkError =
          !(err instanceof ProviderApiError) &&
          err instanceof Error &&
          /fetch failed|network|timeout|aborted|econnreset|enotfound|etimedout/i.test(err.message);

        if (isNetworkError && networkRetriesUsed < MAX_NETWORK_RETRIES) {
          networkRetriesUsed += 1;
          lastErrorFeedback = scrubSecrets(err.message, [apiKey]);
          runner.inFlight = false;
          await sleep(
            NETWORK_RETRY_DELAY_MS,
            () => runner.paused || runner.aborted || runners.get(matchId) !== runner,
          );
          continue;
        }

        const { error: apiError, meta } = buildErrorMetaFromError(
          err,
          color,
          provider,
          model,
          apiKey,
        );
        if (isNetworkError) {
          meta.kind = 'network';
        }
        const cleanMsg = apiError.message;
        lastErrorFeedback = cleanMsg;

        // Never retry repeatedly on quota exhaustion, rate limits, auth, or invalid model errors
        const isQuotaOrRateLimit =
          apiError.kind === 'quota_exhausted' || apiError.kind === 'rate_limit';
        const isFatalProviderError =
          isQuotaOrRateLimit ||
          apiError.kind === 'auth' ||
          apiError.kind === 'not_found' ||
          apiError.kind === 'bad_request' ||
          isNetworkError;

        if (isQuotaOrRateLimit && !fallbackUsedByPly.has(plyKey)) {
          const promoted = await promoteFallbackForSide(
            matchDoc,
            color,
            runner,
            matchWithMeta.updateTime,
          );
          if (promoted.promoted) {
            fallbackUsedByPly.set(plyKey, {
              fromProvider: promoted.fromProvider,
              fromModel: promoted.fromModel,
              toProvider: promoted.toProvider,
              toModel: promoted.toModel,
            });
            const reason =
              apiError.quotaLimit || (apiError.isDailyQuota ? 'Quota exhausted' : 'Rate limit reached');
            runner.thinking = null;
            runner.inFlight = false;
            broadcast(matchId, { type: 'match:thinking', thinking: null });
            broadcast(matchId, {
              type: 'match:fallback',
              color,
              fromProvider: promoted.fromProvider,
              fromModel: promoted.fromModel,
              toProvider: promoted.toProvider,
              toModel: promoted.toModel,
              reason: `${PROVIDER_CATALOG[promoted.fromProvider].name} (${promoted.fromModel}): ${reason}`,
              match: promoted.updatedMatch,
            });
            switchedToFallback = true;
            break;
          }
        }

        if (isFatalProviderError) {
          const priorFallback = fallbackUsedByPly.get(plyKey);
          if (priorFallback) {
            meta.fallbackAttempted = true;
            meta.fallbackProvider = priorFallback.toProvider;
            meta.fallbackModel = priorFallback.toModel;
          }
          const finalMessage = priorFallback
            ? `${cleanMsg} (Automatic fallback from ${priorFallback.fromModel} also hit an error.)`
            : cleanMsg;
          const errored = await withRunnerAuth(runner, (tok) =>
            updateMatchStatusInDb(
              matchId,
              {
                status: 'error',
                errorMessage: finalMessage,
                errorMeta: meta,
              },
              tok,
            ),
          );
          runner.thinking = null;
          runner.inFlight = false;
          broadcast(matchId, { type: 'match:thinking', thinking: null });
          broadcast(matchId, {
            type: 'match:error',
            message: finalMessage,
            errorMeta: errored.errorMeta,
            match: errored,
          });
          return;
        }
      } finally {
        runner.inFlight = false;
      }
    }

    if (switchedToFallback) {
      // Immediately retry this exact board position with the promoted fallback model
      continue;
    }

    runner.thinking = null;
    broadcast(matchId, { type: 'match:thinking', thinking: null });

    if (runner.paused || runner.aborted || runners.get(matchId) !== runner) return;

    if (!acceptedMove) {
      const errMsg = `${sideName} (${model}) failed to produce a legal move after ${MAX_MOVE_ATTEMPTS} attempts. Last reason: ${lastErrorFeedback ?? 'unknown error'}`;
      const errored = await withRunnerAuth(runner, (tok) =>
        updateMatchStatusInDb(
          matchId,
          {
            status: 'error',
            errorMessage: errMsg,
            errorMeta: {
              kind: 'invalid_response',
              color,
              provider,
              model,
              quotaLimit: null,
              retryAfterMs: null,
              retryAt: null,
              isDailyQuota: false,
            },
          },
          tok,
        ),
      );
      broadcast(matchId, {
        type: 'match:error',
        message: errMsg,
        errorMeta: errored.errorMeta,
        match: errored,
      });
      return;
    }

    // Persist move and updated match atomically in a single Firestore commit
    const nextPly = moveDocs.length + 1;
    const moveId = generateId();
    const endAfterMove = determineGameEnd(chess, matchDoc.maxPlies, nextPly);

    let committed;
    try {
      committed = await withRunnerAuth(runner, (tok) =>
        commitMoveAndMatchAtomically({
          matchId,
          move: {
            id: moveId,
            matchId,
            ply: nextPly,
            color,
            san: acceptedMove!.san,
            uci: acceptedMove!.uci,
            fromSq: acceptedMove!.from,
            toSq: acceptedMove!.to,
            promotion: acceptedMove!.promotion,
            fenAfter: acceptedMove!.fenAfter,
            provider,
            model,
            latencyMs: totalLatencyMs,
            attempts: attemptsUsed,
            rationale: chosenRationale,
          },
          matchUpdate: {
            currentFen: acceptedMove!.fenAfter,
            pgn: chess.pgn(),
            turn: chess.turn(),
            moveCount: nextPly,
            status: endAfterMove ? 'completed' : 'running',
            result: endAfterMove ? endAfterMove.result : null,
            resultReason: endAfterMove ? endAfterMove.reason : null,
            completedAt: endAfterMove ? new Date().toISOString() : null,
            errorMessage: null,
            errorMeta: null,
          },
          expectedMatchUpdateTime: matchWithMeta.updateTime,
          idToken: tok,
        }),
      );
    } catch (err) {
      if (
        err instanceof FirestoreRepoError &&
        (err.httpStatus === 409 ||
          err.code === 'ALREADY_EXISTS' ||
          err.code === 'FAILED_PRECONDITION' ||
          err.code === 'ABORTED')
      ) {
        // Another concurrent action modified or paused the match; stop cleanly without corrupting board.
        return;
      }
      throw err;
    }

    const matchDto = enrichMatchDTO(toMatchDTO(committed.match.doc));
    const moveDto: MoveDTO = toMoveDTO(committed.move);

    broadcast(matchId, { type: 'match:move', move: moveDto, match: matchDto });

    if (endAfterMove) {
      runner.paused = true;
      runner.thinking = null;
      broadcast(matchId, { type: 'match:thinking', thinking: null });
      broadcast(matchId, { type: 'match:status', match: matchDto });
      return;
    }

    await sleep(
      Math.max(250, matchDoc.moveDelayMs),
      () => runner.paused || runner.aborted || runners.get(matchId) !== runner,
    );
  }
}
