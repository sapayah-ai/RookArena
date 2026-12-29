import { Chess } from 'chess.js';
import type { WebSocket } from 'ws';
import type {
  AIProvider,
  MatchDTO,
  MatchErrorMeta,
  MatchResult,
  MoveDTO,
  ServerWsEvent,
  ThinkingState,
} from '../shared/types.ts';
import { INITIAL_FEN, PROVIDER_CATALOG } from '../shared/types.ts';
import { generateId, scrubSecrets } from './crypto.ts';
import {
  findConnectionByIdForUser,
  findMatchById,
  getDb,
  listMatchMoves,
  resolveConnectionApiKey,
  toMatchDTO,
  toMoveDTO,
  type MatchRow,
  type MoveRow,
} from './db.ts';
import { ProviderApiError, classifyProviderError, requestProviderMove } from './providers.ts';

const MAX_MOVE_ATTEMPTS = 3;
const NETWORK_RETRY_DELAY_MS = 2000;
const MAX_NETWORK_RETRIES = 1;

interface ActiveRunner {
  paused: boolean;
  aborted: boolean;
  inFlight: boolean;
  thinking: ThinkingState | null;
  promise: Promise<void> | null;
}

const runners = new Map<string, ActiveRunner>();
const rooms = new Map<string, Set<WebSocket>>();

export function getSpectatorCount(matchId: string): number {
  return rooms.get(matchId)?.size ?? 0;
}

export function getThinkingState(matchId: string): ThinkingState | null {
  return runners.get(matchId)?.thinking ?? null;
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

export function rebuildChessForMatch(matchRow: MatchRow, moveRows: MoveRow[]): Chess {
  if (moveRows.length === 0) {
    if (matchRow.current_fen && matchRow.current_fen !== INITIAL_FEN) {
      try {
        return new Chess(matchRow.current_fen);
      } catch {
        return new Chess();
      }
    }
    return new Chess();
  }
  const chess = new Chess();
  for (const mv of moveRows) {
    try {
      chess.move(mv.san);
    } catch {
      // Fallback if historical PGN state diverges
      chess.load(mv.fen_after);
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

export function reconcileMatchIfGameOver(matchId: string): MatchDTO | null {
  const db = getDb();
  const row = findMatchById(db, matchId);
  if (!row || row.status === 'completed' || row.status === 'aborted') {
    return null;
  }
  const moveRows = listMatchMoves(db, matchId);
  const chess = rebuildChessForMatch(row, moveRows);
  const effectivePlies = moveRows.length > 0 ? moveRows.length : row.move_count;
  const gameEnd = determineGameEnd(chess, row.max_plies, effectivePlies);
  if (!gameEnd) {
    return null;
  }

  const runner = runners.get(matchId);
  if (runner) {
    runner.paused = true;
    runner.thinking = null;
  }

  const done = updateMatchStatusInDb(matchId, {
    status: 'completed',
    result: gameEnd.result,
    resultReason: gameEnd.reason,
    completedAt: row.completed_at ?? new Date().toISOString(),
    errorMessage: null,
    errorMeta: null,
  });
  broadcast(matchId, { type: 'match:thinking', thinking: null });
  broadcast(matchId, { type: 'match:status', match: done });
  return done;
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

function updateMatchStatusInDb(
  matchId: string,
  fields: {
    status: string;
    errorMessage?: string | null;
    errorMeta?: MatchErrorMeta | null;
    result?: MatchResult;
    resultReason?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
  },
): MatchDTO {
  const db = getDb();
  const now = new Date().toISOString();
  const existing = findMatchById(db, matchId);
  if (!existing) {
    throw new Error('Match not found.');
  }
  db.prepare(
    `UPDATE matches
     SET status = ?,
         error_message = ?,
         error_meta_json = ?,
         result = COALESCE(?, result),
         result_reason = COALESCE(?, result_reason),
         started_at = COALESCE(?, started_at),
         completed_at = COALESCE(?, completed_at),
         updated_at = ?
     WHERE id = ?`,
  ).run(
    fields.status,
    fields.errorMessage ?? null,
    fields.errorMeta ? JSON.stringify(fields.errorMeta) : null,
    fields.result ?? null,
    fields.resultReason ?? null,
    fields.startedAt ?? null,
    fields.completedAt ?? null,
    now,
    matchId,
  );
  return enrichMatchDTO(toMatchDTO(findMatchById(db, matchId)!));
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
    quotaLimit: apiError.quotaLimit,
    retryAfterMs: apiError.retryAfterMs,
    retryAt: apiError.retryAt,
    isDailyQuota: apiError.isDailyQuota,
  };
  return { error: apiError, meta };
}

function promoteFallbackForSide(
  matchRow: MatchRow,
  color: 'w' | 'b',
):
  | {
      promoted: true;
      fromProvider: AIProvider;
      fromModel: string;
      toProvider: AIProvider;
      toModel: string;
      updatedMatch: MatchDTO;
    }
  | { promoted: false; reason: string } {
  const db = getDb();
  const isWhite = color === 'w';
  const currentConnId = isWhite ? matchRow.white_connection_id : matchRow.black_connection_id;
  const currentProvider = isWhite ? matchRow.white_provider : matchRow.black_provider;
  const currentModel = isWhite ? matchRow.white_model : matchRow.black_model;

  const fbConnId = isWhite
    ? matchRow.white_fallback_connection_id
    : matchRow.black_fallback_connection_id;
  const fbProvider = isWhite ? matchRow.white_fallback_provider : matchRow.black_fallback_provider;
  const fbModel = isWhite ? matchRow.white_fallback_model : matchRow.black_fallback_model;

  if (!fbConnId || !fbModel) {
    return { promoted: false, reason: 'No fallback configured.' };
  }
  if (fbConnId === currentConnId && fbModel === currentModel) {
    return { promoted: false, reason: 'Fallback matches the active model.' };
  }

  const fbConn = findConnectionByIdForUser(db, fbConnId, matchRow.user_id);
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

  const now = new Date().toISOString();
  // Promote fallback to active player and clear fallback slot so we cannot bounce infinitely.
  // Board position (current_fen, pgn, turn, move_count) and moves history remain untouched.
  if (isWhite) {
    db.prepare(
      `UPDATE matches
       SET white_connection_id = ?,
           white_provider = ?,
           white_model = ?,
           white_label = ?,
           white_fallback_connection_id = NULL,
           white_fallback_provider = NULL,
           white_fallback_model = NULL,
           white_fallback_label = NULL,
           error_message = NULL,
           error_meta_json = NULL,
           updated_at = ?
       WHERE id = ?`,
    ).run(fbConn.id, fbConn.provider, fbModel, fbConn.label, now, matchRow.id);
  } else {
    db.prepare(
      `UPDATE matches
       SET black_connection_id = ?,
           black_provider = ?,
           black_model = ?,
           black_label = ?,
           black_fallback_connection_id = NULL,
           black_fallback_provider = NULL,
           black_fallback_model = NULL,
           black_fallback_label = NULL,
           error_message = NULL,
           error_meta_json = NULL,
           updated_at = ?
       WHERE id = ?`,
    ).run(fbConn.id, fbConn.provider, fbModel, fbConn.label, now, matchRow.id);
  }

  const updatedMatch = enrichMatchDTO(toMatchDTO(findMatchById(db, matchRow.id)!));
  return {
    promoted: true,
    fromProvider: currentProvider,
    fromModel: currentModel,
    toProvider: fbProvider ?? fbConn.provider,
    toModel: fbModel,
    updatedMatch,
  };
}

export function startOrResumeMatch(matchId: string): MatchDTO {
  const db = getDb();
  const row = findMatchById(db, matchId);
  if (!row) throw new Error('Match not found.');
  if (row.status === 'completed' || row.status === 'aborted') {
    throw new Error(`Match is already ${row.status} and cannot be resumed.`);
  }

  // Synchronously verify the board is not already at checkmate/stalemate/draw/max-plies
  // before flipping status to running or calling any AI provider.
  const finalized = reconcileMatchIfGameOver(matchId);
  if (finalized) {
    return finalized;
  }

  if (!row.white_connection_id || !row.black_connection_id) {
    throw new Error('Both AI provider connections must still exist to run this match.');
  }

  // Prevent duplicate runner loops or concurrent requests for the same match
  const existingRunner = runners.get(matchId);
  if (existingRunner && existingRunner.promise && !existingRunner.paused && !existingRunner.aborted) {
    return enrichMatchDTO(toMatchDTO(row));
  }

  const runner: ActiveRunner = {
    paused: false,
    aborted: false,
    inFlight: false,
    thinking: null,
    promise: null,
  };
  runners.set(matchId, runner);

  const startedAt = row.started_at || new Date().toISOString();
  const updated = updateMatchStatusInDb(matchId, {
    status: 'running',
    errorMessage: null,
    errorMeta: null,
    startedAt,
  });
  broadcast(matchId, { type: 'match:status', match: updated });

  runner.promise = runMatchLoop(matchId, runner).finally(() => {
    runner.inFlight = false;
    runner.thinking = null;
    if (runners.get(matchId) === runner) {
      broadcast(matchId, { type: 'match:thinking', thinking: null });
      runners.delete(matchId);
    }
  });

  return updated;
}

export function pauseMatch(matchId: string): MatchDTO {
  const db = getDb();
  const existing = findMatchById(db, matchId);
  if (!existing) {
    throw new Error('Match not found.');
  }
  // Never overwrite a completed or aborted match back to paused
  if (existing.status === 'completed' || existing.status === 'aborted') {
    return enrichMatchDTO(toMatchDTO(existing));
  }
  const runner = runners.get(matchId);
  if (runner) {
    runner.paused = true;
    runner.thinking = null;
  }
  const updated = updateMatchStatusInDb(matchId, {
    status: 'paused',
    errorMessage: null,
    errorMeta: null,
  });
  broadcast(matchId, { type: 'match:thinking', thinking: null });
  broadcast(matchId, { type: 'match:status', match: updated });
  return updated;
}

export function abortMatch(matchId: string): MatchDTO {
  const db = getDb();
  const existing = findMatchById(db, matchId);
  if (!existing) {
    throw new Error('Match not found.');
  }
  // Preserve final result & status if game already finished by checkmate/draw
  if (existing.status === 'completed' || existing.status === 'aborted') {
    return enrichMatchDTO(toMatchDTO(existing));
  }
  const runner = runners.get(matchId);
  if (runner) {
    runner.aborted = true;
    runner.thinking = null;
  }
  const now = new Date().toISOString();
  const updated = updateMatchStatusInDb(matchId, {
    status: 'aborted',
    result: null,
    resultReason: 'Match ended by host.',
    completedAt: now,
    errorMessage: null,
    errorMeta: null,
  });
  broadcast(matchId, { type: 'match:thinking', thinking: null });
  broadcast(matchId, { type: 'match:status', match: updated });
  return updated;
}

export function stopAllActiveMatches(): void {
  for (const runner of runners.values()) {
    runner.paused = true;
  }
}

async function runMatchLoop(matchId: string, runner: ActiveRunner): Promise<void> {
  const db = getDb();
  const fallbackUsedByPly = new Map<
    string,
    { fromProvider: AIProvider; fromModel: string; toProvider: AIProvider; toModel: string }
  >();

  while (!runner.paused && !runner.aborted && runners.get(matchId) === runner) {
    const matchRow = findMatchById(db, matchId);
    if (!matchRow || matchRow.status !== 'running') {
      return;
    }

    // Rebuild authoritative Chess instance including move history for threefold repetition detection
    const moveRows = listMatchMoves(db, matchId);
    const chess = rebuildChessForMatch(matchRow, moveRows);
    const effectivePlies = moveRows.length > 0 ? moveRows.length : matchRow.move_count;

    // Check if the game has already ended before requesting any AI move
    const gameEnd = determineGameEnd(chess, matchRow.max_plies, effectivePlies);
    if (gameEnd || chess.isGameOver() || chess.moves().length === 0) {
      const finalEnd = gameEnd ?? {
        result: '1/2-1/2' as MatchResult,
        reason: 'Draw by chess rules.',
      };
      const done = updateMatchStatusInDb(matchId, {
        status: 'completed',
        result: finalEnd.result,
        resultReason: finalEnd.reason,
        completedAt: new Date().toISOString(),
        errorMessage: null,
        errorMeta: null,
      });
      runner.paused = true;
      runner.thinking = null;
      broadcast(matchId, { type: 'match:thinking', thinking: null });
      broadcast(matchId, { type: 'match:status', match: done });
      return;
    }

    const color = chess.turn();
    const plyKey = `${moveRows.length}:${color}`;
    const connectionId = color === 'w' ? matchRow.white_connection_id : matchRow.black_connection_id;
    const provider = color === 'w' ? matchRow.white_provider : matchRow.black_provider;
    const model = color === 'w' ? matchRow.white_model : matchRow.black_model;
    const label = color === 'w' ? matchRow.white_label : matchRow.black_label;
    const sideName = color === 'w' ? 'White' : 'Black';

    if (!connectionId) {
      const errored = updateMatchStatusInDb(matchId, {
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
      });
      broadcast(matchId, {
        type: 'match:error',
        message: errored.errorMessage!,
        errorMeta: errored.errorMeta,
        match: errored,
      });
      return;
    }

    // Verify ownership strictly before decrypting
    const connRow = findConnectionByIdForUser(db, connectionId, matchRow.user_id);
    if (!connRow) {
      const errored = updateMatchStatusInDb(matchId, {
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
      });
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
      apiKey = resolveConnectionApiKey(connRow);
    } catch {
      const errored = updateMatchStatusInDb(matchId, {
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
      });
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
          ply: moveRows.length,
          lastErrorFeedback,
          baseUrl: connRow.base_url ?? null,
          customLabel: connRow.label,
        });
        totalLatencyMs += proposal.latencyMs;

        if (runner.paused || runner.aborted || runners.get(matchId) !== runner) return;

        // Validate against a clone first so we never mutate the authoritative board on invalid moves
        const sandbox = rebuildChessForMatch(matchRow, moveRows);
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
          const promoted = promoteFallbackForSide(matchRow, color);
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
          const errored = updateMatchStatusInDb(matchId, {
            status: 'error',
            errorMessage: finalMessage,
            errorMeta: meta,
          });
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
      const errored = updateMatchStatusInDb(matchId, {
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
      });
      broadcast(matchId, {
        type: 'match:error',
        message: errMsg,
        errorMeta: errored.errorMeta,
        match: errored,
      });
      return;
    }

    // Persist move and updated match atomically in a transaction
    const now = new Date().toISOString();
    const nextPly = moveRows.length + 1;
    const moveId = generateId();
    const endAfterMove = determineGameEnd(chess, matchRow.max_plies, nextPly);

    const commitTx = db.transaction(() => {
      db.prepare(
        `INSERT INTO moves (
          id, match_id, ply, color, san, uci, from_sq, to_sq, promotion,
          fen_after, provider, model, latency_ms, attempts, rationale, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        moveId,
        matchId,
        nextPly,
        color,
        acceptedMove!.san,
        acceptedMove!.uci,
        acceptedMove!.from,
        acceptedMove!.to,
        acceptedMove!.promotion,
        acceptedMove!.fenAfter,
        provider,
        model,
        totalLatencyMs,
        attemptsUsed,
        chosenRationale,
        now,
      );

      db.prepare(
        `UPDATE matches
         SET current_fen = ?,
             pgn = ?,
             turn = ?,
             move_count = ?,
             status = ?,
             result = ?,
             result_reason = ?,
             completed_at = ?,
             error_message = NULL,
             error_meta_json = NULL,
             updated_at = ?
         WHERE id = ?`,
      ).run(
        acceptedMove!.fenAfter,
        chess.pgn(),
        chess.turn(),
        nextPly,
        endAfterMove ? 'completed' : 'running',
        endAfterMove ? endAfterMove.result : null,
        endAfterMove ? endAfterMove.reason : null,
        endAfterMove ? now : null,
        now,
        matchId,
      );
    });

    commitTx();

    const updatedRow = findMatchById(db, matchId)!;
    const moveRow = db.prepare(`SELECT * FROM moves WHERE id = ?`).get(moveId);
    const matchDto = enrichMatchDTO(toMatchDTO(updatedRow));
    const moveDto: MoveDTO = toMoveDTO(moveRow as Parameters<typeof toMoveDTO>[0]);

    broadcast(matchId, { type: 'match:move', move: moveDto, match: matchDto });

    if (endAfterMove) {
      runner.paused = true;
      runner.thinking = null;
      broadcast(matchId, { type: 'match:thinking', thinking: null });
      broadcast(matchId, { type: 'match:status', match: matchDto });
      return;
    }

    await sleep(
      Math.max(250, matchRow.move_delay_ms),
      () => runner.paused || runner.aborted || runners.get(matchId) !== runner,
    );
  }
}
