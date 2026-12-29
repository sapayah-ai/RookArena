import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AIProvider,
  AIConnectionDTO,
  MatchDTO,
  MatchErrorMeta,
  MatchResult,
  MatchStatus,
  MoveDTO,
  UserDTO,
} from '../shared/types.ts';
import { decryptSecret, generateId } from './crypto.ts';

let dbInstance: Database.Database | null = null;

export interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  created_at: string;
  updated_at: string;
}

export interface AIConnectionRow {
  id: string;
  user_id: string;
  provider: AIProvider;
  label: string;
  base_url?: string | null;
  default_model?: string | null;
  encrypted_key: string;
  iv: string;
  auth_tag: string;
  key_hint: string;
  last_tested_at: string | null;
  last_test_status: 'ok' | 'error' | 'untested';
  last_test_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface MatchRow {
  id: string;
  user_id: string;
  owner_name?: string;
  title: string;
  is_public: number;
  status: MatchStatus;
  white_connection_id: string | null;
  white_provider: AIProvider;
  white_model: string;
  white_label: string;
  white_fallback_connection_id?: string | null;
  white_fallback_provider?: AIProvider | null;
  white_fallback_model?: string | null;
  white_fallback_label?: string | null;
  black_connection_id: string | null;
  black_provider: AIProvider;
  black_model: string;
  black_label: string;
  black_fallback_connection_id?: string | null;
  black_fallback_provider?: AIProvider | null;
  black_fallback_model?: string | null;
  black_fallback_label?: string | null;
  move_delay_ms: number;
  max_plies: number;
  current_fen: string;
  pgn: string;
  turn: 'w' | 'b';
  move_count: number;
  result: MatchResult;
  result_reason: string | null;
  error_message: string | null;
  error_meta_json?: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MoveRow {
  id: string;
  match_id: string;
  ply: number;
  color: 'w' | 'b';
  san: string;
  uci: string;
  from_sq: string;
  to_sq: string;
  promotion: string | null;
  fen_after: string;
  provider: AIProvider;
  model: string;
  latency_ms: number;
  attempts: number;
  rationale: string | null;
  created_at: string;
}

export function getDb(customPath?: string): Database.Database {
  if (dbInstance && !customPath) {
    return dbInstance;
  }
  const dbPath = customPath || process.env.DATABASE_PATH?.trim() || path.resolve(process.cwd(), 'data', 'rookarena.db');
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  initializeSchema(db);
  if (!customPath) {
    dbInstance = db;
    recoverOrphanedMatches(db);
  }
  return db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

const PROVIDER_CHECK_SQL = `'gemini', 'groq', 'openrouter', 'cerebras', 'openai', 'anthropic', 'xai', 'deepseek', 'custom'`;

function initializeSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_connections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL CHECK(provider IN (${PROVIDER_CHECK_SQL})),
      label TEXT NOT NULL,
      base_url TEXT,
      default_model TEXT,
      encrypted_key TEXT NOT NULL,
      iv TEXT NOT NULL,
      auth_tag TEXT NOT NULL,
      key_hint TEXT NOT NULL,
      last_tested_at TEXT,
      last_test_status TEXT NOT NULL DEFAULT 'untested' CHECK(last_test_status IN ('ok', 'error', 'untested')),
      last_test_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      is_public INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting', 'running', 'paused', 'completed', 'aborted', 'error')),
      white_connection_id TEXT,
      white_provider TEXT NOT NULL CHECK(white_provider IN (${PROVIDER_CHECK_SQL})),
      white_model TEXT NOT NULL,
      white_label TEXT NOT NULL,
      black_connection_id TEXT,
      black_provider TEXT NOT NULL CHECK(black_provider IN (${PROVIDER_CHECK_SQL})),
      black_model TEXT NOT NULL,
      black_label TEXT NOT NULL,
      move_delay_ms INTEGER NOT NULL DEFAULT 1200,
      max_plies INTEGER NOT NULL DEFAULT 160,
      current_fen TEXT NOT NULL,
      pgn TEXT NOT NULL DEFAULT '',
      turn TEXT NOT NULL DEFAULT 'w' CHECK(turn IN ('w', 'b')),
      move_count INTEGER NOT NULL DEFAULT 0,
      result TEXT CHECK(result IS NULL OR result IN ('1-0', '0-1', '1/2-1/2')),
      result_reason TEXT,
      error_message TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (white_connection_id) REFERENCES ai_connections(id) ON DELETE SET NULL,
      FOREIGN KEY (black_connection_id) REFERENCES ai_connections(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS moves (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      ply INTEGER NOT NULL,
      color TEXT NOT NULL CHECK(color IN ('w', 'b')),
      san TEXT NOT NULL,
      uci TEXT NOT NULL,
      from_sq TEXT NOT NULL,
      to_sq TEXT NOT NULL,
      promotion TEXT,
      fen_after TEXT NOT NULL,
      provider TEXT NOT NULL CHECK(provider IN (${PROVIDER_CHECK_SQL})),
      model TEXT NOT NULL,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 1,
      rationale TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(match_id, ply),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );
  `);

  migrateLegacyProviderChecks(db);
  ensureConnectionCustomColumns(db);
  ensureMatchFallbackColumns(db);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_connections_user ON ai_connections(user_id);
    CREATE INDEX IF NOT EXISTS idx_matches_user ON matches(user_id);
    CREATE INDEX IF NOT EXISTS idx_matches_public_updated ON matches(is_public, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_moves_match_ply ON moves(match_id, ply ASC);
  `);
}

function ensureMatchFallbackColumns(db: Database.Database): void {
  const existingCols = new Set(
    (db.prepare(`PRAGMA table_info(matches)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const additions: Array<[string, string]> = [
    ['white_fallback_connection_id', 'TEXT'],
    ['white_fallback_provider', 'TEXT'],
    ['white_fallback_model', 'TEXT'],
    ['white_fallback_label', 'TEXT'],
    ['black_fallback_connection_id', 'TEXT'],
    ['black_fallback_provider', 'TEXT'],
    ['black_fallback_model', 'TEXT'],
    ['black_fallback_label', 'TEXT'],
    ['error_meta_json', 'TEXT'],
  ];
  for (const [col, type] of additions) {
    if (!existingCols.has(col)) {
      db.exec(`ALTER TABLE matches ADD COLUMN ${col} ${type}`);
    }
  }
}

function ensureConnectionCustomColumns(db: Database.Database): void {
  const existingCols = new Set(
    (db.prepare(`PRAGMA table_info(ai_connections)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const additions: Array<[string, string]> = [
    ['base_url', 'TEXT'],
    ['default_model', 'TEXT'],
  ];
  for (const [col, type] of additions) {
    if (!existingCols.has(col)) {
      db.exec(`ALTER TABLE ai_connections ADD COLUMN ${col} ${type}`);
    }
  }
}

function tableNeedsProviderMigration(db: Database.Database, tableName: string): boolean {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName) as { sql?: string } | undefined;
  return Boolean(row?.sql && !row.sql.includes("'custom'"));
}

function copyTableCommonColumns(
  db: Database.Database,
  sourceTable: string,
  targetTable: string,
): void {
  const srcCols = new Set(
    (db.prepare(`PRAGMA table_info(${sourceTable})`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const dstCols = (db.prepare(`PRAGMA table_info(${targetTable})`).all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
  const common = dstCols.filter((c) => srcCols.has(c));
  const colList = common.join(', ');
  db.exec(`INSERT INTO ${targetTable} (${colList}) SELECT ${colList} FROM ${sourceTable}`);
}

function migrateLegacyProviderChecks(db: Database.Database): void {
  const needsConn = tableNeedsProviderMigration(db, 'ai_connections');
  const needsMatches = tableNeedsProviderMigration(db, 'matches');
  const needsMoves = tableNeedsProviderMigration(db, 'moves');

  if (!needsConn && !needsMatches && !needsMoves) {
    return;
  }

  db.pragma('foreign_keys = OFF');
  try {
    const tx = db.transaction(() => {
      if (needsConn) {
        db.exec(`
          CREATE TABLE ai_connections_v2 (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            provider TEXT NOT NULL CHECK(provider IN (${PROVIDER_CHECK_SQL})),
            label TEXT NOT NULL,
            base_url TEXT,
            default_model TEXT,
            encrypted_key TEXT NOT NULL,
            iv TEXT NOT NULL,
            auth_tag TEXT NOT NULL,
            key_hint TEXT NOT NULL,
            last_tested_at TEXT,
            last_test_status TEXT NOT NULL DEFAULT 'untested' CHECK(last_test_status IN ('ok', 'error', 'untested')),
            last_test_error TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          );
        `);
        copyTableCommonColumns(db, 'ai_connections', 'ai_connections_v2');
        db.exec(`
          DROP TABLE ai_connections;
          ALTER TABLE ai_connections_v2 RENAME TO ai_connections;
        `);
      }

      if (needsMatches) {
        db.exec(`
          CREATE TABLE matches_v2 (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            title TEXT NOT NULL,
            is_public INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting', 'running', 'paused', 'completed', 'aborted', 'error')),
            white_connection_id TEXT,
            white_provider TEXT NOT NULL CHECK(white_provider IN (${PROVIDER_CHECK_SQL})),
            white_model TEXT NOT NULL,
            white_label TEXT NOT NULL,
            white_fallback_connection_id TEXT,
            white_fallback_provider TEXT,
            white_fallback_model TEXT,
            white_fallback_label TEXT,
            black_connection_id TEXT,
            black_provider TEXT NOT NULL CHECK(black_provider IN (${PROVIDER_CHECK_SQL})),
            black_model TEXT NOT NULL,
            black_label TEXT NOT NULL,
            black_fallback_connection_id TEXT,
            black_fallback_provider TEXT,
            black_fallback_model TEXT,
            black_fallback_label TEXT,
            move_delay_ms INTEGER NOT NULL DEFAULT 1200,
            max_plies INTEGER NOT NULL DEFAULT 160,
            current_fen TEXT NOT NULL,
            pgn TEXT NOT NULL DEFAULT '',
            turn TEXT NOT NULL DEFAULT 'w' CHECK(turn IN ('w', 'b')),
            move_count INTEGER NOT NULL DEFAULT 0,
            result TEXT CHECK(result IS NULL OR result IN ('1-0', '0-1', '1/2-1/2')),
            result_reason TEXT,
            error_message TEXT,
            error_meta_json TEXT,
            started_at TEXT,
            completed_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (white_connection_id) REFERENCES ai_connections(id) ON DELETE SET NULL,
            FOREIGN KEY (black_connection_id) REFERENCES ai_connections(id) ON DELETE SET NULL
          );
        `);
        copyTableCommonColumns(db, 'matches', 'matches_v2');
        db.exec(`
          DROP TABLE matches;
          ALTER TABLE matches_v2 RENAME TO matches;
        `);
      }

      if (needsMoves) {
        db.exec(`
          CREATE TABLE moves_v2 (
            id TEXT PRIMARY KEY,
            match_id TEXT NOT NULL,
            ply INTEGER NOT NULL,
            color TEXT NOT NULL CHECK(color IN ('w', 'b')),
            san TEXT NOT NULL,
            uci TEXT NOT NULL,
            from_sq TEXT NOT NULL,
            to_sq TEXT NOT NULL,
            promotion TEXT,
            fen_after TEXT NOT NULL,
            provider TEXT NOT NULL CHECK(provider IN (${PROVIDER_CHECK_SQL})),
            model TEXT NOT NULL,
            latency_ms INTEGER NOT NULL DEFAULT 0,
            attempts INTEGER NOT NULL DEFAULT 1,
            rationale TEXT,
            created_at TEXT NOT NULL,
            UNIQUE(match_id, ply),
            FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
          );
        `);
        copyTableCommonColumns(db, 'moves', 'moves_v2');
        db.exec(`
          DROP TABLE moves;
          ALTER TABLE moves_v2 RENAME TO moves;
        `);
      }
    });
    tx();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function recoverOrphanedMatches(db: Database.Database): void {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE matches SET status = 'paused', updated_at = ? WHERE status = 'running'`,
  ).run(now);
}

export function toUserDTO(row: UserRow): UserDTO {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function resolveConnectionApiKey(row: AIConnectionRow): string {
  if (!row.encrypted_key && !row.iv && !row.auth_tag) {
    if (row.provider === 'custom') {
      return '';
    }
    throw new Error('Stored API key is missing.');
  }
  return decryptSecret(row.encrypted_key, row.iv, row.auth_tag);
}

export function toConnectionDTO(row: AIConnectionRow): AIConnectionDTO {
  const hasApiKey = Boolean(row.encrypted_key && row.iv && row.auth_tag);
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    keyHint: hasApiKey ? row.key_hint : 'No key',
    hasApiKey,
    baseUrl: row.base_url ?? null,
    defaultModel: row.default_model ?? null,
    lastTestedAt: row.last_tested_at,
    lastTestStatus: row.last_test_status,
    lastTestError: row.last_test_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseErrorMeta(raw: string | null | undefined): MatchErrorMeta | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as MatchErrorMeta;
  } catch {
    return null;
  }
}

export function toMatchDTO(row: MatchRow, requesterUserId?: string | null): MatchDTO {
  return {
    id: row.id,
    userId: row.user_id,
    ownerName: row.owner_name || 'Arena Host',
    title: row.title,
    isPublic: Boolean(row.is_public),
    status: row.status,
    whiteConnectionId: row.white_connection_id,
    whiteProvider: row.white_provider,
    whiteModel: row.white_model,
    whiteLabel: row.white_label,
    whiteFallbackConnectionId: row.white_fallback_connection_id ?? null,
    whiteFallbackProvider: row.white_fallback_provider ?? null,
    whiteFallbackModel: row.white_fallback_model ?? null,
    whiteFallbackLabel: row.white_fallback_label ?? null,
    blackConnectionId: row.black_connection_id,
    blackProvider: row.black_provider,
    blackModel: row.black_model,
    blackLabel: row.black_label,
    blackFallbackConnectionId: row.black_fallback_connection_id ?? null,
    blackFallbackProvider: row.black_fallback_provider ?? null,
    blackFallbackModel: row.black_fallback_model ?? null,
    blackFallbackLabel: row.black_fallback_label ?? null,
    moveDelayMs: row.move_delay_ms,
    maxPlies: row.max_plies,
    currentFen: row.current_fen,
    pgn: row.pgn,
    turn: row.turn,
    moveCount: row.move_count,
    result: row.result,
    resultReason: row.result_reason,
    errorMessage: row.error_message,
    errorMeta: parseErrorMeta(row.error_meta_json),
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isOwner: Boolean(requesterUserId && requesterUserId === row.user_id),
  };
}

export function toMoveDTO(row: MoveRow): MoveDTO {
  return {
    id: row.id,
    matchId: row.match_id,
    ply: row.ply,
    color: row.color,
    san: row.san,
    uci: row.uci,
    fromSq: row.from_sq,
    toSq: row.to_sq,
    promotion: row.promotion,
    fenAfter: row.fen_after,
    provider: row.provider,
    model: row.model,
    latencyMs: row.latency_ms,
    attempts: row.attempts,
    rationale: row.rationale,
    createdAt: row.created_at,
  };
}

// Repository helpers using strictly parameterized statements
export function findUserByEmail(db: Database.Database, email: string): UserRow | undefined {
  return db.prepare(`SELECT * FROM users WHERE email = ?`).get(email.toLowerCase().trim()) as
    | UserRow
    | undefined;
}

export function findUserById(db: Database.Database, id: string): UserRow | undefined {
  return db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as UserRow | undefined;
}

export function createUser(
  db: Database.Database,
  email: string,
  displayName: string,
  passwordHash: string,
): UserRow {
  const now = new Date().toISOString();
  const id = generateId();
  const cleanEmail = email.toLowerCase().trim();
  const cleanName = displayName.trim();
  db.prepare(
    `INSERT INTO users (id, email, display_name, password_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, cleanEmail, cleanName, passwordHash, now, now);
  return findUserById(db, id)!;
}

export function createSession(
  db: Database.Database,
  tokenHash: string,
  userId: string,
  ttlMs: number,
): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
  ).run(tokenHash, userId, new Date(now).toISOString(), new Date(now + ttlMs).toISOString());
}

export function getSessionUser(db: Database.Database, tokenHash: string): UserRow | undefined {
  const now = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT u.* FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(tokenHash, now) as UserRow | undefined;
  return row;
}

export function deleteSession(db: Database.Database, tokenHash: string): void {
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
}

export function deleteUserSessions(db: Database.Database, userId: string, exceptTokenHash?: string): void {
  if (exceptTokenHash) {
    db.prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`).run(userId, exceptTokenHash);
  } else {
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
  }
}

export function pruneExpiredSessions(db: Database.Database): void {
  db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(new Date().toISOString());
}

export function listUserConnections(db: Database.Database, userId: string): AIConnectionRow[] {
  return db
    .prepare(`SELECT * FROM ai_connections WHERE user_id = ? ORDER BY created_at DESC`)
    .all(userId) as AIConnectionRow[];
}

export function findConnectionByIdForUser(
  db: Database.Database,
  id: string,
  userId: string,
): AIConnectionRow | undefined {
  return db
    .prepare(`SELECT * FROM ai_connections WHERE id = ? AND user_id = ?`)
    .get(id, userId) as AIConnectionRow | undefined;
}

export function findMatchById(db: Database.Database, id: string): MatchRow | undefined {
  return db
    .prepare(
      `SELECT m.*, u.display_name AS owner_name
       FROM matches m
       JOIN users u ON u.id = m.user_id
       WHERE m.id = ?`,
    )
    .get(id) as MatchRow | undefined;
}

export function listMatchMoves(db: Database.Database, matchId: string): MoveRow[] {
  return db
    .prepare(`SELECT * FROM moves WHERE match_id = ? ORDER BY ply ASC`)
    .all(matchId) as MoveRow[];
}

export function listUserMatches(db: Database.Database, userId: string, limit = 100): MatchRow[] {
  return db
    .prepare(
      `SELECT m.*, u.display_name AS owner_name
       FROM matches m
       JOIN users u ON u.id = m.user_id
       WHERE m.user_id = ?
       ORDER BY m.updated_at DESC
       LIMIT ?`,
    )
    .all(userId, limit) as MatchRow[];
}

export function listPublicMatches(
  db: Database.Database,
  status?: string,
  limit = 50,
): MatchRow[] {
  if (status === 'live') {
    return db
      .prepare(
        `SELECT m.*, u.display_name AS owner_name
         FROM matches m
         JOIN users u ON u.id = m.user_id
         WHERE m.is_public = 1 AND m.status IN ('running', 'paused', 'waiting')
         ORDER BY CASE m.status WHEN 'running' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, m.updated_at DESC
         LIMIT ?`,
      )
      .all(limit) as MatchRow[];
  }
  if (status === 'completed') {
    return db
      .prepare(
        `SELECT m.*, u.display_name AS owner_name
         FROM matches m
         JOIN users u ON u.id = m.user_id
         WHERE m.is_public = 1 AND m.status IN ('completed', 'aborted')
         ORDER BY m.updated_at DESC
         LIMIT ?`,
      )
      .all(limit) as MatchRow[];
  }
  return db
    .prepare(
      `SELECT m.*, u.display_name AS owner_name
       FROM matches m
       JOIN users u ON u.id = m.user_id
       WHERE m.is_public = 1
       ORDER BY CASE m.status WHEN 'running' THEN 0 WHEN 'waiting' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, m.updated_at DESC
       LIMIT ?`,
    )
    .all(limit) as MatchRow[];
}
