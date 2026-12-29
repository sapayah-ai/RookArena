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
  issueSession,
  rateLimitAuth,
  requireAuth,
  resolveSessionFromHeaders,
  revokeCurrentSession,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  encryptSecret,
  generateId,
  hashPassword,
  isEncryptionKeyConfigured,
  maskApiKey,
  verifyPassword,
} from './server/crypto.ts';
import {
  createUser,
  deleteUserSessions,
  findConnectionByIdForUser,
  findMatchById,
  findUserByEmail,
  findUserById,
  getDb,
  listMatchMoves,
  listPublicMatches,
  listUserConnections,
  listUserMatches,
  pruneExpiredSessions,
  resolveConnectionApiKey,
  toConnectionDTO,
  toMatchDTO,
  toMoveDTO,
  toUserDTO,
} from './server/db.ts';
import {
  abortMatch,
  broadcast,
  enrichMatchDTO,
  getThinkingState,
  joinMatchRoom,
  leaveMatchRoom,
  pauseMatch,
  reconcileMatchIfGameOver,
  startOrResumeMatch,
  stopAllActiveMatches,
} from './server/matchEngine.ts';
import {
  discoverProviderModels,
  invalidateModelCache,
  testProviderConnection,
} from './server/providers.ts';
import { UnsafeUrlError, assertSafeCustomBaseUrl } from './server/urlGuard.ts';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Initialize DB on boot
const db = getDb();
pruneExpiredSessions(db);
setInterval(() => {
  try {
    pruneExpiredSessions(getDb());
  } catch {
    // Non-fatal cleanup tick
  }
}, 1000 * 60 * 30).unref();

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

// --- Validation Schemas ---
const registerSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(160),
  displayName: z.string().trim().min(2, 'Display name must be at least 2 characters.').max(60),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(160),
  password: z.string().min(1, 'Password is required.').max(128),
});

const updateProfileSchema = z.object({
  displayName: z.string().trim().min(2, 'Display name must be at least 2 characters.').max(60),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(128),
  newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(128),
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
});

const updateMatchVisibilitySchema = z.object({
  isPublic: z.boolean(),
});

// --- Health & Provider Metadata ---
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    encryptionKeyConfigured: isEncryptionKeyConfigured(),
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

// --- Auth Routes ---
app.post('/api/auth/register', rateLimitAuth, (req: Request, res: Response) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data.' });
    return;
  }
  const { email, displayName, password } = parsed.data;
  if (findUserByEmail(db, email)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }
  const passwordHash = hashPassword(password);
  const userRow = createUser(db, email, displayName, passwordHash);
  const token = issueSession(req, res, userRow.id);
  res.status(201).json({ user: toUserDTO(userRow), token });
});

app.post('/api/auth/login', rateLimitAuth, (req: Request, res: Response) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid login data.' });
    return;
  }
  const { email, password } = parsed.data;
  const userRow = findUserByEmail(db, email);
  if (!userRow || !verifyPassword(password, userRow.password_hash)) {
    res.status(401).json({ error: 'Incorrect email or password.' });
    return;
  }
  const token = issueSession(req, res, userRow.id);
  res.json({ user: toUserDTO(userRow), token });
});

app.post('/api/auth/logout', (req: AuthenticatedRequest, res: Response) => {
  revokeCurrentSession(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', attachOptionalAuth, (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    res.json({ user: null, encryptionKeyConfigured: isEncryptionKeyConfigured() });
    return;
  }
  res.json({ user: req.user, encryptionKeyConfigured: isEncryptionKeyConfigured() });
});

// --- Account Management Routes ---
app.patch('/api/account/profile', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile data.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare(`UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?`).run(
    parsed.data.displayName,
    now,
    req.user!.id,
  );
  const updated = findUserById(db, req.user!.id)!;
  res.json({ user: toUserDTO(updated) });
});

app.patch('/api/account/password', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password input.' });
    return;
  }
  const userRow = findUserById(db, req.user!.id)!;
  if (!verifyPassword(parsed.data.currentPassword, userRow.password_hash)) {
    res.status(400).json({ error: 'Current password is incorrect.' });
    return;
  }
  const newHash = hashPassword(parsed.data.newPassword);
  const now = new Date().toISOString();
  db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(
    newHash,
    now,
    req.user!.id,
  );
  // Revoke all other active sessions on password change
  deleteUserSessions(db, req.user!.id, req.sessionTokenHash);
  res.json({ ok: true });
});

app.delete('/api/account', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const userMatches = listUserMatches(db, req.user!.id, 500);
  for (const m of userMatches) {
    if (m.status === 'running') {
      try {
        abortMatch(m.id);
      } catch {
        // Continue deleting
      }
    }
  }
  db.prepare(`DELETE FROM users WHERE id = ?`).run(req.user!.id);
  revokeCurrentSession(req, res);
  res.json({ ok: true });
});

// --- BYOK AI Provider Connection Routes (Strictly owner-only, keys never returned) ---
app.get('/api/connections', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const rows = listUserConnections(db, req.user!.id);
  res.json({
    connections: rows.map(toConnectionDTO),
    encryptionKeyConfigured: isEncryptionKeyConfigured(),
  });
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

  const encrypted = rawApiKey
    ? encryptSecret(rawApiKey)
    : { encryptedKey: '', iv: '', authTag: '' };
  const keyHint = rawApiKey ? maskApiKey(rawApiKey) : 'No key';
  const now = new Date().toISOString();
  const id = generateId();

  db.prepare(
    `INSERT INTO ai_connections (
      id, user_id, provider, label, base_url, default_model, encrypted_key, iv, auth_tag, key_hint,
      last_tested_at, last_test_status, last_test_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'untested', NULL, ?, ?)`,
  ).run(
    id,
    req.user!.id,
    provider,
    label,
    normalizedBaseUrl,
    defaultModel,
    encrypted.encryptedKey,
    encrypted.iv,
    encrypted.authTag,
    keyHint,
    now,
    now,
  );

  const created = findConnectionByIdForUser(db, id, req.user!.id)!;
  res.status(201).json({ connection: toConnectionDTO(created) });
});

app.patch('/api/connections/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const existing = findConnectionByIdForUser(db, String(req.params.id), req.user!.id);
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
  const now = new Date().toISOString();
  const nextLabel = parsed.data.label ?? existing.label;

  let nextBaseUrl = existing.base_url ?? null;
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
    baseUrlChanged = nextBaseUrl !== (existing.base_url ?? null);
  }

  const nextDefaultModel = isCustom
    ? parsed.data.defaultModel !== undefined
      ? (parsed.data.defaultModel ?? '').trim() || null
      : (existing.default_model ?? null)
    : null;
  const defaultModelChanged = nextDefaultModel !== (existing.default_model ?? null);

  const incomingKey = (parsed.data.apiKey ?? '').trim();
  if (incomingKey) {
    if (!isCustom && incomingKey.length < 10) {
      res.status(400).json({ error: 'Enter a valid API key.' });
      return;
    }
    invalidateModelCache(`conn:${existing.id}`);
    const encrypted = encryptSecret(incomingKey);
    const keyHint = maskApiKey(incomingKey);
    db.prepare(
      `UPDATE ai_connections
       SET label = ?, base_url = ?, default_model = ?, encrypted_key = ?, iv = ?, auth_tag = ?, key_hint = ?,
           last_tested_at = NULL, last_test_status = 'untested', last_test_error = NULL, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      nextLabel,
      nextBaseUrl,
      nextDefaultModel,
      encrypted.encryptedKey,
      encrypted.iv,
      encrypted.authTag,
      keyHint,
      now,
      existing.id,
      req.user!.id,
    );
  } else if (isCustom && parsed.data.clearApiKey) {
    invalidateModelCache(`conn:${existing.id}`);
    db.prepare(
      `UPDATE ai_connections
       SET label = ?, base_url = ?, default_model = ?, encrypted_key = '', iv = '', auth_tag = '', key_hint = 'No key',
           last_tested_at = NULL, last_test_status = 'untested', last_test_error = NULL, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(nextLabel, nextBaseUrl, nextDefaultModel, now, existing.id, req.user!.id);
  } else {
    if (baseUrlChanged || defaultModelChanged) {
      invalidateModelCache(`conn:${existing.id}`);
      db.prepare(
        `UPDATE ai_connections
         SET label = ?, base_url = ?, default_model = ?,
             last_tested_at = NULL, last_test_status = 'untested', last_test_error = NULL, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).run(nextLabel, nextBaseUrl, nextDefaultModel, now, existing.id, req.user!.id);
    } else {
      db.prepare(
        `UPDATE ai_connections SET label = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
      ).run(nextLabel, now, existing.id, req.user!.id);
    }
  }

  const updated = findConnectionByIdForUser(db, existing.id, req.user!.id)!;
  res.json({ connection: toConnectionDTO(updated) });
});

app.get('/api/connections/:id/models', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const existing = findConnectionByIdForUser(db, String(req.params.id), req.user!.id);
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
      baseUrl: existing.base_url ?? null,
      defaultModel: existing.default_model ?? null,
      customLabel: existing.label,
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to discover models from provider.',
    });
  }
});

app.post('/api/connections/:id/test', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const existing = findConnectionByIdForUser(db, String(req.params.id), req.user!.id);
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
    db.prepare(
      `UPDATE ai_connections SET last_tested_at = ?, last_test_status = 'error', last_test_error = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
    ).run(new Date().toISOString(), msg, new Date().toISOString(), existing.id, req.user!.id);
    const updated = findConnectionByIdForUser(db, existing.id, req.user!.id)!;
    res.status(422).json({ ok: false, error: msg, connection: toConnectionDTO(updated) });
    return;
  }

  const result = await testProviderConnection(existing.provider, apiKey, {
    baseUrl: existing.base_url ?? null,
    defaultModel: existing.default_model ?? null,
    customLabel: existing.label,
  });
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE ai_connections
     SET last_tested_at = ?, last_test_status = ?, last_test_error = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
  ).run(now, result.ok ? 'ok' : 'error', result.ok ? null : result.error ?? 'Connection failed.', now, existing.id, req.user!.id);

  const updated = findConnectionByIdForUser(db, existing.id, req.user!.id)!;
  res.json({
    ok: result.ok,
    modelTested: result.modelTested,
    latencyMs: result.latencyMs,
    error: result.error,
    connection: toConnectionDTO(updated),
  });
});

app.delete('/api/connections/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const existing = findConnectionByIdForUser(db, String(req.params.id), req.user!.id);
  if (!existing) {
    res.status(404).json({ error: 'Connection not found.' });
    return;
  }
  // Pause any running match owned by this user that references this connection
  const running = db
    .prepare(
      `SELECT id FROM matches WHERE user_id = ? AND status = 'running' AND (white_connection_id = ? OR black_connection_id = ?)`,
    )
    .all(req.user!.id, existing.id, existing.id) as Array<{ id: string }>;
  for (const m of running) {
    try {
      pauseMatch(m.id);
    } catch {
      // Ignore
    }
  }
  invalidateModelCache(`conn:${existing.id}`);
  db.prepare(`DELETE FROM ai_connections WHERE id = ? AND user_id = ?`).run(
    existing.id,
    req.user!.id,
  );
  res.json({ ok: true });
});

// --- Public Spectator Routes (Read-Only, Zero Auth Needed) ---
app.get('/api/public/matches', (req: Request, res: Response) => {
  const statusFilter = typeof req.query.status === 'string' ? req.query.status : undefined;
  const limitParam = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
  const rows = listPublicMatches(db, statusFilter, limitParam);
  res.json({
    matches: rows.map((r) => enrichMatchDTO(toMatchDTO(r))),
  });
});

// --- Authenticated Match Management Routes ---
app.get('/api/matches', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const rows = listUserMatches(db, req.user!.id, 100);
  res.json({
    matches: rows.map((r) => enrichMatchDTO(toMatchDTO(r, req.user!.id))),
  });
});

app.post('/api/matches', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const parsed = createMatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid match settings.' });
    return;
  }
  const input = parsed.data;

  // Enforce core rule: ALL AI players & fallbacks must belong to the same signed-in user
  const whiteConn = findConnectionByIdForUser(db, input.whiteConnectionId, req.user!.id);
  const blackConn = findConnectionByIdForUser(db, input.blackConnectionId, req.user!.id);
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
    whiteFbConn = findConnectionByIdForUser(db, input.whiteFallbackConnectionId, req.user!.id);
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
    blackFbConn = findConnectionByIdForUser(db, input.blackFallbackConnectionId, req.user!.id);
    if (!blackFbConn) {
      res.status(403).json({ error: 'Black fallback AI connection must belong to your account.' });
      return;
    }
  }

  // Ensure stored keys can be decrypted right now before starting (empty key allowed for custom)
  try {
    resolveConnectionApiKey(whiteConn);
    resolveConnectionApiKey(blackConn);
    if (whiteFbConn) {
      resolveConnectionApiKey(whiteFbConn);
    }
    if (blackFbConn) {
      resolveConnectionApiKey(blackFbConn);
    }
  } catch {
    res.status(422).json({
      error:
        'One or more saved API keys could not be decrypted. Please re-enter them in Providers before starting a match.',
    });
    return;
  }

  const now = new Date().toISOString();
  const id = generateId();
  const title =
    input.title?.trim() || `${input.whiteModel} vs ${input.blackModel}`;

  db.prepare(
    `INSERT INTO matches (
      id, user_id, title, is_public, status,
      white_connection_id, white_provider, white_model, white_label,
      white_fallback_connection_id, white_fallback_provider, white_fallback_model, white_fallback_label,
      black_connection_id, black_provider, black_model, black_label,
      black_fallback_connection_id, black_fallback_provider, black_fallback_model, black_fallback_label,
      move_delay_ms, max_plies, current_fen, pgn, turn, move_count,
      result, result_reason, error_message, error_meta_json, started_at, completed_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'w', 0, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
  ).run(
    id,
    req.user!.id,
    title,
    input.isPublic ? 1 : 0,
    whiteConn.id,
    whiteConn.provider,
    input.whiteModel,
    whiteConn.label,
    whiteFbConn?.id ?? null,
    whiteFbConn?.provider ?? null,
    whiteFbConn ? input.whiteFallbackModel! : null,
    whiteFbConn?.label ?? null,
    blackConn.id,
    blackConn.provider,
    input.blackModel,
    blackConn.label,
    blackFbConn?.id ?? null,
    blackFbConn?.provider ?? null,
    blackFbConn ? input.blackFallbackModel! : null,
    blackFbConn?.label ?? null,
    input.moveDelayMs,
    input.maxPlies,
    INITIAL_FEN,
    now,
    now,
  );

  let matchDto = enrichMatchDTO(toMatchDTO(findMatchById(db, id)!, req.user!.id));
  if (input.autoStart) {
    matchDto = { ...startOrResumeMatch(id), isOwner: true };
  }

  res.status(201).json({ match: matchDto, moves: [] });
});

app.get('/api/matches/:id', attachOptionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  const isOwner = Boolean(req.user && req.user.id === row.user_id);
  if (!row.is_public && !isOwner) {
    res.status(403).json({ error: 'This match is private.' });
    return;
  }
  if (row.status !== 'completed' && row.status !== 'aborted') {
    reconcileMatchIfGameOver(row.id);
  }
  const latestRow = findMatchById(db, row.id)!;
  const moves = listMatchMoves(db, latestRow.id).map(toMoveDTO);
  res.json({
    match: enrichMatchDTO(toMatchDTO(latestRow, req.user?.id)),
    moves,
    thinking: getThinkingState(latestRow.id),
  });
});

app.post('/api/matches/:id/start', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  if (row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'Only the match owner can start or resume this match.' });
    return;
  }
  try {
    const match = { ...startOrResumeMatch(row.id), isOwner: true };
    res.json({ match });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start match.' });
  }
});

app.post('/api/matches/:id/pause', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  if (row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'Only the match owner can pause this match.' });
    return;
  }
  const match = { ...pauseMatch(row.id), isOwner: true };
  res.json({ match });
});

app.post('/api/matches/:id/abort', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  if (row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'Only the match owner can end this match.' });
    return;
  }
  const match = { ...abortMatch(row.id), isOwner: true };
  res.json({ match });
});

app.patch('/api/matches/:id/players', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  if (row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'Only the match owner can switch AI providers or models.' });
    return;
  }
  if (row.status === 'completed' || row.status === 'aborted') {
    res.status(400).json({ error: `Cannot switch models on a ${row.status} match.` });
    return;
  }

  const parsed = updateMatchPlayersSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid player update.' });
    return;
  }
  const input = parsed.data;

  // Pause an active match cleanly before mutating players so in-flight requests stop
  if (row.status === 'running') {
    pauseMatch(row.id);
  }

  // Resolve primary White
  let nextWhiteConnId = row.white_connection_id;
  let nextWhiteProvider = row.white_provider;
  let nextWhiteLabel = row.white_label;
  let nextWhiteModel = input.whiteModel ?? row.white_model;
  if (input.whiteConnectionId) {
    const conn = findConnectionByIdForUser(db, input.whiteConnectionId, req.user!.id);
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
  let nextBlackConnId = row.black_connection_id;
  let nextBlackProvider = row.black_provider;
  let nextBlackLabel = row.black_label;
  let nextBlackModel = input.blackModel ?? row.black_model;
  if (input.blackConnectionId) {
    const conn = findConnectionByIdForUser(db, input.blackConnectionId, req.user!.id);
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
  let nextWhiteFbConnId = row.white_fallback_connection_id ?? null;
  let nextWhiteFbProvider = row.white_fallback_provider ?? null;
  let nextWhiteFbModel = row.white_fallback_model ?? null;
  let nextWhiteFbLabel = row.white_fallback_label ?? null;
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
      const conn = findConnectionByIdForUser(db, fbConnId, req.user!.id);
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
  let nextBlackFbConnId = row.black_fallback_connection_id ?? null;
  let nextBlackFbProvider = row.black_fallback_provider ?? null;
  let nextBlackFbModel = row.black_fallback_model ?? null;
  let nextBlackFbLabel = row.black_fallback_label ?? null;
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
      const conn = findConnectionByIdForUser(db, fbConnId, req.user!.id);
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

  const nextStatus = row.status === 'error' ? 'paused' : row.status;
  const now = new Date().toISOString();

  // Preserve current_fen, pgn, turn, move_count, and moves history strictly untouched.
  db.prepare(
    `UPDATE matches
     SET status = ?,
         white_connection_id = ?,
         white_provider = ?,
         white_model = ?,
         white_label = ?,
         white_fallback_connection_id = ?,
         white_fallback_provider = ?,
         white_fallback_model = ?,
         white_fallback_label = ?,
         black_connection_id = ?,
         black_provider = ?,
         black_model = ?,
         black_label = ?,
         black_fallback_connection_id = ?,
         black_fallback_provider = ?,
         black_fallback_model = ?,
         black_fallback_label = ?,
         error_message = NULL,
         error_meta_json = NULL,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    nextStatus,
    nextWhiteConnId,
    nextWhiteProvider,
    nextWhiteModel,
    nextWhiteLabel,
    nextWhiteFbConnId,
    nextWhiteFbProvider,
    nextWhiteFbModel,
    nextWhiteFbLabel,
    nextBlackConnId,
    nextBlackProvider,
    nextBlackModel,
    nextBlackLabel,
    nextBlackFbConnId,
    nextBlackFbProvider,
    nextBlackFbModel,
    nextBlackFbLabel,
    now,
    row.id,
  );

  let updatedDto = enrichMatchDTO(toMatchDTO(findMatchById(db, row.id)!, req.user!.id));
  broadcast(row.id, { type: 'match:status', match: enrichMatchDTO(toMatchDTO(findMatchById(db, row.id)!)) });

  if (input.resume) {
    try {
      updatedDto = { ...startOrResumeMatch(row.id), isOwner: true };
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Saved changes, but could not resume match.' });
      return;
    }
  }

  res.json({ match: updatedDto });
});

app.patch('/api/matches/:id/visibility', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  if (row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'Only the match owner can change visibility.' });
    return;
  }
  const parsed = updateMatchVisibilitySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid visibility setting.' });
    return;
  }
  db.prepare(`UPDATE matches SET is_public = ?, updated_at = ? WHERE id = ?`).run(
    parsed.data.isPublic ? 1 : 0,
    new Date().toISOString(),
    row.id,
  );
  const updated = findMatchById(db, row.id)!;
  res.json({ match: enrichMatchDTO(toMatchDTO(updated, req.user!.id)) });
});

app.delete('/api/matches/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  if (row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'Only the match owner can delete this match.' });
    return;
  }
  if (row.status === 'running') {
    pauseMatch(row.id);
  }
  db.prepare(`DELETE FROM matches WHERE id = ?`).run(row.id);
  res.json({ ok: true });
});

// Unknown API routes return clean JSON 404
app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// --- HTTP + WebSocket Server ---
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  if (reqUrl.pathname !== '/ws') {
    // Let Vite HMR or other upgrades fail gracefully if disabled
    socket.destroy();
    return;
  }

  const matchId = reqUrl.searchParams.get('matchId');
  if (!matchId) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }

  const row = findMatchById(db, matchId);
  if (!row) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  const viewer = resolveSessionFromHeaders(
    request.headers.authorization,
    request.headers.cookie,
  );
  const isOwner = Boolean(viewer && viewer.id === row.user_id);

  if (!row.is_public && !isOwner) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    joinMatchRoom(matchId, ws);

    // Send initial authoritative state snapshot on join
    if (row.status !== 'completed' && row.status !== 'aborted') {
      reconcileMatchIfGameOver(matchId);
    }
    const freshRow = findMatchById(db, matchId);
    if (freshRow) {
      const moves = listMatchMoves(db, matchId).map(toMoveDTO);
      const initPayload = {
        type: 'match:state' as const,
        match: enrichMatchDTO(toMatchDTO(freshRow, viewer?.id)),
        moves,
        thinking: getThinkingState(matchId),
      };
      ws.send(JSON.stringify(initPayload));
    }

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
  console.log(`[RookArena] Server listening on http://0.0.0.0:${PORT} (${IS_PROD ? 'production' : 'development'})`);
});

const shutdown = () => {
  stopAllActiveMatches();
  server.close(() => {
    process.exit(0);
  });
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
