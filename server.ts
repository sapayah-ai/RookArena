import 'dotenv/config';
import cookieParser from 'cookie-parser';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { AI_PROVIDERS, INITIAL_FEN, PROVIDER_CATALOG, type AIProvider } from './shared/types.ts';
import {
  attachOptionalAuth,
  extractBearerOrCookieToken,
  rateLimitAuth,
  requireAuth,
  resolveSessionFromHeaders,
  revokeCurrentSession,
  setIdTokenCookie,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  encryptSecret,
  generateId,
  isEncryptionKeyConfigured,
  maskApiKey,
} from './server/crypto.ts';
import {
  FirebaseAuthError,
  verifyFirebaseGoogleIdToken,
} from './server/firebaseAdmin.ts';
import {
  FirestoreRepoError,
  clearDeletedConnectionReferences,
  createConnectionDoc,
  createMatchDoc,
  deleteAllUserData,
  deleteConnectionDoc,
  deleteMatchWithMoves,
  ensureUserProfileDoc,
  findConnectionByIdForUser,
  findMatchById,
  isFirestoreConfigured,
  listMatchMoves,
  listPublicMatches,
  listUserConnections,
  listUserMatches,
  resolveConnectionApiKey,
  syncOwnerNameAcrossMatches,
  toConnectionDTO,
  toMatchDTO,
  toMoveDTO,
  toUserDTO,
  updateConnectionDoc,
  updateMatchFields,
  updateUserDisplayNameDoc,
} from './server/firestoreRepo.ts';
import {
  abortMatch,
  broadcast,
  clearOwnerRefreshTokens,
  enrichMatchDTO,
  getThinkingState,
  joinMatchRoom,
  leaveMatchRoom,
  pauseMatch,
  reconcileMatchIfGameOver,
  startOrResumeMatch,
  stopAllActiveMatches,
  updateOwnerTokenForRunners,
} from './server/matchEngine.ts';
import {
  discoverProviderModels,
  invalidateModelCache,
  testProviderConnection,
} from './server/providers.ts';
import { UnsafeUrlError, assertSafeCustomBaseUrl } from './server/urlGuard.ts';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// Basic security headers (avoid X-Frame-Options so AI Studio iframe preview works cleanly)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

function handleRouteError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof FirestoreRepoError) {
    const status =
      err.httpStatus === 401
        ? 401
        : err.httpStatus === 403
          ? 403
          : err.httpStatus === 404
            ? 404
            : err.httpStatus === 409 ||
                err.code === 'ALREADY_EXISTS' ||
                err.code === 'FAILED_PRECONDITION' ||
                err.code === 'ABORTED'
              ? 409
              : 502;
    res.status(status).json({ error: err.message });
    return;
  }
  if (err instanceof FirebaseAuthError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : fallbackMessage });
}

// --- Validation Schemas ---
const refreshTokenSchema = z.string().trim().min(20).max(4096).optional();

const syncSessionSchema = z.object({
  displayName: z.string().trim().min(2).max(60).optional(),
  photoURL: z.string().trim().max(500).optional().nullable(),
  refreshToken: refreshTokenSchema,
});

const startMatchSchema = z.object({
  refreshToken: refreshTokenSchema,
});

const updateProfileSchema = z.object({
  displayName: z.string().trim().min(2, 'Display name must be at least 2 characters.').max(60),
});

const createConnectionSchema = z.object({
  provider: z.enum(AI_PROVIDERS),
  label: z.string().trim().min(2, 'Provider name must be at least 2 characters.').max(60),
  apiKey: z.string().trim().max(300).optional().default(''),
  baseUrl: z.string().trim().max(400).optional().nullable(),
  defaultModel: z.string().trim().max(160).optional().nullable(),
});

const updateConnectionSchema = z.object({
  label: z.string().trim().min(2, 'Provider name must be at least 2 characters.').max(60).optional(),
  apiKey: z.string().trim().max(300).optional(),
  clearApiKey: z.boolean().optional(),
  baseUrl: z.string().trim().max(400).optional().nullable(),
  defaultModel: z.string().trim().max(160).optional().nullable(),
});

const createMatchSchema = z.object({
  title: z.string().trim().min(2, 'Title must be at least 2 characters.').max(100).optional(),
  whiteConnectionId: z.string().uuid('Select a valid White AI connection.'),
  whiteModel: z.string().trim().min(2, 'Select or enter a White model.').max(160),
  whiteFallbackConnectionId: z.string().uuid('Select a valid White fallback connection.').nullable().optional(),
  whiteFallbackModel: z.string().trim().min(2, 'Select or enter a White fallback model.').max(160).nullable().optional(),
  blackConnectionId: z.string().uuid('Select a valid Black AI connection.'),
  blackModel: z.string().trim().min(2, 'Select or enter a Black model.').max(160),
  blackFallbackConnectionId: z.string().uuid('Select a valid Black fallback connection.').nullable().optional(),
  blackFallbackModel: z.string().trim().min(2, 'Select or enter a Black fallback model.').max(160).nullable().optional(),
  isPublic: z.boolean().optional().default(true),
  moveDelayMs: z.number().int().min(400).max(15000).optional().default(1200),
  maxPlies: z.number().int().min(20).max(300).optional().default(160),
  autoStart: z.boolean().optional().default(true),
  refreshToken: refreshTokenSchema,
});

const updateMatchPlayersSchema = z.object({
  whiteConnectionId: z.string().uuid('Select a valid White AI connection.').optional(),
  whiteModel: z.string().trim().min(2, 'Select or enter a White model.').max(160).optional(),
  whiteFallbackConnectionId: z.string().uuid('Select a valid White fallback connection.').nullable().optional(),
  whiteFallbackModel: z.string().trim().min(2, 'Select or enter a White fallback model.').max(160).nullable().optional(),
  blackConnectionId: z.string().uuid('Select a valid Black AI connection.').optional(),
  blackModel: z.string().trim().min(2, 'Select or enter a Black model.').max(160).optional(),
  blackFallbackConnectionId: z.string().uuid('Select a valid Black fallback connection.').nullable().optional(),
  blackFallbackModel: z.string().trim().min(2, 'Select or enter a Black fallback model.').max(160).nullable().optional(),
  resume: z.boolean().optional(),
  refreshToken: refreshTokenSchema,
});

const updateMatchVisibilitySchema = z.object({
  isPublic: z.boolean(),
});

// --- Health & Provider Metadata ---
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    database: 'firestore',
    firestoreConfigured: isFirestoreConfigured(),
    encryptionKeyConfigured: isEncryptionKeyConfigured(),
    tokenRefreshReady: true,
  });
});

app.get('/api/providers', (_req, res) => {
  res.json({
    providers: AI_PROVIDERS.map((id) => PROVIDER_CATALOG[id]),
  });
});

app.get('/api/providers/:provider/models', async (req: Request, res: Response) => {
  const providerParam = String(req.params.provider) as AIProvider;
  if (!AI_PROVIDERS.includes(providerParam)) {
    res.status(404).json({ error: 'Unknown AI provider.' });
    return;
  }
  const meta = PROVIDER_CATALOG[providerParam];
  if (!meta.supportsPublicDiscovery) {
    res.status(400).json({
      error: `${meta.name} requires your own API key to discover available models. Add a key in Providers first.`,
    });
    return;
  }
  try {
    const forceRefresh = req.query.refresh === '1';
    const result = await discoverProviderModels(providerParam, undefined, { forceRefresh });
    res.json(result);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : `Unable to fetch ${meta.name} models.`,
    });
  }
});

// --- Auth Routes (Firebase Google Sign-In Only — Zero Passwords) ---
app.post('/api/auth/session', rateLimitAuth, async (req: Request, res: Response) => {
  const { token } = extractBearerOrCookieToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing Firebase ID token. Please continue with Google.' });
    return;
  }
  const parsed = syncSessionSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile payload.' });
    return;
  }
  try {
    const decoded = await verifyFirebaseGoogleIdToken(token);
    const hasCustomDisplayName = Boolean(parsed.data.displayName);
    const doc = await ensureUserProfileDoc(
      {
        uid: decoded.uid,
        email: decoded.email,
        displayName: parsed.data.displayName || decoded.name || undefined,
        photoURL:
          parsed.data.photoURL && parsed.data.photoURL.startsWith('https://')
            ? parsed.data.photoURL
            : decoded.picture,
        syncDisplayName: hasCustomDisplayName,
      },
      token,
    );
    // Keep any active background AI-vs-AI match runners refreshed with the latest ID/refresh token.
    updateOwnerTokenForRunners(decoded.uid, token, parsed.data.refreshToken);
    if (hasCustomDisplayName) {
      void syncOwnerNameAcrossMatches(decoded.uid, doc.displayName, token).catch(() => {
        // Non-fatal background sync
      });
    }
    // Set short-lived HttpOnly cookie so WebSocket upgrades can verify the same Google session
    setIdTokenCookie(req, res, token);
    res.json({
      user: toUserDTO(doc),
      encryptionKeyConfigured: isEncryptionKeyConfigured(),
    });
  } catch (err) {
    if (err instanceof FirebaseAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof FirestoreRepoError) {
      handleRouteError(res, err, 'Failed to sync user profile with Firestore.');
      return;
    }
    res.status(401).json({ error: 'Failed to verify Google sign-in session.' });
  }
});

app.post('/api/auth/logout', attachOptionalAuth, (req: AuthenticatedRequest, res: Response) => {
  if (req.user?.id) {
    clearOwnerRefreshTokens(req.user.id);
  }
  revokeCurrentSession(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', attachOptionalAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    res.json({ user: null, encryptionKeyConfigured: isEncryptionKeyConfigured() });
    return;
  }
  if (req.idToken) {
    updateOwnerTokenForRunners(req.user.id, req.idToken);
  }
  res.json({ user: req.user, encryptionKeyConfigured: isEncryptionKeyConfigured() });
});

// --- Account Management Routes ---
app.patch('/api/account/profile', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile data.' });
    return;
  }
  try {
    const uid = req.user!.id;
    const idToken = req.idToken!;
    updateOwnerTokenForRunners(uid, idToken);
    const updated = await updateUserDisplayNameDoc(uid, parsed.data.displayName, idToken);
    await syncOwnerNameAcrossMatches(uid, updated.displayName, idToken);
    res.json({ user: toUserDTO(updated) });
  } catch (err) {
    handleRouteError(res, err, 'Unable to update username in Firestore.');
  }
});

app.delete('/api/account', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const uid = req.user!.id;
    const idToken = req.idToken!;
    const userMatches = await listUserMatches(uid, idToken, 200);
    for (const m of userMatches) {
      if (m.status === 'running') {
        try {
          await abortMatch(m.id, idToken);
        } catch {
          // Continue deleting
        }
      }
    }
    await deleteAllUserData(uid, idToken);
    revokeCurrentSession(req, res);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err, 'Failed to delete RookArena data.');
  }
});

// --- BYOK AI Provider Connection Routes (Strictly owner-only, keys never returned) ---
app.get('/api/connections', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    updateOwnerTokenForRunners(req.user!.id, req.idToken!);
    const docs = await listUserConnections(req.user!.id, req.idToken!);
    res.json({
      connections: docs.map(toConnectionDTO),
      encryptionKeyConfigured: isEncryptionKeyConfigured(),
    });
  } catch (err) {
    handleRouteError(res, err, 'Unable to load AI provider connections.');
  }
});

app.post('/api/connections', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = createConnectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid connection data.' });
    return;
  }
  const { provider, label } = parsed.data;
  const rawApiKey = (parsed.data.apiKey ?? '').trim();
  const isCustom = provider === 'custom';

  let normalizedBaseUrl: string | null = null;
  let defaultModel: string | null = null;

  if (isCustom) {
    const rawBaseUrl = (parsed.data.baseUrl ?? '').trim();
    if (!rawBaseUrl) {
      res.status(400).json({ error: 'API Base URL is required for a Custom Provider.' });
      return;
    }
    try {
      normalizedBaseUrl = await assertSafeCustomBaseUrl(rawBaseUrl);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: 'Unable to validate the Custom Provider Base URL.' });
      return;
    }
    defaultModel = (parsed.data.defaultModel ?? '').trim() || null;
  } else if (rawApiKey.length < 10) {
    res.status(400).json({ error: 'Enter a valid API key.' });
    return;
  }

  try {
    const encrypted = rawApiKey
      ? encryptSecret(rawApiKey)
      : { encryptedKey: '', iv: '', authTag: '' };
    const keyHint = rawApiKey ? maskApiKey(rawApiKey) : 'No key';
    const created = await createConnectionDoc(
      req.user!.id,
      {
        provider,
        label,
        baseUrl: normalizedBaseUrl,
        defaultModel,
        encryptedKey: encrypted.encryptedKey,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        keyHint,
      },
      req.idToken!,
    );
    res.status(201).json({ connection: toConnectionDTO(created) });
  } catch (err) {
    handleRouteError(res, err, 'Failed to save AI provider connection.');
  }
});

app.patch('/api/connections/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const uid = req.user!.id;
    const idToken = req.idToken!;
    const existing = await findConnectionByIdForUser(uid, String(req.params.id), idToken);
    if (!existing) {
      res.status(404).json({ error: 'Connection not found.' });
      return;
    }
    const parsed = updateConnectionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update data.' });
      return;
    }

    const isCustom = existing.provider === 'custom';
    const nextLabel = parsed.data.label ?? existing.label;

    let nextBaseUrl = existing.baseUrl ?? null;
    let baseUrlChanged = false;
    if (isCustom && parsed.data.baseUrl !== undefined) {
      const rawBaseUrl = (parsed.data.baseUrl ?? '').trim();
      if (!rawBaseUrl) {
        res.status(400).json({ error: 'API Base URL is required for a Custom Provider.' });
        return;
      }
      try {
        nextBaseUrl = await assertSafeCustomBaseUrl(rawBaseUrl);
      } catch (err) {
        if (err instanceof UnsafeUrlError) {
          res.status(400).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: 'Unable to validate the Custom Provider Base URL.' });
        return;
      }
      baseUrlChanged = nextBaseUrl !== (existing.baseUrl ?? null);
    }

    const nextDefaultModel = isCustom
      ? parsed.data.defaultModel !== undefined
        ? (parsed.data.defaultModel ?? '').trim() || null
        : (existing.defaultModel ?? null)
      : null;
    const defaultModelChanged = nextDefaultModel !== (existing.defaultModel ?? null);

    const incomingKey = (parsed.data.apiKey ?? '').trim();
    let updated;
    if (incomingKey) {
      if (!isCustom && incomingKey.length < 10) {
        res.status(400).json({ error: 'Enter a valid API key.' });
        return;
      }
      invalidateModelCache(`conn:${existing.id}`);
      const encrypted = encryptSecret(incomingKey);
      const keyHint = maskApiKey(incomingKey);
      updated = await updateConnectionDoc(
        uid,
        existing.id,
        {
          label: nextLabel,
          baseUrl: nextBaseUrl,
          defaultModel: nextDefaultModel,
          encryptedKey: encrypted.encryptedKey,
          iv: encrypted.iv,
          authTag: encrypted.authTag,
          keyHint,
          lastTestedAt: null,
          lastTestStatus: 'untested',
          lastTestError: null,
        },
        idToken,
      );
    } else if (isCustom && parsed.data.clearApiKey) {
      invalidateModelCache(`conn:${existing.id}`);
      updated = await updateConnectionDoc(
        uid,
        existing.id,
        {
          label: nextLabel,
          baseUrl: nextBaseUrl,
          defaultModel: nextDefaultModel,
          encryptedKey: '',
          iv: '',
          authTag: '',
          keyHint: 'No key',
          lastTestedAt: null,
          lastTestStatus: 'untested',
          lastTestError: null,
        },
        idToken,
      );
    } else if (baseUrlChanged || defaultModelChanged) {
      invalidateModelCache(`conn:${existing.id}`);
      updated = await updateConnectionDoc(
        uid,
        existing.id,
        {
          label: nextLabel,
          baseUrl: nextBaseUrl,
          defaultModel: nextDefaultModel,
          lastTestedAt: null,
          lastTestStatus: 'untested',
          lastTestError: null,
        },
        idToken,
      );
    } else {
      updated = await updateConnectionDoc(uid, existing.id, { label: nextLabel }, idToken);
    }

    res.json({ connection: toConnectionDTO(updated) });
  } catch (err) {
    handleRouteError(res, err, 'Failed to update AI provider connection.');
  }
});

app.get('/api/connections/:id/models', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const existing = await findConnectionByIdForUser(req.user!.id, String(req.params.id), req.idToken!);
    if (!existing) {
      res.status(404).json({ error: 'Connection not found.' });
      return;
    }

    let apiKey: string;
    try {
      apiKey = resolveConnectionApiKey(existing);
    } catch {
      res.status(422).json({
        error:
          'Saved key cannot be decrypted after server restart because ENCRYPTION_KEY is not configured. Re-enter the API key to update it.',
      });
      return;
    }

    try {
      const forceRefresh = req.query.refresh === '1';
      const result = await discoverProviderModels(existing.provider, apiKey, {
        cacheKey: `conn:${existing.id}`,
        forceRefresh,
        baseUrl: existing.baseUrl ?? null,
        defaultModel: existing.defaultModel ?? null,
        customLabel: existing.label,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to discover models from provider.',
      });
    }
  } catch (err) {
    handleRouteError(res, err, 'Unable to load provider models.');
  }
});

app.post('/api/connections/:id/test', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const uid = req.user!.id;
    const idToken = req.idToken!;
    const existing = await findConnectionByIdForUser(uid, String(req.params.id), idToken);
    if (!existing) {
      res.status(404).json({ error: 'Connection not found.' });
      return;
    }

    let apiKey: string;
    try {
      apiKey = resolveConnectionApiKey(existing);
    } catch {
      const msg =
        'Saved key cannot be decrypted after server restart because ENCRYPTION_KEY is not configured. Re-enter the API key to update it.';
      const updated = await updateConnectionDoc(
        uid,
        existing.id,
        {
          lastTestedAt: new Date().toISOString(),
          lastTestStatus: 'error',
          lastTestError: msg,
        },
        idToken,
      );
      res.status(422).json({ ok: false, error: msg, connection: toConnectionDTO(updated) });
      return;
    }

    const result = await testProviderConnection(existing.provider, apiKey, {
      baseUrl: existing.baseUrl ?? null,
      defaultModel: existing.defaultModel ?? null,
      customLabel: existing.label,
    });
    const updated = await updateConnectionDoc(
      uid,
      existing.id,
      {
        lastTestedAt: new Date().toISOString(),
        lastTestStatus: result.ok ? 'ok' : 'error',
        lastTestError: result.ok ? null : result.error ?? 'Connection failed.',
      },
      idToken,
    );

    res.json({
      ok: result.ok,
      modelTested: result.modelTested,
      latencyMs: result.latencyMs,
      error: result.error,
      connection: toConnectionDTO(updated),
    });
  } catch (err) {
    handleRouteError(res, err, 'Failed to test provider connection.');
  }
});

app.delete('/api/connections/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const uid = req.user!.id;
    const idToken = req.idToken!;
    const existing = await findConnectionByIdForUser(uid, String(req.params.id), idToken);
    if (!existing) {
      res.status(404).json({ error: 'Connection not found.' });
      return;
    }
    // Pause any running match owned by this user that references this connection
    const userMatches = await listUserMatches(uid, idToken, 100);
    for (const m of userMatches) {
      if (
        m.status === 'running' &&
        (m.whiteConnectionId === existing.id || m.blackConnectionId === existing.id)
      ) {
        try {
          await pauseMatch(m.id, idToken);
        } catch {
          // Ignore
        }
      }
    }
    await clearDeletedConnectionReferences(uid, existing.id, idToken);
    invalidateModelCache(`conn:${existing.id}`);
    await deleteConnectionDoc(uid, existing.id, idToken);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err, 'Failed to delete provider connection.');
  }
});

// --- Public Spectator Routes (Read-Only, Zero Auth Needed) ---
app.get('/api/public/matches', async (req: Request, res: Response) => {
  try {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : undefined;
    const limitParam = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
    const docs = await listPublicMatches(statusFilter, limitParam);
    res.json({
      matches: docs.map((d) => enrichMatchDTO(toMatchDTO(d))),
    });
  } catch (err) {
    handleRouteError(res, err, 'Unable to load public matches.');
  }
});

// --- Authenticated Match Management Routes ---
app.get('/api/matches', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    updateOwnerTokenForRunners(req.user!.id, req.idToken!);
    const docs = await listUserMatches(req.user!.id, req.idToken!, 100);
    res.json({
      matches: docs.map((d) => enrichMatchDTO(toMatchDTO(d, req.user!.id))),
    });
  } catch (err) {
    handleRouteError(res, err, 'Unable to load your matches.');
  }
});

app.post('/api/matches', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = createMatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid match settings.' });
    return;
  }
  const input = parsed.data;
  const uid = req.user!.id;
  const idToken = req.idToken!;

  try {
    // Enforce core rule: ALL AI players & fallbacks must belong to the same signed-in user
    const [whiteConn, blackConn] = await Promise.all([
      findConnectionByIdForUser(uid, input.whiteConnectionId, idToken),
      findConnectionByIdForUser(uid, input.blackConnectionId, idToken),
    ]);
    if (!whiteConn || !blackConn) {
      res.status(403).json({
        error: 'Both White and Black AI connections must belong to your signed-in account.',
      });
      return;
    }

    let whiteFbConn = null;
    if (input.whiteFallbackConnectionId || input.whiteFallbackModel) {
      if (!input.whiteFallbackConnectionId || !input.whiteFallbackModel) {
        res.status(400).json({ error: 'Select both a connection and model for White fallback.' });
        return;
      }
      whiteFbConn = await findConnectionByIdForUser(uid, input.whiteFallbackConnectionId, idToken);
      if (!whiteFbConn) {
        res.status(403).json({ error: 'White fallback AI connection must belong to your account.' });
        return;
      }
    }

    let blackFbConn = null;
    if (input.blackFallbackConnectionId || input.blackFallbackModel) {
      if (!input.blackFallbackConnectionId || !input.blackFallbackModel) {
        res.status(400).json({ error: 'Select both a connection and model for Black fallback.' });
        return;
      }
      blackFbConn = await findConnectionByIdForUser(uid, input.blackFallbackConnectionId, idToken);
      if (!blackFbConn) {
        res.status(403).json({ error: 'Black fallback AI connection must belong to your account.' });
        return;
      }
    }

    // Ensure stored keys can be decrypted right now before starting (empty key allowed for custom)
    try {
      resolveConnectionApiKey(whiteConn);
      resolveConnectionApiKey(blackConn);
      if (whiteFbConn) resolveConnectionApiKey(whiteFbConn);
      if (blackFbConn) resolveConnectionApiKey(blackFbConn);
    } catch {
      res.status(422).json({
        error:
          'One or more saved API keys could not be decrypted. Please re-enter them in Providers before starting a match.',
      });
      return;
    }

    const id = generateId();
    const title = (input.title?.trim() || `${input.whiteModel} vs ${input.blackModel}`).slice(0, 100);

    const created = await createMatchDoc(
      {
        id,
        userId: uid,
        ownerName: (req.user!.displayName || 'Arena Host').slice(0, 60),
        title,
        isPublic: input.isPublic,
        status: 'waiting',
        whiteConnectionId: whiteConn.id,
        whiteProvider: whiteConn.provider,
        whiteModel: input.whiteModel,
        whiteLabel: whiteConn.label,
        whiteFallbackConnectionId: whiteFbConn?.id ?? null,
        whiteFallbackProvider: whiteFbConn?.provider ?? null,
        whiteFallbackModel: whiteFbConn ? input.whiteFallbackModel! : null,
        whiteFallbackLabel: whiteFbConn?.label ?? null,
        blackConnectionId: blackConn.id,
        blackProvider: blackConn.provider,
        blackModel: input.blackModel,
        blackLabel: blackConn.label,
        blackFallbackConnectionId: blackFbConn?.id ?? null,
        blackFallbackProvider: blackFbConn?.provider ?? null,
        blackFallbackModel: blackFbConn ? input.blackFallbackModel! : null,
        blackFallbackLabel: blackFbConn?.label ?? null,
        moveDelayMs: input.moveDelayMs,
        maxPlies: input.maxPlies,
        currentFen: INITIAL_FEN,
        pgn: '',
        turn: 'w',
        moveCount: 0,
        result: null,
        resultReason: null,
        errorMessage: null,
        errorMeta: null,
        startedAt: null,
        completedAt: null,
      },
      idToken,
    );

    let matchDto = enrichMatchDTO(toMatchDTO(created.doc, uid));
    if (input.autoStart) {
      matchDto = { ...(await startOrResumeMatch(id, idToken, input.refreshToken)), isOwner: true };
    }

    res.status(201).json({ match: matchDto, moves: [] });
  } catch (err) {
    handleRouteError(res, err, 'Unable to create match.');
  }
});

app.get('/api/matches/:id', attachOptionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const matchId = String(req.params.id);
    const found = await findMatchById(matchId, req.idToken);
    if (!found) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const isOwner = Boolean(req.user && req.user.id === found.doc.userId);
    if (!found.doc.isPublic && !isOwner) {
      res.status(403).json({ error: 'This match is private.' });
      return;
    }
    if (isOwner && req.idToken) {
      updateOwnerTokenForRunners(req.user!.id, req.idToken);
      if (found.doc.status !== 'completed' && found.doc.status !== 'aborted') {
        await reconcileMatchIfGameOver(found.doc.id, req.idToken);
      }
    }
    const latest = (await findMatchById(matchId, req.idToken)) ?? found;
    const moves = (await listMatchMoves(latest.doc.id, req.idToken)).map(toMoveDTO);
    res.json({
      match: enrichMatchDTO(toMatchDTO(latest.doc, req.user?.id)),
      moves,
      thinking: getThinkingState(latest.doc.id),
    });
  } catch (err) {
    handleRouteError(res, err, 'Unable to load match.');
  }
});

app.post('/api/matches/:id/start', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const parsedBody = startMatchSchema.safeParse(req.body ?? {});
    const refreshToken = parsedBody.success ? parsedBody.data.refreshToken : undefined;
    const found = await findMatchById(String(req.params.id), req.idToken!);
    if (!found) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    if (found.doc.userId !== req.user!.id) {
      res.status(403).json({ error: 'Only the match owner can start or resume this match.' });
      return;
    }
    updateOwnerTokenForRunners(req.user!.id, req.idToken!, refreshToken);
    const match = {
      ...(await startOrResumeMatch(found.doc.id, req.idToken!, refreshToken)),
      isOwner: true,
    };
    res.json({ match });
  } catch (err) {
    if (err instanceof FirestoreRepoError) {
      handleRouteError(res, err, 'Unable to start match.');
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start match.' });
  }
});

app.post('/api/matches/:id/pause', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const found = await findMatchById(String(req.params.id), req.idToken!);
    if (!found) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    if (found.doc.userId !== req.user!.id) {
      res.status(403).json({ error: 'Only the match owner can pause this match.' });
      return;
    }
    const match = { ...(await pauseMatch(found.doc.id, req.idToken!)), isOwner: true };
    res.json({ match });
  } catch (err) {
    handleRouteError(res, err, 'Unable to pause match.');
  }
});

app.post('/api/matches/:id/abort', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const found = await findMatchById(String(req.params.id), req.idToken!);
    if (!found) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    if (found.doc.userId !== req.user!.id) {
      res.status(403).json({ error: 'Only the match owner can end this match.' });
      return;
    }
    const match = { ...(await abortMatch(found.doc.id, req.idToken!)), isOwner: true };
    res.json({ match });
  } catch (err) {
    handleRouteError(res, err, 'Unable to end match.');
  }
});

app.patch('/api/matches/:id/players', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const uid = req.user!.id;
    const idToken = req.idToken!;
    const found = await findMatchById(String(req.params.id), idToken);
    if (!found) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const doc = found.doc;
    if (doc.userId !== uid) {
      res.status(403).json({ error: 'Only the match owner can switch AI providers or models.' });
      return;
    }
    if (doc.status === 'completed' || doc.status === 'aborted') {
      res.status(400).json({ error: `Cannot switch models on a ${doc.status} match.` });
      return;
    }

    const parsed = updateMatchPlayersSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid player update.' });
      return;
    }
    const input = parsed.data;

    // Pause an active match cleanly before mutating players so in-flight requests stop
    if (doc.status === 'running') {
      await pauseMatch(doc.id, idToken);
    }

    // Resolve primary White
    let nextWhiteConnId = doc.whiteConnectionId;
    let nextWhiteProvider = doc.whiteProvider;
    let nextWhiteLabel = doc.whiteLabel;
    const nextWhiteModel = input.whiteModel ?? doc.whiteModel;
    if (input.whiteConnectionId) {
      const conn = await findConnectionByIdForUser(uid, input.whiteConnectionId, idToken);
      if (!conn) {
        res.status(403).json({ error: 'White AI connection must belong to your account.' });
        return;
      }
      try {
        resolveConnectionApiKey(conn);
      } catch {
        res.status(422).json({ error: 'Selected White API key could not be decrypted. Re-save it in Providers.' });
        return;
      }
      nextWhiteConnId = conn.id;
      nextWhiteProvider = conn.provider;
      nextWhiteLabel = conn.label;
    }

    // Resolve primary Black
    let nextBlackConnId = doc.blackConnectionId;
    let nextBlackProvider = doc.blackProvider;
    let nextBlackLabel = doc.blackLabel;
    const nextBlackModel = input.blackModel ?? doc.blackModel;
    if (input.blackConnectionId) {
      const conn = await findConnectionByIdForUser(uid, input.blackConnectionId, idToken);
      if (!conn) {
        res.status(403).json({ error: 'Black AI connection must belong to your account.' });
        return;
      }
      try {
        resolveConnectionApiKey(conn);
      } catch {
        res.status(422).json({ error: 'Selected Black API key could not be decrypted. Re-save it in Providers.' });
        return;
      }
      nextBlackConnId = conn.id;
      nextBlackProvider = conn.provider;
      nextBlackLabel = conn.label;
    }

    // Resolve White fallback
    let nextWhiteFbConnId = doc.whiteFallbackConnectionId ?? null;
    let nextWhiteFbProvider = doc.whiteFallbackProvider ?? null;
    let nextWhiteFbModel = doc.whiteFallbackModel ?? null;
    let nextWhiteFbLabel = doc.whiteFallbackLabel ?? null;
    if ('whiteFallbackConnectionId' in input || 'whiteFallbackModel' in input) {
      if (input.whiteFallbackConnectionId === null || input.whiteFallbackModel === null) {
        nextWhiteFbConnId = null;
        nextWhiteFbProvider = null;
        nextWhiteFbModel = null;
        nextWhiteFbLabel = null;
      } else {
        const fbConnId = input.whiteFallbackConnectionId ?? nextWhiteFbConnId;
        const fbModel = input.whiteFallbackModel ?? nextWhiteFbModel;
        if (!fbConnId || !fbModel) {
          res.status(400).json({ error: 'Select both a connection and model for White fallback, or clear both.' });
          return;
        }
        const conn = await findConnectionByIdForUser(uid, fbConnId, idToken);
        if (!conn) {
          res.status(403).json({ error: 'White fallback AI connection must belong to your account.' });
          return;
        }
        try {
          resolveConnectionApiKey(conn);
        } catch {
          res.status(422).json({ error: 'Selected White fallback API key could not be decrypted. Re-save it in Providers.' });
          return;
        }
        nextWhiteFbConnId = conn.id;
        nextWhiteFbProvider = conn.provider;
        nextWhiteFbModel = fbModel;
        nextWhiteFbLabel = conn.label;
      }
    }

    // Resolve Black fallback
    let nextBlackFbConnId = doc.blackFallbackConnectionId ?? null;
    let nextBlackFbProvider = doc.blackFallbackProvider ?? null;
    let nextBlackFbModel = doc.blackFallbackModel ?? null;
    let nextBlackFbLabel = doc.blackFallbackLabel ?? null;
    if ('blackFallbackConnectionId' in input || 'blackFallbackModel' in input) {
      if (input.blackFallbackConnectionId === null || input.blackFallbackModel === null) {
        nextBlackFbConnId = null;
        nextBlackFbProvider = null;
        nextBlackFbModel = null;
        nextBlackFbLabel = null;
      } else {
        const fbConnId = input.blackFallbackConnectionId ?? nextBlackFbConnId;
        const fbModel = input.blackFallbackModel ?? nextBlackFbModel;
        if (!fbConnId || !fbModel) {
          res.status(400).json({ error: 'Select both a connection and model for Black fallback, or clear both.' });
          return;
        }
        const conn = await findConnectionByIdForUser(uid, fbConnId, idToken);
        if (!conn) {
          res.status(403).json({ error: 'Black fallback AI connection must belong to your account.' });
          return;
        }
        try {
          resolveConnectionApiKey(conn);
        } catch {
          res.status(422).json({ error: 'Selected Black fallback API key could not be decrypted. Re-save it in Providers.' });
          return;
        }
        nextBlackFbConnId = conn.id;
        nextBlackFbProvider = conn.provider;
        nextBlackFbModel = fbModel;
        nextBlackFbLabel = conn.label;
      }
    }

    const nextStatus = doc.status === 'error' ? 'paused' : doc.status;

    // Preserve currentFen, pgn, turn, moveCount, and moves history strictly untouched.
    const updated = await updateMatchFields(
      doc.id,
      {
        status: nextStatus,
        whiteConnectionId: nextWhiteConnId,
        whiteProvider: nextWhiteProvider,
        whiteModel: nextWhiteModel,
        whiteLabel: nextWhiteLabel,
        whiteFallbackConnectionId: nextWhiteFbConnId,
        whiteFallbackProvider: nextWhiteFbProvider,
        whiteFallbackModel: nextWhiteFbModel,
        whiteFallbackLabel: nextWhiteFbLabel,
        blackConnectionId: nextBlackConnId,
        blackProvider: nextBlackProvider,
        blackModel: nextBlackModel,
        blackLabel: nextBlackLabel,
        blackFallbackConnectionId: nextBlackFbConnId,
        blackFallbackProvider: nextBlackFbProvider,
        blackFallbackModel: nextBlackFbModel,
        blackFallbackLabel: nextBlackFbLabel,
        errorMessage: null,
        errorMeta: null,
      },
      idToken,
    );

    let updatedDto = enrichMatchDTO(toMatchDTO(updated.doc, uid));
    broadcast(doc.id, { type: 'match:status', match: enrichMatchDTO(toMatchDTO(updated.doc)) });

    if (input.resume) {
      try {
        updatedDto = {
          ...(await startOrResumeMatch(doc.id, idToken, input.refreshToken)),
          isOwner: true,
        };
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Saved changes, but could not resume match.' });
        return;
      }
    }

    res.json({ match: updatedDto });
  } catch (err) {
    handleRouteError(res, err, 'Unable to update match players.');
  }
});

app.patch('/api/matches/:id/visibility', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const found = await findMatchById(String(req.params.id), req.idToken!);
    if (!found) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    if (found.doc.userId !== req.user!.id) {
      res.status(403).json({ error: 'Only the match owner can change visibility.' });
      return;
    }
    const parsed = updateMatchVisibilitySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid visibility setting.' });
      return;
    }
    const updated = await updateMatchFields(
      found.doc.id,
      { isPublic: parsed.data.isPublic },
      req.idToken!,
    );
    res.json({ match: enrichMatchDTO(toMatchDTO(updated.doc, req.user!.id)) });
  } catch (err) {
    handleRouteError(res, err, 'Unable to update match visibility.');
  }
});

app.delete('/api/matches/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const found = await findMatchById(String(req.params.id), req.idToken!);
    if (!found) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    if (found.doc.userId !== req.user!.id) {
      res.status(403).json({ error: 'Only the match owner can delete this match.' });
      return;
    }
    if (found.doc.status === 'running') {
      await pauseMatch(found.doc.id, req.idToken!);
    }
    await deleteMatchWithMoves(found.doc.id, req.idToken!);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err, 'Unable to delete match.');
  }
});

// Unknown API routes return clean JSON 404
app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// --- HTTP + WebSocket Server ---
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  void (async () => {
    try {
      const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (reqUrl.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      const matchId = reqUrl.searchParams.get('matchId');
      if (!matchId) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      const session = await resolveSessionFromHeaders(
        request.headers.authorization,
        request.headers.cookie,
      );

      let found;
      try {
        found = await findMatchById(matchId, session?.idToken);
      } catch (err) {
        if (err instanceof FirestoreRepoError && err.httpStatus === 403) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
        throw err;
      }
      if (!found) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const isOwner = Boolean(session && session.user.id === found.doc.userId);
      if (!found.doc.isPublic && !isOwner) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      if (isOwner && session?.idToken) {
        updateOwnerTokenForRunners(session.user.id, session.idToken);
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        joinMatchRoom(matchId, ws);

        // Send initial authoritative state snapshot from Firestore on join
        void (async () => {
          try {
            if (isOwner && session?.idToken && found.doc.status !== 'completed' && found.doc.status !== 'aborted') {
              await reconcileMatchIfGameOver(matchId, session.idToken);
            }
            const fresh = (await findMatchById(matchId, session?.idToken)) ?? found;
            const moves = (await listMatchMoves(matchId, session?.idToken)).map(toMoveDTO);
            if (ws.readyState === 1) {
              ws.send(
                JSON.stringify({
                  type: 'match:state' as const,
                  match: enrichMatchDTO(toMatchDTO(fresh.doc, session?.user.id)),
                  moves,
                  thinking: getThinkingState(matchId),
                }),
              );
            }
          } catch {
            // Keep socket open for live broadcast updates
          }
        })();

        // Spectators are strictly read-only; only respond to lightweight pings
        ws.on('message', (data) => {
          try {
            const msg = JSON.parse(String(data)) as { type?: string };
            if (msg.type === 'ping') {
              ws.send(JSON.stringify({ type: 'pong' }));
            }
          } catch {
            // Ignore malformed spectator payloads
          }
        });

        ws.on('close', () => {
          leaveMatchRoom(matchId, ws);
        });

        ws.on('error', () => {
          leaveMatchRoom(matchId, ws);
        });
      });
    } catch {
      try {
        socket.destroy();
      } catch {
        // Already closed
      }
    }
  })();
});

// --- Frontend Serving (Vite dev middleware or built dist/) ---
async function mountFrontend(): Promise<void> {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
    // Catch-all HTML fallback for deep links like /match/:id
    app.use('*', async (req, res, next) => {
      try {
        const templatePath = path.resolve(process.cwd(), 'index.html');
        const template = fs.readFileSync(templatePath, 'utf-8');
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }
}

await mountFrontend();

server.listen(PORT, '0.0.0.0', () => {
  console.log(
    `[RookArena] Server listening on http://0.0.0.0:${PORT} (${IS_PROD ? 'production' : 'development'}) — DB: Cloud Firestore`,
  );
});

const shutdown = () => {
  stopAllActiveMatches();
  server.close(() => {
    process.exit(0);
  });
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
