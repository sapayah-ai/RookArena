// server.ts
import "dotenv/config";
import cookieParser from "cookie-parser";
import express from "express";
import fs2 from "node:fs";
import http from "node:http";
import path2 from "node:path";
import { URL as URL2 } from "node:url";
import { WebSocketServer } from "ws";
import { z } from "zod";

// shared/types.ts
var AI_PROVIDERS = [
  "gemini",
  "groq",
  "openrouter",
  "cerebras",
  "openai",
  "anthropic",
  "xai",
  "deepseek",
  "custom"
];
var PROVIDER_CATALOG = {
  gemini: {
    id: "gemini",
    name: "Google Gemini",
    shortName: "Gemini",
    apiStyle: "gemini",
    description: "Fast and reasoning Gemini models via Google AI.",
    keyPlaceholder: "AIza...",
    docsUrl: "https://aistudio.google.com/apikey",
    supportsPublicDiscovery: false,
    providerBillingClass: "limited_free",
    billingSummary: "Rate-limited free tier available on eligible models; individual model pricing is not returned by the models API."
  },
  groq: {
    id: "groq",
    name: "Groq",
    shortName: "Groq",
    apiStyle: "openai_compatible",
    description: "Ultra-low-latency inference ideal for fast chess games.",
    keyPlaceholder: "gsk_...",
    docsUrl: "https://console.groq.com/keys",
    supportsPublicDiscovery: false,
    providerBillingClass: "limited_free",
    billingSummary: "Offers a rate-limited free tier depending on model and account; per-model pricing is not returned by the models API."
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    shortName: "OpenRouter",
    apiStyle: "openai_compatible",
    description: "Unified gateway to hundreds of free and paid models.",
    keyPlaceholder: "sk-or-...",
    docsUrl: "https://openrouter.ai/keys",
    supportsPublicDiscovery: true,
    providerBillingClass: "mixed",
    billingSummary: "Per-model pricing is reported directly by OpenRouter. Free models ($0 prompt & completion) are rate-limited."
  },
  cerebras: {
    id: "cerebras",
    name: "Cerebras",
    shortName: "Cerebras",
    apiStyle: "openai_compatible",
    description: "High-speed wafer-scale inference for instant moves.",
    keyPlaceholder: "csk-...",
    docsUrl: "https://cloud.cerebras.ai",
    supportsPublicDiscovery: false,
    providerBillingClass: "limited_free",
    billingSummary: "Offers rate-limited free tier access on eligible accounts; per-model pricing is not returned by the models API."
  },
  openai: {
    id: "openai",
    name: "OpenAI",
    shortName: "OpenAI",
    apiStyle: "openai_compatible",
    description: "GPT chat and o-series reasoning models.",
    keyPlaceholder: "sk-...",
    docsUrl: "https://platform.openai.com/api-keys",
    supportsPublicDiscovery: false,
    providerBillingClass: "paid",
    billingSummary: "Usage-billed paid API. Per-model pricing is not returned by the models API."
  },
  anthropic: {
    id: "anthropic",
    name: "Anthropic Claude",
    shortName: "Claude",
    apiStyle: "anthropic",
    description: "Claude models via the official Anthropic Messages API.",
    keyPlaceholder: "sk-ant-...",
    docsUrl: "https://console.anthropic.com/settings/keys",
    supportsPublicDiscovery: false,
    providerBillingClass: "paid",
    billingSummary: "Usage-billed paid API. Per-model pricing is not returned by the models API."
  },
  xai: {
    id: "xai",
    name: "xAI Grok",
    shortName: "Grok",
    apiStyle: "openai_compatible",
    description: "Grok chat and reasoning models from xAI.",
    keyPlaceholder: "xai-...",
    docsUrl: "https://console.x.ai",
    supportsPublicDiscovery: false,
    providerBillingClass: "paid",
    billingSummary: "Usage-billed paid API. Per-model pricing is not returned by the models API."
  },
  deepseek: {
    id: "deepseek",
    name: "DeepSeek",
    shortName: "DeepSeek",
    apiStyle: "openai_compatible",
    description: "DeepSeek Chat and Reasoner models.",
    keyPlaceholder: "sk-...",
    docsUrl: "https://platform.deepseek.com/api_keys",
    supportsPublicDiscovery: false,
    providerBillingClass: "paid",
    billingSummary: "Usage-billed paid API. Per-model pricing is not returned by the models API."
  },
  custom: {
    id: "custom",
    name: "Custom Provider",
    shortName: "Custom",
    apiStyle: "openai_compatible",
    description: "Any OpenAI-compatible API server (Ollama on Kaggle/Colab, vLLM, LM Studio).",
    keyPlaceholder: "Optional API key (leave blank if not required)",
    docsUrl: "https://github.com/ollama/ollama/blob/main/docs/openai.md",
    supportsPublicDiscovery: false,
    requiresApiKey: false,
    requiresBaseUrl: true,
    providerBillingClass: "mixed",
    billingSummary: "Connect your own external OpenAI-compatible /v1 endpoint (such as Kaggle or Google Colab Ollama tunnels). API key is optional."
  }
};
var INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// server/crypto.ts
import crypto from "node:crypto";
var SCRYPT_KEYLEN = 64;
var SCRYPT_COST = 16384;
var SCRYPT_BLOCK_SIZE = 8;
var SCRYPT_PARALLEL = 1;
var cachedMasterKey = null;
var usingEphemeralKey = false;
function getMasterKey() {
  if (cachedMasterKey) {
    return { key: cachedMasterKey, ephemeral: usingEphemeralKey };
  }
  const envSecret = process.env.ENCRYPTION_KEY?.trim();
  if (envSecret && envSecret.length >= 16) {
    cachedMasterKey = crypto.createHash("sha256").update(envSecret).digest();
    usingEphemeralKey = false;
  } else {
    cachedMasterKey = crypto.randomBytes(32);
    usingEphemeralKey = true;
    console.warn(
      "[RookArena] ENCRYPTION_KEY is not set (or shorter than 16 chars). Using an ephemeral in-memory encryption key for this process. Set ENCRYPTION_KEY in Settings > Secrets or your Cloud Run environment so saved provider keys stay decryptable across restarts."
    );
  }
  return { key: cachedMasterKey, ephemeral: usingEphemeralKey };
}
function isEncryptionKeyConfigured() {
  return !getMasterKey().ephemeral;
}
function encryptSecret(plaintext) {
  const { key } = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    encryptedKey: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64")
  };
}
function decryptSecret(encryptedKey, iv, authTag) {
  const { key } = getMasterKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(authTag, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedKey, "base64")),
    decipher.final()
  ]);
  return decrypted.toString("utf8");
}
function maskApiKey(apiKey) {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 6) {
    return "\u2022\u2022\u2022\u2022";
  }
  const suffix = trimmed.slice(-4);
  return `\u2022\u2022\u2022\u2022${suffix}`;
}
function scrubSecrets(message, knownSecrets = []) {
  let clean = message || "";
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 6) {
      clean = clean.split(secret).join("[REDACTED_KEY]");
    }
  }
  clean = clean.replace(/AIza[0-9A-Za-z\-_]{20,}/g, "[REDACTED_GEMINI_KEY]").replace(/sk-ant-[A-Za-z0-9\-_]{16,}/g, "[REDACTED_ANTHROPIC_KEY]").replace(/sk-or-[A-Za-z0-9\-_]{16,}/g, "[REDACTED_OPENROUTER_KEY]").replace(/gsk_[A-Za-z0-9\-_]{16,}/g, "[REDACTED_GROQ_KEY]").replace(/xai-[A-Za-z0-9\-_]{16,}/g, "[REDACTED_XAI_KEY]").replace(/csk-[A-Za-z0-9\-_]{16,}/g, "[REDACTED_CEREBRAS_KEY]").replace(/sk-[A-Za-z0-9\-_]{16,}/g, "[REDACTED_API_KEY]").replace(/Bearer\s+[A-Za-z0-9\-_.]+/gi, "Bearer [REDACTED]");
  return clean.slice(0, 500);
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_COST,
    r: SCRYPT_BLOCK_SIZE,
    p: SCRYPT_PARALLEL
  });
  return `scrypt:${SCRYPT_COST}:${SCRYPT_BLOCK_SIZE}:${SCRYPT_PARALLEL}:${salt}:${derived.toString("hex")}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return false;
  }
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !expectedHex) {
    return false;
  }
  const derived = crypto.scryptSync(password, salt, expectedHex.length / 2, { N: n, r, p });
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expected);
}
function generateOpaqueToken() {
  return crypto.randomBytes(32).toString("base64url");
}
function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
function generateId() {
  return crypto.randomUUID();
}

// server/db.ts
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
var dbInstance = null;
function getDb(customPath) {
  if (dbInstance && !customPath) {
    return dbInstance;
  }
  const dbPath = customPath || process.env.DATABASE_PATH?.trim() || path.resolve(process.cwd(), "data", "rookarena.db");
  if (dbPath !== ":memory:") {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  const db2 = new Database(dbPath);
  db2.pragma("journal_mode = WAL");
  db2.pragma("foreign_keys = ON");
  db2.pragma("busy_timeout = 5000");
  initializeSchema(db2);
  if (!customPath) {
    dbInstance = db2;
    recoverOrphanedMatches(db2);
  }
  return db2;
}
var PROVIDER_CHECK_SQL = `'gemini', 'groq', 'openrouter', 'cerebras', 'openai', 'anthropic', 'xai', 'deepseek', 'custom'`;
function initializeSchema(db2) {
  db2.exec(`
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
  migrateLegacyProviderChecks(db2);
  ensureConnectionCustomColumns(db2);
  ensureMatchFallbackColumns(db2);
  db2.exec(`
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_connections_user ON ai_connections(user_id);
    CREATE INDEX IF NOT EXISTS idx_matches_user ON matches(user_id);
    CREATE INDEX IF NOT EXISTS idx_matches_public_updated ON matches(is_public, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_moves_match_ply ON moves(match_id, ply ASC);
  `);
}
function ensureMatchFallbackColumns(db2) {
  const existingCols = new Set(
    db2.prepare(`PRAGMA table_info(matches)`).all().map((c) => c.name)
  );
  const additions = [
    ["white_fallback_connection_id", "TEXT"],
    ["white_fallback_provider", "TEXT"],
    ["white_fallback_model", "TEXT"],
    ["white_fallback_label", "TEXT"],
    ["black_fallback_connection_id", "TEXT"],
    ["black_fallback_provider", "TEXT"],
    ["black_fallback_model", "TEXT"],
    ["black_fallback_label", "TEXT"],
    ["error_meta_json", "TEXT"]
  ];
  for (const [col, type] of additions) {
    if (!existingCols.has(col)) {
      db2.exec(`ALTER TABLE matches ADD COLUMN ${col} ${type}`);
    }
  }
}
function ensureConnectionCustomColumns(db2) {
  const existingCols = new Set(
    db2.prepare(`PRAGMA table_info(ai_connections)`).all().map((c) => c.name)
  );
  const additions = [
    ["base_url", "TEXT"],
    ["default_model", "TEXT"]
  ];
  for (const [col, type] of additions) {
    if (!existingCols.has(col)) {
      db2.exec(`ALTER TABLE ai_connections ADD COLUMN ${col} ${type}`);
    }
  }
}
function tableNeedsProviderMigration(db2, tableName) {
  const row = db2.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(tableName);
  return Boolean(row?.sql && !row.sql.includes("'custom'"));
}
function copyTableCommonColumns(db2, sourceTable, targetTable) {
  const srcCols = new Set(
    db2.prepare(`PRAGMA table_info(${sourceTable})`).all().map((c) => c.name)
  );
  const dstCols = db2.prepare(`PRAGMA table_info(${targetTable})`).all().map(
    (c) => c.name
  );
  const common = dstCols.filter((c) => srcCols.has(c));
  const colList = common.join(", ");
  db2.exec(`INSERT INTO ${targetTable} (${colList}) SELECT ${colList} FROM ${sourceTable}`);
}
function migrateLegacyProviderChecks(db2) {
  const needsConn = tableNeedsProviderMigration(db2, "ai_connections");
  const needsMatches = tableNeedsProviderMigration(db2, "matches");
  const needsMoves = tableNeedsProviderMigration(db2, "moves");
  if (!needsConn && !needsMatches && !needsMoves) {
    return;
  }
  db2.pragma("foreign_keys = OFF");
  try {
    const tx = db2.transaction(() => {
      if (needsConn) {
        db2.exec(`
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
        copyTableCommonColumns(db2, "ai_connections", "ai_connections_v2");
        db2.exec(`
          DROP TABLE ai_connections;
          ALTER TABLE ai_connections_v2 RENAME TO ai_connections;
        `);
      }
      if (needsMatches) {
        db2.exec(`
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
        copyTableCommonColumns(db2, "matches", "matches_v2");
        db2.exec(`
          DROP TABLE matches;
          ALTER TABLE matches_v2 RENAME TO matches;
        `);
      }
      if (needsMoves) {
        db2.exec(`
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
        copyTableCommonColumns(db2, "moves", "moves_v2");
        db2.exec(`
          DROP TABLE moves;
          ALTER TABLE moves_v2 RENAME TO moves;
        `);
      }
    });
    tx();
  } finally {
    db2.pragma("foreign_keys = ON");
  }
}
function recoverOrphanedMatches(db2) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db2.prepare(
    `UPDATE matches SET status = 'paused', updated_at = ? WHERE status = 'running'`
  ).run(now);
}
function toUserDTO(row) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
function resolveConnectionApiKey(row) {
  if (!row.encrypted_key && !row.iv && !row.auth_tag) {
    if (row.provider === "custom") {
      return "";
    }
    throw new Error("Stored API key is missing.");
  }
  return decryptSecret(row.encrypted_key, row.iv, row.auth_tag);
}
function toConnectionDTO(row) {
  const hasApiKey = Boolean(row.encrypted_key && row.iv && row.auth_tag);
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    keyHint: hasApiKey ? row.key_hint : "No key",
    hasApiKey,
    baseUrl: row.base_url ?? null,
    defaultModel: row.default_model ?? null,
    lastTestedAt: row.last_tested_at,
    lastTestStatus: row.last_test_status,
    lastTestError: row.last_test_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
function parseErrorMeta(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
function toMatchDTO(row, requesterUserId) {
  return {
    id: row.id,
    userId: row.user_id,
    ownerName: row.owner_name || "Arena Host",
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
    isOwner: Boolean(requesterUserId && requesterUserId === row.user_id)
  };
}
function toMoveDTO(row) {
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
    createdAt: row.created_at
  };
}
function findUserByEmail(db2, email) {
  return db2.prepare(`SELECT * FROM users WHERE email = ?`).get(email.toLowerCase().trim());
}
function findUserById(db2, id) {
  return db2.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
}
function createUser(db2, email, displayName, passwordHash) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const id = generateId();
  const cleanEmail = email.toLowerCase().trim();
  const cleanName = displayName.trim();
  db2.prepare(
    `INSERT INTO users (id, email, display_name, password_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, cleanEmail, cleanName, passwordHash, now, now);
  return findUserById(db2, id);
}
function createSession(db2, tokenHash, userId, ttlMs) {
  const now = Date.now();
  db2.prepare(
    `INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`
  ).run(tokenHash, userId, new Date(now).toISOString(), new Date(now + ttlMs).toISOString());
}
function getSessionUser(db2, tokenHash) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const row = db2.prepare(
    `SELECT u.* FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`
  ).get(tokenHash, now);
  return row;
}
function deleteSession(db2, tokenHash) {
  db2.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
}
function deleteUserSessions(db2, userId, exceptTokenHash) {
  if (exceptTokenHash) {
    db2.prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`).run(userId, exceptTokenHash);
  } else {
    db2.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
  }
}
function pruneExpiredSessions(db2) {
  db2.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run((/* @__PURE__ */ new Date()).toISOString());
}
function listUserConnections(db2, userId) {
  return db2.prepare(`SELECT * FROM ai_connections WHERE user_id = ? ORDER BY created_at DESC`).all(userId);
}
function findConnectionByIdForUser(db2, id, userId) {
  return db2.prepare(`SELECT * FROM ai_connections WHERE id = ? AND user_id = ?`).get(id, userId);
}
function findMatchById(db2, id) {
  return db2.prepare(
    `SELECT m.*, u.display_name AS owner_name
       FROM matches m
       JOIN users u ON u.id = m.user_id
       WHERE m.id = ?`
  ).get(id);
}
function listMatchMoves(db2, matchId) {
  return db2.prepare(`SELECT * FROM moves WHERE match_id = ? ORDER BY ply ASC`).all(matchId);
}
function listUserMatches(db2, userId, limit = 100) {
  return db2.prepare(
    `SELECT m.*, u.display_name AS owner_name
       FROM matches m
       JOIN users u ON u.id = m.user_id
       WHERE m.user_id = ?
       ORDER BY m.updated_at DESC
       LIMIT ?`
  ).all(userId, limit);
}
function listPublicMatches(db2, status, limit = 50) {
  if (status === "live") {
    return db2.prepare(
      `SELECT m.*, u.display_name AS owner_name
         FROM matches m
         JOIN users u ON u.id = m.user_id
         WHERE m.is_public = 1 AND m.status IN ('running', 'paused', 'waiting')
         ORDER BY CASE m.status WHEN 'running' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, m.updated_at DESC
         LIMIT ?`
    ).all(limit);
  }
  if (status === "completed") {
    return db2.prepare(
      `SELECT m.*, u.display_name AS owner_name
         FROM matches m
         JOIN users u ON u.id = m.user_id
         WHERE m.is_public = 1 AND m.status IN ('completed', 'aborted')
         ORDER BY m.updated_at DESC
         LIMIT ?`
    ).all(limit);
  }
  return db2.prepare(
    `SELECT m.*, u.display_name AS owner_name
       FROM matches m
       JOIN users u ON u.id = m.user_id
       WHERE m.is_public = 1
       ORDER BY CASE m.status WHEN 'running' THEN 0 WHEN 'waiting' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, m.updated_at DESC
       LIMIT ?`
  ).all(limit);
}

// server/auth.ts
var SESSION_COOKIE_NAME = "rookarena_session";
var SESSION_TTL_MS = 1e3 * 60 * 60 * 24 * 14;
function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = req.get("x-forwarded-proto");
  if (proto && proto.split(",")[0].trim() === "https") return true;
  return false;
}
function setSessionCookie(req, res, rawToken) {
  const secure = isSecureRequest(req);
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure,
    sameSite: secure ? "none" : "lax",
    partitioned: secure,
    maxAge: SESSION_TTL_MS,
    path: "/"
  });
}
function clearSessionCookie(req, res) {
  const secure = isSecureRequest(req);
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite: secure ? "none" : "lax",
    partitioned: secure,
    path: "/"
  });
}
function issueSession(req, res, userId) {
  const db2 = getDb();
  const rawToken = generateOpaqueToken();
  const tokenHash = hashToken(rawToken);
  createSession(db2, tokenHash, userId, SESSION_TTL_MS);
  setSessionCookie(req, res, rawToken);
  return rawToken;
}
function extractSessionToken(req) {
  const authHeader = req.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, viaCookie: false };
  }
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (cookieToken && typeof cookieToken === "string") {
    return { token: cookieToken, viaCookie: true };
  }
  return { token: null, viaCookie: false };
}
function resolveSessionFromHeaders(authHeader, cookieHeader) {
  let token = null;
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    token = authHeader.slice(7).trim() || null;
  }
  if (!token && cookieHeader) {
    const pairs = cookieHeader.split(";");
    for (const pair of pairs) {
      const idx = pair.indexOf("=");
      if (idx === -1) continue;
      const k = pair.slice(0, idx).trim();
      if (k === SESSION_COOKIE_NAME) {
        token = decodeURIComponent(pair.slice(idx + 1).trim());
        break;
      }
    }
  }
  if (!token) return null;
  const userRow = getSessionUser(getDb(), hashToken(token));
  return userRow ? toUserDTO(userRow) : null;
}
function isSameOrigin(req) {
  const origin = req.get("origin");
  if (!origin) {
    return Boolean(req.get("x-requested-with")) || !req.get("sec-fetch-site") || req.get("sec-fetch-site") === "same-origin";
  }
  const host = (req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim();
  if (!host) return false;
  try {
    const originHost = new URL(origin).host;
    return originHost === host;
  } catch {
    return false;
  }
}
function attachOptionalAuth(req, _res, next) {
  const { token } = extractSessionToken(req);
  if (token) {
    const tokenHash = hashToken(token);
    const userRow = getSessionUser(getDb(), tokenHash);
    if (userRow) {
      req.user = toUserDTO(userRow);
      req.sessionTokenHash = tokenHash;
    }
  }
  next();
}
function requireAuth(req, res, next) {
  const { token, viaCookie } = extractSessionToken(req);
  if (!token) {
    res.status(401).json({ error: "Authentication required. Please sign in." });
    return;
  }
  if (viaCookie && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    if (!isSameOrigin(req) && !req.get("x-requested-with")) {
      res.status(403).json({ error: "Cross-origin request blocked." });
      return;
    }
  }
  const tokenHash = hashToken(token);
  const userRow = getSessionUser(getDb(), tokenHash);
  if (!userRow) {
    res.status(401).json({ error: "Session expired or invalid. Please sign in again." });
    return;
  }
  req.user = toUserDTO(userRow);
  req.sessionTokenHash = tokenHash;
  next();
}
function revokeCurrentSession(req, res) {
  if (req.sessionTokenHash) {
    deleteSession(getDb(), req.sessionTokenHash);
  } else {
    const { token } = extractSessionToken(req);
    if (token) {
      deleteSession(getDb(), hashToken(token));
    }
  }
  clearSessionCookie(req, res);
}
var authAttempts = /* @__PURE__ */ new Map();
function rateLimitAuth(req, res, next) {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const windowMs = 6e4;
  const maxRequests = 25;
  const list = (authAttempts.get(ip) || []).filter((t) => now - t < windowMs);
  if (list.length >= maxRequests) {
    res.status(429).json({ error: "Too many authentication attempts. Please wait a minute." });
    return;
  }
  list.push(now);
  authAttempts.set(ip, list);
  next();
}

// server/matchEngine.ts
import { Chess } from "chess.js";

// server/providers.ts
import { GoogleGenAI } from "@google/genai";

// server/urlGuard.ts
import dns from "node:dns/promises";
import net from "node:net";
var UnsafeUrlError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "UnsafeUrlError";
  }
};
var BLOCKED_HOSTNAMES = /* @__PURE__ */ new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog"
]);
function ipv4ToInt(ip) {
  const parts = ip.split(".").map(Number);
  return (parts[0] << 24 >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3] >>> 0;
}
function isPrivateOrReservedIpv4(ip) {
  const n = ipv4ToInt(ip);
  const ranges = [
    ["0.0.0.0", 8],
    // Current network
    ["10.0.0.0", 8],
    // RFC1918 private
    ["100.64.0.0", 10],
    // CGNAT
    ["127.0.0.0", 8],
    // Loopback
    ["169.254.0.0", 16],
    // Link-local & cloud metadata
    ["172.16.0.0", 12],
    // RFC1918 private
    ["192.0.0.0", 24],
    // IETF protocol assignments
    ["192.0.2.0", 24],
    // TEST-NET-1
    ["192.168.0.0", 16],
    // RFC1918 private
    ["198.18.0.0", 15],
    // Benchmarking
    ["198.51.100.0", 24],
    // TEST-NET-2
    ["203.0.113.0", 24],
    // TEST-NET-3
    ["224.0.0.0", 4],
    // Multicast
    ["240.0.0.0", 4]
    // Reserved / broadcast
  ];
  for (const [base, bits] of ranges) {
    const mask = bits === 0 ? 0 : ~((1 << 32 - bits) - 1) >>> 0;
    if ((n & mask) === (ipv4ToInt(base) & mask)) {
      return true;
    }
  }
  return false;
}
function isPrivateOrReservedIp(rawIp) {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (version === 6) {
    if (ip === "::" || ip === "::1") return true;
    const v4MappedDotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (v4MappedDotted && net.isIP(v4MappedDotted[1]) === 4) {
      return isPrivateOrReservedIpv4(v4MappedDotted[1]);
    }
    const v4MappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (v4MappedHex) {
      const hi = parseInt(v4MappedHex[1], 16);
      const lo = parseInt(v4MappedHex[2], 16);
      const dotted = `${hi >> 8 & 255}.${hi & 255}.${lo >> 8 & 255}.${lo & 255}`;
      return isPrivateOrReservedIpv4(dotted);
    }
    const firstHextet = parseInt(ip.split(":")[0] || "0", 16);
    if ((firstHextet & 65024) === 64512) return true;
    if ((firstHextet & 65472) === 65152) return true;
    if ((firstHextet & 65280) === 65280) return true;
    return false;
  }
  return false;
}
function normalizeAndValidateCustomBaseUrl(rawInput) {
  const trimmed = (rawInput || "").trim();
  if (!trimmed) {
    throw new UnsafeUrlError("API Base URL is required for a Custom Provider.");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UnsafeUrlError("Enter a valid URL starting with https:// or http:// (for example, https://your-server/v1).");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new UnsafeUrlError("Only https:// and http:// endpoints are supported for Custom Provider.");
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError("Base URL must not contain embedded username or password credentials.");
  }
  if (parsed.search || parsed.hash) {
    throw new UnsafeUrlError("Base URL must not include query strings or URL fragments.");
  }
  const hostLower = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostLower || BLOCKED_HOSTNAMES.has(hostLower) || hostLower.endsWith(".localhost") || hostLower.endsWith(".local") || hostLower.endsWith(".internal")) {
    throw new UnsafeUrlError(
      "Private, loopback, and internal hostnames are not allowed. Use a public tunnel URL (such as ngrok or Cloudflare Tunnel) for Kaggle/Colab."
    );
  }
  if (net.isIP(hostLower) !== 0 && isPrivateOrReservedIp(hostLower)) {
    throw new UnsafeUrlError(
      "Private, loopback, and reserved IP addresses are not allowed for Custom Provider URLs."
    );
  }
  let cleanPath = parsed.pathname.replace(/\/+$/, "");
  cleanPath = cleanPath.replace(/\/(chat\/completions|completions|models)$/i, "").replace(/\/+$/, "");
  if (!cleanPath || cleanPath === "") {
    cleanPath = "/v1";
  }
  return `${parsed.origin}${cleanPath}`;
}
async function assertSafeCustomBaseUrl(rawInput) {
  const normalized = normalizeAndValidateCustomBaseUrl(rawInput);
  const parsed = new URL(normalized);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new UnsafeUrlError("Private, loopback, and reserved IP addresses are blocked.");
    }
    return normalized;
  }
  let records;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new UnsafeUrlError(
      `Could not resolve hostname "${host}". Verify the URL is correct and the external server is online.`
    );
  }
  if (!records || records.length === 0) {
    throw new UnsafeUrlError(`Hostname "${host}" did not resolve to any IP address.`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new UnsafeUrlError(
        `Blocked connection: "${host}" resolves to a private or internal network address.`
      );
    }
  }
  return normalized;
}

// server/providers.ts
var ProviderApiError = class extends Error {
  constructor(opts) {
    super(opts.message);
    this.name = "ProviderApiError";
    this.kind = opts.kind;
    this.provider = opts.provider;
    this.model = opts.model;
    this.status = opts.status ?? null;
    this.quotaLimit = opts.quotaLimit ?? null;
    this.retryAfterMs = typeof opts.retryAfterMs === "number" && Number.isFinite(opts.retryAfterMs) && opts.retryAfterMs > 0 ? Math.round(opts.retryAfterMs) : null;
    this.retryAt = this.retryAfterMs ? new Date(Date.now() + this.retryAfterMs).toISOString() : null;
    this.isDailyQuota = Boolean(opts.isDailyQuota);
  }
};
function parseRetryAfterMs(headers, rawMessage = "") {
  if (headers) {
    const retryAfter = headers.get("retry-after");
    if (retryAfter) {
      const trimmed = retryAfter.trim();
      if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const ms = Number(trimmed) * 1e3;
        if (ms > 0) return ms;
      } else {
        const dateMs = Date.parse(trimmed);
        if (!Number.isNaN(dateMs) && dateMs > Date.now()) {
          return dateMs - Date.now();
        }
      }
    }
    const resetUnix = headers.get("x-ratelimit-reset");
    if (resetUnix && /^\d+(\.\d+)?$/.test(resetUnix.trim())) {
      const val = Number(resetUnix.trim());
      if (val > 1e12) {
        return Math.max(0, val - Date.now()) || null;
      }
      if (val > 1e9) {
        return Math.max(0, val * 1e3 - Date.now()) || null;
      }
      return val > 0 ? val * 1e3 : null;
    }
    const anthropicReset = headers.get("anthropic-ratelimit-requests-reset") || headers.get("anthropic-ratelimit-tokens-reset");
    if (anthropicReset) {
      const dateMs = Date.parse(anthropicReset);
      if (!Number.isNaN(dateMs) && dateMs > Date.now()) {
        return dateMs - Date.now();
      }
    }
    const groqReset = headers.get("x-ratelimit-reset-requests") || headers.get("x-ratelimit-reset-tokens");
    if (groqReset) {
      const parsed = parseDurationStringToMs(groqReset);
      if (parsed) return parsed;
    }
  }
  const retryInMatch = rawMessage.match(
    /(?:retry\s+(?:in|after)|try\s+again\s+in|wait)\s+((?:\d+(?:\.\d+)?\s*(?:h|hr|hours?|m|min|minutes?|ms|s|sec|seconds?)\s*)+)/i
  );
  if (retryInMatch) {
    const parsed = parseDurationStringToMs(retryInMatch[1]);
    if (parsed) return parsed;
  }
  const jsonDelayMatch = rawMessage.match(/"retryDelay"\s*:\s*"([0-9.]+s)"/i);
  if (jsonDelayMatch) {
    const parsed = parseDurationStringToMs(jsonDelayMatch[1]);
    if (parsed) return parsed;
  }
  return null;
}
function parseDurationStringToMs(str) {
  const s = str.trim().toLowerCase();
  if (!s) return null;
  let totalMs = 0;
  let matched = false;
  const h = s.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hour)/);
  const m = s.match(/(\d+(?:\.\d+)?)\s*(?:m|min|minute)(?!s)/);
  const sec = s.match(/(\d+(?:\.\d+)?)\s*(?:s|sec|second)/);
  const ms = s.match(/(\d+(?:\.\d+)?)\s*ms/);
  if (h) {
    totalMs += Number(h[1]) * 36e5;
    matched = true;
  }
  if (m) {
    totalMs += Number(m[1]) * 6e4;
    matched = true;
  }
  if (sec) {
    totalMs += Number(sec[1]) * 1e3;
    matched = true;
  }
  if (ms) {
    totalMs += Number(ms[1]);
    matched = true;
  }
  return matched && totalMs > 0 ? Math.round(totalMs) : null;
}
function formatRetryWait(ms) {
  if (!ms || ms <= 0) return "later";
  const secs = Math.ceil(ms / 1e3);
  if (secs < 60) return `in ${secs}s`;
  const mins = Math.ceil(secs / 60);
  if (mins < 60) return `in ${mins}m`;
  const hours = (secs / 3600).toFixed(1).replace(/\.0$/, "");
  return `in ${hours}h`;
}
function classifyProviderError(opts) {
  const meta = PROVIDER_CATALOG[opts.provider];
  const scrubbed = scrubSecrets(opts.rawMessage || "", opts.apiKey ? [opts.apiKey] : []);
  const lower = scrubbed.toLowerCase();
  const status = opts.status ?? null;
  const retryAfterMs = parseRetryAfterMs(opts.headers, scrubbed);
  const isInsufficientBalance = status === 402 || /insufficient_quota|exceeded your current quota|insufficient balance|insufficient credits|credit balance is too low|billing_hard_limit|check your plan and billing/.test(
    lower
  );
  const isDailyQuota = isInsufficientBalance || /per[_\s-]?day|perday|daily\s+quota|daily\s+limit|rpd\b|tpd\b|free-models-per-day|limit:\s*0\b|requests?\s+per\s+day|tokens?\s+per\s+day|free daily/.test(
    lower
  );
  const isRateLimit = status === 429 || isDailyQuota || /resource_exhausted|rate[_\s-]?limit|too many requests|quota exceeded|tokens per min|requests per min|token_quota_exceeded/.test(
    lower
  );
  if (isRateLimit) {
    let quotaLimit = "Rate limit reached";
    if (isInsufficientBalance) {
      quotaLimit = "Account credits or billing quota exhausted";
    } else if (/limit:\s*0\b/.test(lower)) {
      quotaLimit = "Zero free-tier quota available for this model on your key";
    } else if (/free-models-per-day|free daily/.test(lower)) {
      quotaLimit = "Free-tier daily request quota exhausted";
    } else if (isDailyQuota && /tokens?\s+per\s+day|tpd\b/.test(lower)) {
      quotaLimit = "Daily token quota (TPD) exhausted";
    } else if (isDailyQuota) {
      quotaLimit = "Daily request quota (RPD) exhausted";
    } else if (/tokens?\s+per\s+min|tpm\b/.test(lower)) {
      quotaLimit = "Tokens per minute (TPM) limit reached";
    } else if (/requests?\s+per\s+min|rpm\b/.test(lower)) {
      quotaLimit = "Requests per minute (RPM) limit reached";
    }
    const retryText = retryAfterMs ? ` Try again ${formatRetryWait(retryAfterMs)}.` : isDailyQuota ? " Wait for quota reset or switch to another model/provider." : " Wait briefly or switch to another model/provider.";
    return new ProviderApiError({
      kind: isDailyQuota ? "quota_exhausted" : "rate_limit",
      provider: opts.provider,
      model: opts.model,
      status: status ?? 429,
      quotaLimit,
      retryAfterMs,
      isDailyQuota,
      message: `${meta.name} (${opts.model}): ${quotaLimit}.${retryText}`
    });
  }
  if (status === 401 || status === 403 || /api_key_invalid|invalid api key|unauthorized|permission_denied/.test(lower)) {
    return new ProviderApiError({
      kind: "auth",
      provider: opts.provider,
      model: opts.model,
      status,
      message: `${meta.name} (${opts.model}) rejected the API key (${status ?? "auth error"}). Update the key in Providers.`
    });
  }
  if (status === 404 || /model.*not found|not_found/.test(lower)) {
    return new ProviderApiError({
      kind: "not_found",
      provider: opts.provider,
      model: opts.model,
      status: status ?? 404,
      message: `${meta.name} model "${opts.model}" was not found or is unavailable for your key. Switch to another model.`
    });
  }
  if (status === 400) {
    return new ProviderApiError({
      kind: "bad_request",
      provider: opts.provider,
      model: opts.model,
      status: 400,
      message: `${meta.name} (${opts.model}) rejected the request: ${scrubbed}`
    });
  }
  return new ProviderApiError({
    kind: "unknown",
    provider: opts.provider,
    model: opts.model,
    status,
    message: `${meta.name} (${opts.model}) error${status ? ` (${status})` : ""}: ${scrubbed}`
  });
}
var PROVIDER_REGISTRY = {
  gemini: {
    id: "gemini",
    modelsUrl: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200",
    authMode: "gemini_header",
    defaultPricingTier: "unknown"
    // Google AI offers limited free tier on eligible models; API does not return per-model billing
  },
  groq: {
    id: "groq",
    modelsUrl: "https://api.groq.com/openai/v1/models",
    chatUrl: "https://api.groq.com/openai/v1/chat/completions",
    authMode: "bearer",
    defaultPricingTier: "unknown"
    // Account/model dependent limited free tier
  },
  openrouter: {
    id: "openrouter",
    modelsUrl: "https://openrouter.ai/api/v1/models",
    chatUrl: "https://openrouter.ai/api/v1/chat/completions",
    verifyUrl: "https://openrouter.ai/api/v1/key",
    // /models is public so verify key via /key
    authMode: "bearer",
    extraHeaders: {
      "X-Title": "RookArena AI Chess",
      "HTTP-Referer": process.env.APP_URL || "https://rookarena.app"
    },
    defaultPricingTier: "unknown"
    // Overridden per model by live pricing from OpenRouter API
  },
  cerebras: {
    id: "cerebras",
    modelsUrl: "https://api.cerebras.ai/v1/models",
    chatUrl: "https://api.cerebras.ai/v1/chat/completions",
    authMode: "bearer",
    defaultPricingTier: "unknown"
    // Account/model dependent limited free tier
  },
  openai: {
    id: "openai",
    modelsUrl: "https://api.openai.com/v1/models",
    chatUrl: "https://api.openai.com/v1/chat/completions",
    authMode: "bearer",
    defaultPricingTier: "paid"
  },
  anthropic: {
    id: "anthropic",
    modelsUrl: "https://api.anthropic.com/v1/models?limit=100",
    chatUrl: "https://api.anthropic.com/v1/messages",
    authMode: "anthropic_header",
    extraHeaders: {
      "anthropic-version": "2023-06-01"
    },
    defaultPricingTier: "paid"
  },
  xai: {
    id: "xai",
    modelsUrl: "https://api.x.ai/v1/models",
    chatUrl: "https://api.x.ai/v1/chat/completions",
    authMode: "bearer",
    defaultPricingTier: "paid"
  },
  deepseek: {
    id: "deepseek",
    modelsUrl: "https://api.deepseek.com/models",
    chatUrl: "https://api.deepseek.com/chat/completions",
    authMode: "bearer",
    defaultPricingTier: "paid"
  },
  custom: {
    id: "custom",
    modelsUrl: "",
    chatUrl: "",
    authMode: "bearer",
    extraHeaders: {
      // Skips ngrok browser warning page when connecting to Colab/Kaggle Ollama tunnels
      "ngrok-skip-browser-warning": "true"
    },
    defaultPricingTier: "unknown"
  }
};
function buildAuthHeaders(adapter, apiKey) {
  const headers = {
    Accept: "application/json",
    ...adapter.extraHeaders ?? {}
  };
  if (apiKey && apiKey.trim()) {
    const cleanKey = apiKey.trim();
    if (adapter.authMode === "bearer") {
      headers.Authorization = `Bearer ${cleanKey}`;
    } else if (adapter.authMode === "gemini_header") {
      headers["x-goog-api-key"] = cleanKey;
    } else if (adapter.authMode === "anthropic_header") {
      headers["x-api-key"] = cleanKey;
    }
  }
  return headers;
}
var SYSTEM_INSTRUCTION = `You are a chess player in RookArena, an automated AI-vs-AI match.
Pick strictly ONE move from LEGAL_MOVES.
Reply ONLY with compact JSON: {"move":"<exact SAN>","rationale":"<max 12 words>"}`;
function buildChessPrompt(req) {
  const side = req.color === "w" ? "White" : "Black";
  const parts = [
    `Side: ${side} | Ply: ${req.ply + 1} | Check: ${req.inCheck ? "YES" : "No"}`,
    `FEN: ${req.fen}`,
    `Moves: ${req.pgn ? req.pgn : "(start)"}`,
    `LEGAL_MOVES (${req.legalMoves.length}): ${req.legalMoves.join(", ")}`
  ];
  if (req.lastErrorFeedback) {
    parts.push(
      `REJECTED: ${req.lastErrorFeedback}. Pick ONE exact move from LEGAL_MOVES.`
    );
  }
  return parts.join("\n");
}
function extractMoveFromResponse(rawText) {
  const trimmed = (rawText || "").trim();
  if (!trimmed) {
    throw new Error("Provider returned an empty response.");
  }
  const withoutThink = trimmed.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fenceStripped = withoutThink.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const jsonCandidate = fenceStripped.startsWith("{") && fenceStripped.endsWith("}") ? fenceStripped : fenceStripped.match(/\{[\s\S]*\}/)?.[0];
  if (jsonCandidate) {
    try {
      const parsed = JSON.parse(jsonCandidate);
      const moveVal = typeof parsed.move === "string" ? parsed.move.trim() : "";
      const rationaleVal = typeof parsed.rationale === "string" && parsed.rationale.trim() ? parsed.rationale.trim().slice(0, 280) : null;
      if (moveVal) {
        return { move: moveVal, rationale: rationaleVal };
      }
    } catch {
    }
  }
  const tokenMatch = fenceStripped.match(
    /^([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O-O|O-O|[a-h][1-8][a-h][1-8][qrbn]?)$/i
  );
  if (tokenMatch) {
    return { move: tokenMatch[1], rationale: null };
  }
  throw new Error(`Could not extract a chess move from response: "${trimmed.slice(0, 120)}"`);
}
function isReasoningModel(provider, model) {
  const m = model.toLowerCase();
  if (provider === "openai") {
    return /^o[134](-|$)/.test(m) || /^gpt-5/.test(m);
  }
  if (provider === "deepseek") {
    return m.includes("reasoner") || m.includes("r1");
  }
  if (provider === "xai") {
    return m.includes("reasoning") || m.includes("mini");
  }
  if (provider === "openrouter") {
    return /(^|\/)(o[134]|deepseek-r1|.*reasoner|.*thinking)/i.test(m);
  }
  return false;
}
function isNonChatModelId(provider, id) {
  const m = id.toLowerCase();
  if (/embedding|embed-|whisper|tts|audio|transcribe|dall-e|imagen|veo|sora|moderation|realtime|lyria|aqa|guard|rerank|babbage|davinci/.test(
    m
  )) {
    return true;
  }
  if (provider === "openai" && /^(ft:|gpt-image|omni-moderation|text-)/.test(m)) {
    return true;
  }
  if (provider === "gemini" && /(image|nano-banana|genie|live-translate|learnlm)/.test(m)) {
    return true;
  }
  return false;
}
function formatPricePer1M(perTokenStr) {
  if (perTokenStr === void 0 || perTokenStr === null || perTokenStr === "") return null;
  const val = Number(perTokenStr);
  if (!Number.isFinite(val) || val < 0) return null;
  return Math.round(val * 1e6 * 1e3) / 1e3;
}
function extractApiErrorMessage(data, status) {
  if (data && typeof data === "object") {
    const obj = data;
    if (typeof obj.error === "string" && obj.error) return obj.error;
    if (obj.error && typeof obj.error === "object") {
      const errObj = obj.error;
      if (typeof errObj.message === "string" && errObj.message) return errObj.message;
    }
    if (typeof obj.message === "string" && obj.message) return obj.message;
    if (typeof obj.detail === "string" && obj.detail) return obj.detail;
  }
  return `HTTP ${status}`;
}
function createFriendlyHttpError(providerName, status, rawMessage) {
  if (status === 401 || status === 403) {
    return `${providerName} rejected the API key (${status}). Double-check the key and its permissions. Details: ${rawMessage}`;
  }
  if (status === 429) {
    return `${providerName} rate limit or quota reached (429). Wait briefly or check your provider billing/quota. Details: ${rawMessage}`;
  }
  if (status === 404) {
    return `${providerName} endpoint or model was not found (404). Refresh models and verify the model ID. Details: ${rawMessage}`;
  }
  return `${providerName} error (${status}): ${rawMessage}`;
}
var CACHE_TTL_MS = 5 * 60 * 1e3;
var modelCache = /* @__PURE__ */ new Map();
function invalidateModelCache(cacheKey) {
  modelCache.delete(cacheKey);
}
function parseGeminiModelsPayload(payload) {
  const raw = payload?.models ?? [];
  const results = [];
  for (const item of raw) {
    const fullName = typeof item.name === "string" ? item.name : "";
    const id = fullName.replace(/^models\//, "").trim();
    if (!id) continue;
    const methods = Array.isArray(item.supportedGenerationMethods) ? item.supportedGenerationMethods.map(String) : [];
    if (methods.length > 0 && !methods.includes("generateContent")) {
      continue;
    }
    if (isNonChatModelId("gemini", id)) continue;
    const displayName = typeof item.displayName === "string" && item.displayName.trim() ? item.displayName.trim() : id;
    const inputLimit = typeof item.inputTokenLimit === "number" ? item.inputTokenLimit : null;
    results.push({
      id,
      name: displayName,
      provider: "gemini",
      available: true,
      pricingTier: "unknown",
      pricingNote: "Account-dependent free tier or billed usage",
      contextLength: inputLimit,
      supportsJson: true,
      isReasoning: /carbon|neon|argon|pro|thinking/i.test(id)
    });
  }
  return results.sort((a, b) => a.id.localeCompare(b.id));
}
function parseOpenRouterModelsPayload(payload) {
  const raw = payload?.data ?? [];
  const results = [];
  for (const item of raw) {
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id) continue;
    const arch = item.architecture;
    if (Array.isArray(arch?.output_modalities) && !arch.output_modalities.includes("text")) {
      continue;
    }
    const pricing = item.pricing;
    const promptPer1M = formatPricePer1M(pricing?.prompt);
    const completionPer1M = formatPricePer1M(pricing?.completion);
    let pricingTier = "unknown";
    let pricingNote = null;
    if (promptPer1M !== null && completionPer1M !== null) {
      if (promptPer1M === 0 && completionPer1M === 0) {
        pricingTier = "free";
        pricingNote = "$0 / 1M tokens (rate-limited)";
      } else {
        pricingTier = "paid";
        pricingNote = `$${promptPer1M} in / $${completionPer1M} out per 1M`;
      }
    }
    const supportedParams = Array.isArray(item.supported_parameters) ? item.supported_parameters.map(String) : [];
    const supportsJson = supportedParams.length > 0 ? supportedParams.includes("response_format") || supportedParams.includes("structured_outputs") : null;
    const reasoningObj = item.reasoning;
    const isReasoning = Boolean(reasoningObj?.mandatory) || isReasoningModel("openrouter", id);
    results.push({
      id,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : id,
      provider: "openrouter",
      available: true,
      pricingTier,
      pricingNote,
      promptPricePer1M: promptPer1M,
      completionPricePer1M: completionPer1M,
      contextLength: typeof item.context_length === "number" ? item.context_length : null,
      supportsJson,
      isReasoning
    });
  }
  return results.sort((a, b) => {
    const rank = (t) => t === "free" ? 0 : t === "limited_free" ? 1 : t === "paid" ? 2 : 3;
    const diff = rank(a.pricingTier) - rank(b.pricingTier);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
}
function parseAnthropicModelsPayload(payload) {
  const raw = payload?.data ?? [];
  const results = [];
  for (const item of raw) {
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id) continue;
    const name = typeof item.display_name === "string" && item.display_name.trim() ? item.display_name.trim() : id;
    results.push({
      id,
      name,
      provider: "anthropic",
      available: true,
      pricingTier: "paid",
      pricingNote: "Usage-billed Anthropic API",
      contextLength: null,
      supportsJson: null,
      isReasoning: /opus|sonnet-4|haiku-4/i.test(id)
    });
  }
  return results;
}
function parseOpenAICompatibleModelsPayload(provider, payload) {
  const obj = payload && typeof payload === "object" ? payload : {};
  const raw = Array.isArray(obj.data) ? obj.data : provider === "custom" && Array.isArray(obj.models) ? obj.models : [];
  const adapter = PROVIDER_REGISTRY[provider];
  const results = [];
  for (const item of raw) {
    const id = typeof item.id === "string" ? item.id.trim() : provider === "custom" && typeof item.name === "string" ? item.name.trim() : provider === "custom" && typeof item.model === "string" ? item.model.trim() : "";
    if (!id) continue;
    if (item.active === false) continue;
    if (provider !== "custom" && isNonChatModelId(provider, id)) continue;
    results.push({
      id,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : id,
      provider,
      available: true,
      pricingTier: adapter.defaultPricingTier,
      pricingNote: provider === "custom" ? "External OpenAI-compatible server" : adapter.defaultPricingTier === "paid" ? `Usage-billed ${PROVIDER_CATALOG[provider].name} API` : "Check account tier & rate limits",
      contextLength: typeof item.context_window === "number" ? item.context_window : typeof item.context_length === "number" ? item.context_length : null,
      supportsJson: provider === "custom" ? null : isReasoningModel(provider, id) ? null : true,
      isReasoning: isReasoningModel(provider, id)
    });
  }
  return results.sort((a, b) => a.id.localeCompare(b.id));
}
function isRedirectStatus(status) {
  return status >= 300 && status < 400;
}
async function discoverProviderModels(provider, apiKey, options) {
  const meta = PROVIDER_CATALOG[provider];
  const adapter = PROVIDER_REGISTRY[provider];
  const displayName = options?.customLabel?.trim() || meta.name;
  const cacheKey = options?.cacheKey ?? (meta.supportsPublicDiscovery && !apiKey ? `public:${provider}` : void 0);
  if (cacheKey && !options?.forceRefresh) {
    const hit = modelCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return { ...hit.data, cached: true };
    }
  }
  let modelsUrl = adapter.modelsUrl;
  if (provider === "custom") {
    const safeBase = await assertSafeCustomBaseUrl(options?.baseUrl || "");
    modelsUrl = `${safeBase}/models`;
  } else if (!apiKey && !meta.supportsPublicDiscovery) {
    throw new Error(`An API key is required to discover models for ${meta.name}.`);
  }
  let response;
  try {
    response = await fetch(modelsUrl, {
      method: "GET",
      headers: buildAuthHeaders(adapter, apiKey),
      redirect: provider === "custom" ? "manual" : "follow",
      signal: AbortSignal.timeout(15e3)
    });
  } catch (err) {
    const msg = scrubSecrets(err instanceof Error ? err.message : String(err), apiKey ? [apiKey] : []);
    throw new Error(`Could not reach ${displayName} models endpoint: ${msg}`);
  }
  if (provider === "custom" && isRedirectStatus(response.status)) {
    throw new Error(
      `${displayName} redirected (${response.status}). For security, redirects are blocked\u2014enter the final target Base URL directly.`
    );
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (provider === "custom" && (response.status === 404 || response.status === 405) && options?.defaultModel?.trim()) {
      const configured = options.defaultModel.trim();
      return {
        provider,
        models: [
          {
            id: configured,
            name: configured,
            provider,
            available: true,
            pricingTier: "unknown",
            pricingNote: "Configured model (endpoint did not expose /models)",
            contextLength: null,
            supportsJson: null,
            isReasoning: false
          }
        ],
        source: "live_api",
        fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
        cached: false,
        billingSummary: meta.billingSummary,
        warning: `${displayName} does not expose /models (HTTP ${response.status}). Using configured model "${configured}".`
      };
    }
    const rawErr = scrubSecrets(extractApiErrorMessage(payload, response.status), apiKey ? [apiKey] : []);
    throw new Error(createFriendlyHttpError(displayName, response.status, rawErr));
  }
  let models;
  if (provider === "gemini") {
    models = parseGeminiModelsPayload(payload);
  } else if (provider === "openrouter") {
    models = parseOpenRouterModelsPayload(payload);
  } else if (provider === "anthropic") {
    models = parseAnthropicModelsPayload(payload);
  } else {
    models = parseOpenAICompatibleModelsPayload(provider, payload);
  }
  if (provider === "custom" && options?.defaultModel?.trim()) {
    const def = options.defaultModel.trim();
    if (!models.some((m) => m.id === def)) {
      models = [
        {
          id: def,
          name: def,
          provider,
          available: false,
          pricingTier: "unknown",
          pricingNote: "Configured model (not listed by /models)",
          contextLength: null,
          supportsJson: null,
          isReasoning: false
        },
        ...models
      ];
    }
  }
  const result = {
    provider,
    models,
    source: apiKey || provider === "custom" ? "live_api" : "public_api",
    fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
    cached: false,
    billingSummary: meta.billingSummary,
    warning: models.length === 0 ? `${displayName} returned zero compatible text-generation models.` : null
  };
  if (cacheKey) {
    modelCache.set(cacheKey, { data: result, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return result;
}
async function testProviderConnection(provider, apiKey, options) {
  const start = Date.now();
  const trimmedKey = (apiKey || "").trim();
  const meta = PROVIDER_CATALOG[provider];
  const adapter = PROVIDER_REGISTRY[provider];
  if (provider === "custom") {
    const displayName = options?.customLabel?.trim() || meta.name;
    let safeBase;
    try {
      safeBase = await assertSafeCustomBaseUrl(options?.baseUrl || "");
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Invalid Base URL.",
        latencyMs: Date.now() - start
      };
    }
    let modelCount;
    let listedModels = [];
    let modelsEndpointFound = false;
    try {
      const modelsRes = await fetch(`${safeBase}/models`, {
        method: "GET",
        headers: buildAuthHeaders(adapter, trimmedKey),
        redirect: "manual",
        signal: AbortSignal.timeout(15e3)
      });
      if (isRedirectStatus(modelsRes.status)) {
        return {
          ok: false,
          error: `${displayName} redirected (${modelsRes.status}). Enter the final destination Base URL directly.`,
          latencyMs: Date.now() - start
        };
      }
      if (modelsRes.status === 401 || modelsRes.status === 403) {
        const errData = await modelsRes.json().catch(() => ({}));
        const rawErr = scrubSecrets(extractApiErrorMessage(errData, modelsRes.status), trimmedKey ? [trimmedKey] : []);
        return {
          ok: false,
          error: createFriendlyHttpError(displayName, modelsRes.status, rawErr),
          latencyMs: Date.now() - start
        };
      }
      if (modelsRes.ok) {
        modelsEndpointFound = true;
        const payload = await modelsRes.json().catch(() => ({}));
        listedModels = parseOpenAICompatibleModelsPayload("custom", payload);
        modelCount = listedModels.length;
      }
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err), trimmedKey ? [trimmedKey] : []);
      return {
        ok: false,
        error: `Could not reach ${displayName} at ${safeBase}: ${msg}`,
        latencyMs: Date.now() - start
      };
    }
    const configuredModel = options?.defaultModel?.trim();
    if (configuredModel) {
      if (modelsEndpointFound && listedModels.length > 0 && !listedModels.some((m) => m.id === configuredModel)) {
        const preview = listedModels.slice(0, 6).map((m) => m.id).join(", ");
        return {
          ok: false,
          modelCount,
          error: `Model "${configuredModel}" was not found at ${safeBase}. Available models: ${preview}${listedModels.length > 6 ? "..." : ""}`,
          latencyMs: Date.now() - start
        };
      }
      try {
        const chatRes = await fetch(`${safeBase}/chat/completions`, {
          method: "POST",
          headers: {
            ...buildAuthHeaders(adapter, trimmedKey),
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: configuredModel,
            messages: [{ role: "user", content: "Reply with OK." }],
            max_tokens: 10,
            temperature: 0
          }),
          redirect: "manual",
          signal: AbortSignal.timeout(3e4)
        });
        if (isRedirectStatus(chatRes.status)) {
          return {
            ok: false,
            error: `${displayName} redirected (${chatRes.status}) on /chat/completions. Enter the final destination Base URL directly.`,
            latencyMs: Date.now() - start
          };
        }
        const chatData = await chatRes.json().catch(() => ({}));
        if (!chatRes.ok) {
          const rawErr = scrubSecrets(extractApiErrorMessage(chatData, chatRes.status), trimmedKey ? [trimmedKey] : []);
          return {
            ok: false,
            modelCount,
            error: createFriendlyHttpError(displayName, chatRes.status, rawErr),
            latencyMs: Date.now() - start
          };
        }
        if (!chatData.choices || chatData.choices.length === 0) {
          return {
            ok: false,
            modelCount,
            error: `${displayName} responded without OpenAI-compatible choices for model "${configuredModel}".`,
            latencyMs: Date.now() - start
          };
        }
        return {
          ok: true,
          modelTested: configuredModel,
          modelCount,
          latencyMs: Date.now() - start
        };
      } catch (err) {
        const msg = scrubSecrets(err instanceof Error ? err.message : String(err), trimmedKey ? [trimmedKey] : []);
        return {
          ok: false,
          modelCount,
          error: `${displayName} /chat/completions request failed for "${configuredModel}": ${msg}`,
          latencyMs: Date.now() - start
        };
      }
    }
    if (!modelsEndpointFound) {
      return {
        ok: false,
        error: `${displayName} at ${safeBase} did not expose /models. Enter a Model Name to test /chat/completions directly.`,
        latencyMs: Date.now() - start
      };
    }
    return {
      ok: true,
      modelTested: `${listedModels.length} models listed`,
      modelCount: listedModels.length,
      latencyMs: Date.now() - start
    };
  }
  if (!trimmedKey) {
    return { ok: false, error: "API key cannot be empty.", latencyMs: 0 };
  }
  if (provider === "openrouter" && adapter.verifyUrl) {
    try {
      const response = await fetch(adapter.verifyUrl, {
        method: "GET",
        headers: buildAuthHeaders(adapter, trimmedKey),
        signal: AbortSignal.timeout(15e3)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const msg = scrubSecrets(extractApiErrorMessage(data, response.status), [trimmedKey]);
        return {
          ok: false,
          error: createFriendlyHttpError(meta.name, response.status, msg),
          latencyMs: Date.now() - start
        };
      }
      const catalog = await discoverProviderModels("openrouter", trimmedKey, { forceRefresh: true });
      return {
        ok: true,
        modelTested: "key + models API",
        modelCount: catalog.models.length,
        latencyMs: Date.now() - start
      };
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err), [trimmedKey]);
      return { ok: false, error: msg, latencyMs: Date.now() - start };
    }
  }
  try {
    const discovered = await discoverProviderModels(provider, trimmedKey, { forceRefresh: true });
    return {
      ok: true,
      modelTested: `${discovered.models.length} models listed`,
      modelCount: discovered.models.length,
      latencyMs: Date.now() - start
    };
  } catch (err) {
    const msg = scrubSecrets(err instanceof Error ? err.message : String(err), [trimmedKey]);
    return {
      ok: false,
      error: msg,
      latencyMs: Date.now() - start
    };
  }
}
function createGeminiClient(apiKey) {
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } }
  });
}
async function requestGeminiMove(req) {
  const start = Date.now();
  const ai = createGeminiClient(req.apiKey);
  const prompt = buildChessPrompt(req);
  const modelLower = req.model.toLowerCase();
  const useMinimalThinking = modelLower === "gemini-3.5-flash-lite";
  const useLowThinking = modelLower === "gemini-helium" || modelLower.startsWith("gemini-4-") || modelLower.includes("flash");
  const callInteractions = async (includeThinkingLevel) => {
    const base = {
      model: req.model,
      input: prompt,
      system_instruction: SYSTEM_INSTRUCTION,
      store: false,
      stream: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: {
          type: "object",
          properties: {
            move: { type: "string", description: "Exact SAN move from LEGAL_MOVES." },
            rationale: { type: "string", description: "Max 12 words rationale." }
          },
          required: ["move"]
        }
      }
    };
    if (includeThinkingLevel && useMinimalThinking) {
      return ai.interactions.create({
        ...base,
        generation_config: { thinking_level: "minimal" }
      });
    }
    if (includeThinkingLevel && useLowThinking) {
      return ai.interactions.create({
        ...base,
        generation_config: { thinking_level: "low" }
      });
    }
    return ai.interactions.create(base);
  };
  try {
    let interaction;
    try {
      interaction = await callInteractions(useMinimalThinking || useLowThinking);
    } catch (firstErr) {
      const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      if (/thinking_level|thinkingConfig|400|INVALID_ARGUMENT/i.test(firstMsg) && (useMinimalThinking || useLowThinking)) {
        interaction = await callInteractions(false);
      } else {
        throw firstErr;
      }
    }
    const rawText = ("output_text" in interaction ? interaction.output_text : "")?.trim() || "";
    const extracted = extractMoveFromResponse(rawText);
    return {
      move: extracted.move,
      rationale: extracted.rationale,
      rawText,
      latencyMs: Date.now() - start
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const statusMatch = rawMsg.match(/\b(400|401|402|403|404|429|500|502|503)\b/);
    const status = typeof err?.status === "number" ? err.status : statusMatch ? Number(statusMatch[1]) : null;
    throw classifyProviderError({
      provider: "gemini",
      model: req.model,
      status,
      rawMessage: rawMsg,
      apiKey: req.apiKey
    });
  }
}
async function requestAnthropicMove(req) {
  const start = Date.now();
  const adapter = PROVIDER_REGISTRY.anthropic;
  const prompt = buildChessPrompt(req);
  const body = {
    model: req.model,
    max_tokens: 220,
    system: SYSTEM_INSTRUCTION,
    messages: [{ role: "user", content: prompt }]
  };
  let response;
  try {
    response = await fetch(adapter.chatUrl, {
      method: "POST",
      headers: {
        ...buildAuthHeaders(adapter, req.apiKey),
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4e4)
    });
  } catch (err) {
    const msg = scrubSecrets(err instanceof Error ? err.message : String(err), [req.apiKey]);
    throw new ProviderApiError({
      kind: "network",
      provider: "anthropic",
      model: req.model,
      message: `Anthropic Claude (${req.model}) network error: ${msg}`
    });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw classifyProviderError({
      provider: "anthropic",
      model: req.model,
      status: response.status,
      rawMessage: extractApiErrorMessage(data, response.status),
      headers: response.headers,
      apiKey: req.apiKey
    });
  }
  const rawText = (data.content ?? []).filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n").trim();
  const extracted = extractMoveFromResponse(rawText);
  return {
    move: extracted.move,
    rationale: extracted.rationale,
    rawText,
    latencyMs: Date.now() - start
  };
}
async function requestOpenAICompatibleMove(req) {
  const start = Date.now();
  const meta = PROVIDER_CATALOG[req.provider];
  const adapter = PROVIDER_REGISTRY[req.provider];
  const displayName = req.customLabel?.trim() || meta.name;
  const prompt = buildChessPrompt(req);
  const reasoning = isReasoningModel(req.provider, req.model);
  let targetChatUrl = adapter.chatUrl;
  if (req.provider === "custom") {
    let safeBase;
    try {
      safeBase = await assertSafeCustomBaseUrl(req.baseUrl || "");
    } catch (err) {
      throw new ProviderApiError({
        kind: "bad_request",
        provider: req.provider,
        model: req.model,
        message: `${displayName} (${req.model}): ${err instanceof Error ? err.message : "Invalid Base URL."}`
      });
    }
    targetChatUrl = `${safeBase}/chat/completions`;
  }
  const execute = async (useJsonFormat) => {
    const systemRole = req.provider === "openai" && reasoning ? "developer" : "system";
    const body = {
      model: req.model,
      messages: [
        { role: systemRole, content: SYSTEM_INSTRUCTION },
        { role: "user", content: prompt }
      ]
    };
    if (useJsonFormat && !(req.provider === "deepseek" && reasoning)) {
      body.response_format = { type: "json_object" };
    }
    if (req.provider === "openai" && reasoning) {
      body.max_completion_tokens = 1200;
    } else if (reasoning) {
      body.max_tokens = 1200;
    } else {
      body.temperature = 0.25;
      body.max_tokens = req.provider === "custom" ? 240 : 180;
    }
    let response2;
    try {
      response2 = await fetch(targetChatUrl, {
        method: "POST",
        headers: {
          ...buildAuthHeaders(adapter, req.apiKey),
          "Content-Type": "application/json"
        },
        body: JSON.stringify(body),
        redirect: req.provider === "custom" ? "manual" : "follow",
        signal: AbortSignal.timeout(req.provider === "custom" ? 6e4 : 45e3)
      });
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err), req.apiKey ? [req.apiKey] : []);
      throw new ProviderApiError({
        kind: "network",
        provider: req.provider,
        model: req.model,
        message: `${displayName} (${req.model}) network error: ${msg}`
      });
    }
    if (req.provider === "custom" && isRedirectStatus(response2.status)) {
      throw new ProviderApiError({
        kind: "bad_request",
        provider: req.provider,
        model: req.model,
        status: response2.status,
        message: `${displayName} (${req.model}) redirected (${response2.status}). Enter the final Base URL directly.`
      });
    }
    const data2 = await response2.json().catch(() => ({}));
    return { response: response2, data: data2 };
  };
  let { response, data } = await execute(true);
  if (!response.ok && response.status === 400) {
    const rawErr = extractApiErrorMessage(data, response.status);
    if (/response_format|json_object|json mode|structured/i.test(rawErr)) {
      ({ response, data } = await execute(false));
    }
  }
  if (!response.ok) {
    throw classifyProviderError({
      provider: req.provider,
      model: req.model,
      status: response.status,
      rawMessage: extractApiErrorMessage(data, response.status),
      headers: response.headers,
      apiKey: req.apiKey || void 0
    });
  }
  const content = data.choices?.[0]?.message?.content;
  const rawText = typeof content === "string" ? content.trim() : Array.isArray(content) ? content.filter((part) => typeof part?.text === "string").map((part) => part.text).join("\n").trim() : "";
  const extracted = extractMoveFromResponse(rawText);
  return {
    move: extracted.move,
    rationale: extracted.rationale,
    rawText,
    latencyMs: Date.now() - start
  };
}
async function requestProviderMove(req) {
  const adapter = PROVIDER_REGISTRY[req.provider];
  if (!adapter) {
    throw new Error(`Unsupported provider: ${req.provider}`);
  }
  if (adapter.authMode === "gemini_header") {
    return requestGeminiMove(req);
  }
  if (adapter.authMode === "anthropic_header") {
    return requestAnthropicMove(req);
  }
  return requestOpenAICompatibleMove(req);
}

// server/matchEngine.ts
var MAX_MOVE_ATTEMPTS = 3;
var NETWORK_RETRY_DELAY_MS = 2e3;
var MAX_NETWORK_RETRIES = 1;
var runners = /* @__PURE__ */ new Map();
var rooms = /* @__PURE__ */ new Map();
function getSpectatorCount(matchId) {
  return rooms.get(matchId)?.size ?? 0;
}
function getThinkingState(matchId) {
  return runners.get(matchId)?.thinking ?? null;
}
function joinMatchRoom(matchId, ws) {
  let set = rooms.get(matchId);
  if (!set) {
    set = /* @__PURE__ */ new Set();
    rooms.set(matchId, set);
  }
  set.add(ws);
  broadcast(matchId, { type: "match:spectators", count: set.size });
}
function leaveMatchRoom(matchId, ws) {
  const set = rooms.get(matchId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) {
    rooms.delete(matchId);
  } else {
    broadcast(matchId, { type: "match:spectators", count: set.size });
  }
}
function broadcast(matchId, event) {
  const set = rooms.get(matchId);
  if (!set || set.size === 0) return;
  const payload = JSON.stringify(event);
  for (const ws of set) {
    if (ws.readyState === 1) {
      try {
        ws.send(payload);
      } catch {
      }
    }
  }
}
function enrichMatchDTO(match) {
  return {
    ...match,
    spectatorCount: getSpectatorCount(match.id)
  };
}
function validateAndNormalizeMove(chess, proposed) {
  const candidate = proposed.trim().replace(/[!?]+$/g, "").replace(/\.$/g, "");
  if (!candidate) return null;
  const legalVerbose = chess.moves({ verbose: true });
  const exact = legalVerbose.find((m) => m.san === candidate);
  if (exact) {
    const applied = chess.move(exact.san);
    return {
      san: applied.san,
      uci: `${applied.from}${applied.to}${applied.promotion ?? ""}`,
      from: applied.from,
      to: applied.to,
      promotion: applied.promotion ?? null,
      fenAfter: chess.fen()
    };
  }
  const normalized = candidate.replace(/0/g, "O").toLowerCase();
  const ciMatches = legalVerbose.filter((m) => m.san.toLowerCase() === normalized);
  if (ciMatches.length === 1) {
    const applied = chess.move(ciMatches[0].san);
    return {
      san: applied.san,
      uci: `${applied.from}${applied.to}${applied.promotion ?? ""}`,
      from: applied.from,
      to: applied.to,
      promotion: applied.promotion ?? null,
      fenAfter: chess.fen()
    };
  }
  const stripCheckSuffix = (s) => s.replace(/[+#]+$/g, "");
  const bareNormalized = stripCheckSuffix(normalized);
  if (bareNormalized) {
    const bareMatches = legalVerbose.filter(
      (m) => stripCheckSuffix(m.san.toLowerCase()) === bareNormalized
    );
    if (bareMatches.length === 1) {
      const applied = chess.move(bareMatches[0].san);
      return {
        san: applied.san,
        uci: `${applied.from}${applied.to}${applied.promotion ?? ""}`,
        from: applied.from,
        to: applied.to,
        promotion: applied.promotion ?? null,
        fenAfter: chess.fen()
      };
    }
  }
  const uciMatch = candidate.toLowerCase().match(/^([a-h][1-8])([a-h][1-8])([qrbn])?$/);
  if (uciMatch) {
    const [, from, to, promo] = uciMatch;
    const found = legalVerbose.find(
      (m) => m.from === from && m.to === to && (!promo || m.promotion === promo)
    );
    if (found) {
      const applied = chess.move({ from, to, promotion: promo || found.promotion });
      return {
        san: applied.san,
        uci: `${applied.from}${applied.to}${applied.promotion ?? ""}`,
        from: applied.from,
        to: applied.to,
        promotion: applied.promotion ?? null,
        fenAfter: chess.fen()
      };
    }
  }
  return null;
}
function rebuildChessForMatch(matchRow, moveRows) {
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
      chess.load(mv.fen_after);
    }
  }
  return chess;
}
function determineGameEnd(chess, maxPlies, plyCount) {
  const legalCount = chess.moves().length;
  if (chess.isCheckmate() || chess.inCheck() && legalCount === 0) {
    const winner = chess.turn() === "w" ? "Black" : "White";
    return {
      result: chess.turn() === "w" ? "0-1" : "1-0",
      reason: `Checkmate \u2014 ${winner} wins.`
    };
  }
  if (chess.isStalemate() || !chess.inCheck() && legalCount === 0) {
    return { result: "1/2-1/2", reason: "Draw by stalemate." };
  }
  if (chess.isInsufficientMaterial()) {
    return { result: "1/2-1/2", reason: "Draw by insufficient material." };
  }
  if (chess.isThreefoldRepetition()) {
    return { result: "1/2-1/2", reason: "Draw by threefold repetition." };
  }
  if (chess.isDrawByFiftyMoves()) {
    return { result: "1/2-1/2", reason: "Draw by fifty-move rule." };
  }
  if (chess.isDraw()) {
    return { result: "1/2-1/2", reason: "Draw by chess rules." };
  }
  if (plyCount >= maxPlies) {
    return {
      result: "1/2-1/2",
      reason: `Draw \u2014 reached configured match limit of ${maxPlies} plies.`
    };
  }
  return null;
}
function reconcileMatchIfGameOver(matchId) {
  const db2 = getDb();
  const row = findMatchById(db2, matchId);
  if (!row || row.status === "completed" || row.status === "aborted") {
    return null;
  }
  const moveRows = listMatchMoves(db2, matchId);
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
    status: "completed",
    result: gameEnd.result,
    resultReason: gameEnd.reason,
    completedAt: row.completed_at ?? (/* @__PURE__ */ new Date()).toISOString(),
    errorMessage: null,
    errorMeta: null
  });
  broadcast(matchId, { type: "match:thinking", thinking: null });
  broadcast(matchId, { type: "match:status", match: done });
  return done;
}
function sleep(ms, shouldStop) {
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
function updateMatchStatusInDb(matchId, fields) {
  const db2 = getDb();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const existing = findMatchById(db2, matchId);
  if (!existing) {
    throw new Error("Match not found.");
  }
  db2.prepare(
    `UPDATE matches
     SET status = ?,
         error_message = ?,
         error_meta_json = ?,
         result = COALESCE(?, result),
         result_reason = COALESCE(?, result_reason),
         started_at = COALESCE(?, started_at),
         completed_at = COALESCE(?, completed_at),
         updated_at = ?
     WHERE id = ?`
  ).run(
    fields.status,
    fields.errorMessage ?? null,
    fields.errorMeta ? JSON.stringify(fields.errorMeta) : null,
    fields.result ?? null,
    fields.resultReason ?? null,
    fields.startedAt ?? null,
    fields.completedAt ?? null,
    now,
    matchId
  );
  return enrichMatchDTO(toMatchDTO(findMatchById(db2, matchId)));
}
function buildErrorMetaFromError(err, color, provider, model, apiKey) {
  const apiError = err instanceof ProviderApiError ? err : classifyProviderError({
    provider,
    model,
    rawMessage: scrubSecrets(err instanceof Error ? err.message : String(err), apiKey ? [apiKey] : []),
    apiKey
  });
  const meta = {
    kind: apiError.kind,
    color,
    provider: apiError.provider,
    model: apiError.model,
    quotaLimit: apiError.quotaLimit,
    retryAfterMs: apiError.retryAfterMs,
    retryAt: apiError.retryAt,
    isDailyQuota: apiError.isDailyQuota
  };
  return { error: apiError, meta };
}
function promoteFallbackForSide(matchRow, color) {
  const db2 = getDb();
  const isWhite = color === "w";
  const currentConnId = isWhite ? matchRow.white_connection_id : matchRow.black_connection_id;
  const currentProvider = isWhite ? matchRow.white_provider : matchRow.black_provider;
  const currentModel = isWhite ? matchRow.white_model : matchRow.black_model;
  const fbConnId = isWhite ? matchRow.white_fallback_connection_id : matchRow.black_fallback_connection_id;
  const fbProvider = isWhite ? matchRow.white_fallback_provider : matchRow.black_fallback_provider;
  const fbModel = isWhite ? matchRow.white_fallback_model : matchRow.black_fallback_model;
  if (!fbConnId || !fbModel) {
    return { promoted: false, reason: "No fallback configured." };
  }
  if (fbConnId === currentConnId && fbModel === currentModel) {
    return { promoted: false, reason: "Fallback matches the active model." };
  }
  const fbConn = findConnectionByIdForUser(db2, fbConnId, matchRow.user_id);
  if (!fbConn) {
    return { promoted: false, reason: "Configured fallback connection is no longer available." };
  }
  try {
    resolveConnectionApiKey(fbConn);
  } catch {
    return {
      promoted: false,
      reason: "Configured fallback API key could not be decrypted. Re-save it in Providers."
    };
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (isWhite) {
    db2.prepare(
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
       WHERE id = ?`
    ).run(fbConn.id, fbConn.provider, fbModel, fbConn.label, now, matchRow.id);
  } else {
    db2.prepare(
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
       WHERE id = ?`
    ).run(fbConn.id, fbConn.provider, fbModel, fbConn.label, now, matchRow.id);
  }
  const updatedMatch = enrichMatchDTO(toMatchDTO(findMatchById(db2, matchRow.id)));
  return {
    promoted: true,
    fromProvider: currentProvider,
    fromModel: currentModel,
    toProvider: fbProvider ?? fbConn.provider,
    toModel: fbModel,
    updatedMatch
  };
}
function startOrResumeMatch(matchId) {
  const db2 = getDb();
  const row = findMatchById(db2, matchId);
  if (!row) throw new Error("Match not found.");
  if (row.status === "completed" || row.status === "aborted") {
    throw new Error(`Match is already ${row.status} and cannot be resumed.`);
  }
  const finalized = reconcileMatchIfGameOver(matchId);
  if (finalized) {
    return finalized;
  }
  if (!row.white_connection_id || !row.black_connection_id) {
    throw new Error("Both AI provider connections must still exist to run this match.");
  }
  const existingRunner = runners.get(matchId);
  if (existingRunner && existingRunner.promise && !existingRunner.paused && !existingRunner.aborted) {
    return enrichMatchDTO(toMatchDTO(row));
  }
  const runner = {
    paused: false,
    aborted: false,
    inFlight: false,
    thinking: null,
    promise: null
  };
  runners.set(matchId, runner);
  const startedAt = row.started_at || (/* @__PURE__ */ new Date()).toISOString();
  const updated = updateMatchStatusInDb(matchId, {
    status: "running",
    errorMessage: null,
    errorMeta: null,
    startedAt
  });
  broadcast(matchId, { type: "match:status", match: updated });
  runner.promise = runMatchLoop(matchId, runner).finally(() => {
    runner.inFlight = false;
    runner.thinking = null;
    if (runners.get(matchId) === runner) {
      broadcast(matchId, { type: "match:thinking", thinking: null });
      runners.delete(matchId);
    }
  });
  return updated;
}
function pauseMatch(matchId) {
  const db2 = getDb();
  const existing = findMatchById(db2, matchId);
  if (!existing) {
    throw new Error("Match not found.");
  }
  if (existing.status === "completed" || existing.status === "aborted") {
    return enrichMatchDTO(toMatchDTO(existing));
  }
  const runner = runners.get(matchId);
  if (runner) {
    runner.paused = true;
    runner.thinking = null;
  }
  const updated = updateMatchStatusInDb(matchId, {
    status: "paused",
    errorMessage: null,
    errorMeta: null
  });
  broadcast(matchId, { type: "match:thinking", thinking: null });
  broadcast(matchId, { type: "match:status", match: updated });
  return updated;
}
function abortMatch(matchId) {
  const db2 = getDb();
  const existing = findMatchById(db2, matchId);
  if (!existing) {
    throw new Error("Match not found.");
  }
  if (existing.status === "completed" || existing.status === "aborted") {
    return enrichMatchDTO(toMatchDTO(existing));
  }
  const runner = runners.get(matchId);
  if (runner) {
    runner.aborted = true;
    runner.thinking = null;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const updated = updateMatchStatusInDb(matchId, {
    status: "aborted",
    result: null,
    resultReason: "Match ended by host.",
    completedAt: now,
    errorMessage: null,
    errorMeta: null
  });
  broadcast(matchId, { type: "match:thinking", thinking: null });
  broadcast(matchId, { type: "match:status", match: updated });
  return updated;
}
function stopAllActiveMatches() {
  for (const runner of runners.values()) {
    runner.paused = true;
  }
}
async function runMatchLoop(matchId, runner) {
  const db2 = getDb();
  const fallbackUsedByPly = /* @__PURE__ */ new Map();
  while (!runner.paused && !runner.aborted && runners.get(matchId) === runner) {
    const matchRow = findMatchById(db2, matchId);
    if (!matchRow || matchRow.status !== "running") {
      return;
    }
    const moveRows = listMatchMoves(db2, matchId);
    const chess = rebuildChessForMatch(matchRow, moveRows);
    const effectivePlies = moveRows.length > 0 ? moveRows.length : matchRow.move_count;
    const gameEnd = determineGameEnd(chess, matchRow.max_plies, effectivePlies);
    if (gameEnd || chess.isGameOver() || chess.moves().length === 0) {
      const finalEnd = gameEnd ?? {
        result: "1/2-1/2",
        reason: "Draw by chess rules."
      };
      const done = updateMatchStatusInDb(matchId, {
        status: "completed",
        result: finalEnd.result,
        resultReason: finalEnd.reason,
        completedAt: (/* @__PURE__ */ new Date()).toISOString(),
        errorMessage: null,
        errorMeta: null
      });
      runner.paused = true;
      runner.thinking = null;
      broadcast(matchId, { type: "match:thinking", thinking: null });
      broadcast(matchId, { type: "match:status", match: done });
      return;
    }
    const color = chess.turn();
    const plyKey = `${moveRows.length}:${color}`;
    const connectionId = color === "w" ? matchRow.white_connection_id : matchRow.black_connection_id;
    const provider = color === "w" ? matchRow.white_provider : matchRow.black_provider;
    const model = color === "w" ? matchRow.white_model : matchRow.black_model;
    const label = color === "w" ? matchRow.white_label : matchRow.black_label;
    const sideName = color === "w" ? "White" : "Black";
    if (!connectionId) {
      const errored = updateMatchStatusInDb(matchId, {
        status: "error",
        errorMessage: `${sideName} AI provider connection was removed.`,
        errorMeta: {
          kind: "auth",
          color,
          provider,
          model,
          quotaLimit: null,
          retryAfterMs: null,
          retryAt: null,
          isDailyQuota: false
        }
      });
      broadcast(matchId, {
        type: "match:error",
        message: errored.errorMessage,
        errorMeta: errored.errorMeta,
        match: errored
      });
      return;
    }
    const connRow = findConnectionByIdForUser(db2, connectionId, matchRow.user_id);
    if (!connRow) {
      const errored = updateMatchStatusInDb(matchId, {
        status: "error",
        errorMessage: `${sideName} provider connection is unavailable for this account.`,
        errorMeta: {
          kind: "auth",
          color,
          provider,
          model,
          quotaLimit: null,
          retryAfterMs: null,
          retryAt: null,
          isDailyQuota: false
        }
      });
      broadcast(matchId, {
        type: "match:error",
        message: errored.errorMessage,
        errorMeta: errored.errorMeta,
        match: errored
      });
      return;
    }
    let apiKey;
    try {
      apiKey = resolveConnectionApiKey(connRow);
    } catch {
      const errored = updateMatchStatusInDb(matchId, {
        status: "error",
        errorMessage: "Could not decrypt the stored API key. If the server restarted without ENCRYPTION_KEY set, re-save the key in Providers.",
        errorMeta: {
          kind: "auth",
          color,
          provider,
          model,
          quotaLimit: null,
          retryAfterMs: null,
          retryAt: null,
          isDailyQuota: false
        }
      });
      broadcast(matchId, {
        type: "match:error",
        message: errored.errorMessage,
        errorMeta: errored.errorMeta,
        match: errored
      });
      return;
    }
    const legalMoves = chess.moves();
    let acceptedMove = null;
    let chosenRationale = null;
    let totalLatencyMs = 0;
    let attemptsUsed = 0;
    let networkRetriesUsed = 0;
    let lastErrorFeedback = null;
    let switchedToFallback = false;
    for (let attempt = 1; attempt <= MAX_MOVE_ATTEMPTS; attempt++) {
      if (runner.paused || runner.aborted || runners.get(matchId) !== runner) return;
      if (runner.inFlight) return;
      attemptsUsed = attempt;
      const thinking = {
        color,
        provider,
        model,
        label,
        attempt,
        startedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      runner.thinking = thinking;
      runner.inFlight = true;
      broadcast(matchId, { type: "match:thinking", thinking });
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
          customLabel: connRow.label
        });
        totalLatencyMs += proposal.latencyMs;
        if (runner.paused || runner.aborted || runners.get(matchId) !== runner) return;
        const sandbox = rebuildChessForMatch(matchRow, moveRows);
        const validated = validateAndNormalizeMove(sandbox, proposal.move);
        if (validated) {
          acceptedMove = validated;
          chosenRationale = proposal.rationale;
          chess.move(validated.san);
          break;
        }
        lastErrorFeedback = `"${proposal.move}" is not a legal move in this position.`;
      } catch (err) {
        if (runner.paused || runner.aborted || runners.get(matchId) !== runner) return;
        const isNetworkError = !(err instanceof ProviderApiError) && err instanceof Error && /fetch failed|network|timeout|aborted|econnreset|enotfound|etimedout/i.test(err.message);
        if (isNetworkError && networkRetriesUsed < MAX_NETWORK_RETRIES) {
          networkRetriesUsed += 1;
          lastErrorFeedback = scrubSecrets(err.message, [apiKey]);
          runner.inFlight = false;
          await sleep(
            NETWORK_RETRY_DELAY_MS,
            () => runner.paused || runner.aborted || runners.get(matchId) !== runner
          );
          continue;
        }
        const { error: apiError, meta } = buildErrorMetaFromError(
          err,
          color,
          provider,
          model,
          apiKey
        );
        if (isNetworkError) {
          meta.kind = "network";
        }
        const cleanMsg = apiError.message;
        lastErrorFeedback = cleanMsg;
        const isQuotaOrRateLimit = apiError.kind === "quota_exhausted" || apiError.kind === "rate_limit";
        const isFatalProviderError = isQuotaOrRateLimit || apiError.kind === "auth" || apiError.kind === "not_found" || apiError.kind === "bad_request" || isNetworkError;
        if (isQuotaOrRateLimit && !fallbackUsedByPly.has(plyKey)) {
          const promoted = promoteFallbackForSide(matchRow, color);
          if (promoted.promoted) {
            fallbackUsedByPly.set(plyKey, {
              fromProvider: promoted.fromProvider,
              fromModel: promoted.fromModel,
              toProvider: promoted.toProvider,
              toModel: promoted.toModel
            });
            const reason = apiError.quotaLimit || (apiError.isDailyQuota ? "Quota exhausted" : "Rate limit reached");
            runner.thinking = null;
            runner.inFlight = false;
            broadcast(matchId, { type: "match:thinking", thinking: null });
            broadcast(matchId, {
              type: "match:fallback",
              color,
              fromProvider: promoted.fromProvider,
              fromModel: promoted.fromModel,
              toProvider: promoted.toProvider,
              toModel: promoted.toModel,
              reason: `${PROVIDER_CATALOG[promoted.fromProvider].name} (${promoted.fromModel}): ${reason}`,
              match: promoted.updatedMatch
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
          const finalMessage = priorFallback ? `${cleanMsg} (Automatic fallback from ${priorFallback.fromModel} also hit an error.)` : cleanMsg;
          const errored = updateMatchStatusInDb(matchId, {
            status: "error",
            errorMessage: finalMessage,
            errorMeta: meta
          });
          runner.thinking = null;
          runner.inFlight = false;
          broadcast(matchId, { type: "match:thinking", thinking: null });
          broadcast(matchId, {
            type: "match:error",
            message: finalMessage,
            errorMeta: errored.errorMeta,
            match: errored
          });
          return;
        }
      } finally {
        runner.inFlight = false;
      }
    }
    if (switchedToFallback) {
      continue;
    }
    runner.thinking = null;
    broadcast(matchId, { type: "match:thinking", thinking: null });
    if (runner.paused || runner.aborted || runners.get(matchId) !== runner) return;
    if (!acceptedMove) {
      const errMsg = `${sideName} (${model}) failed to produce a legal move after ${MAX_MOVE_ATTEMPTS} attempts. Last reason: ${lastErrorFeedback ?? "unknown error"}`;
      const errored = updateMatchStatusInDb(matchId, {
        status: "error",
        errorMessage: errMsg,
        errorMeta: {
          kind: "invalid_response",
          color,
          provider,
          model,
          quotaLimit: null,
          retryAfterMs: null,
          retryAt: null,
          isDailyQuota: false
        }
      });
      broadcast(matchId, {
        type: "match:error",
        message: errMsg,
        errorMeta: errored.errorMeta,
        match: errored
      });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const nextPly = moveRows.length + 1;
    const moveId = generateId();
    const endAfterMove = determineGameEnd(chess, matchRow.max_plies, nextPly);
    const commitTx = db2.transaction(() => {
      db2.prepare(
        `INSERT INTO moves (
          id, match_id, ply, color, san, uci, from_sq, to_sq, promotion,
          fen_after, provider, model, latency_ms, attempts, rationale, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        moveId,
        matchId,
        nextPly,
        color,
        acceptedMove.san,
        acceptedMove.uci,
        acceptedMove.from,
        acceptedMove.to,
        acceptedMove.promotion,
        acceptedMove.fenAfter,
        provider,
        model,
        totalLatencyMs,
        attemptsUsed,
        chosenRationale,
        now
      );
      db2.prepare(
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
         WHERE id = ?`
      ).run(
        acceptedMove.fenAfter,
        chess.pgn(),
        chess.turn(),
        nextPly,
        endAfterMove ? "completed" : "running",
        endAfterMove ? endAfterMove.result : null,
        endAfterMove ? endAfterMove.reason : null,
        endAfterMove ? now : null,
        now,
        matchId
      );
    });
    commitTx();
    const updatedRow = findMatchById(db2, matchId);
    const moveRow = db2.prepare(`SELECT * FROM moves WHERE id = ?`).get(moveId);
    const matchDto = enrichMatchDTO(toMatchDTO(updatedRow));
    const moveDto = toMoveDTO(moveRow);
    broadcast(matchId, { type: "match:move", move: moveDto, match: matchDto });
    if (endAfterMove) {
      runner.paused = true;
      runner.thinking = null;
      broadcast(matchId, { type: "match:thinking", thinking: null });
      broadcast(matchId, { type: "match:status", match: matchDto });
      return;
    }
    await sleep(
      Math.max(250, matchRow.move_delay_ms),
      () => runner.paused || runner.aborted || runners.get(matchId) !== runner
    );
  }
}

// server.ts
var PORT = Number(process.env.PORT || 3e3);
var IS_PROD = process.env.NODE_ENV === "production";
var db = getDb();
pruneExpiredSessions(db);
setInterval(() => {
  try {
    pruneExpiredSessions(getDb());
  } catch {
  }
}, 1e3 * 60 * 30).unref();
var app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
var registerSchema = z.object({
  email: z.string().trim().email("Enter a valid email address.").max(160),
  displayName: z.string().trim().min(2, "Display name must be at least 2 characters.").max(60),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128)
});
var loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address.").max(160),
  password: z.string().min(1, "Password is required.").max(128)
});
var updateProfileSchema = z.object({
  displayName: z.string().trim().min(2, "Display name must be at least 2 characters.").max(60)
});
var changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required.").max(128),
  newPassword: z.string().min(8, "New password must be at least 8 characters.").max(128)
});
var createConnectionSchema = z.object({
  provider: z.enum(AI_PROVIDERS),
  label: z.string().trim().min(2, "Provider name must be at least 2 characters.").max(60),
  apiKey: z.string().trim().max(300).optional().default(""),
  baseUrl: z.string().trim().max(400).optional().nullable(),
  defaultModel: z.string().trim().max(160).optional().nullable()
});
var updateConnectionSchema = z.object({
  label: z.string().trim().min(2, "Provider name must be at least 2 characters.").max(60).optional(),
  apiKey: z.string().trim().max(300).optional(),
  clearApiKey: z.boolean().optional(),
  baseUrl: z.string().trim().max(400).optional().nullable(),
  defaultModel: z.string().trim().max(160).optional().nullable()
});
var createMatchSchema = z.object({
  title: z.string().trim().min(2, "Title must be at least 2 characters.").max(100).optional(),
  whiteConnectionId: z.string().uuid("Select a valid White AI connection."),
  whiteModel: z.string().trim().min(2, "Select or enter a White model.").max(160),
  whiteFallbackConnectionId: z.string().uuid("Select a valid White fallback connection.").nullable().optional(),
  whiteFallbackModel: z.string().trim().min(2, "Select or enter a White fallback model.").max(160).nullable().optional(),
  blackConnectionId: z.string().uuid("Select a valid Black AI connection."),
  blackModel: z.string().trim().min(2, "Select or enter a Black model.").max(160),
  blackFallbackConnectionId: z.string().uuid("Select a valid Black fallback connection.").nullable().optional(),
  blackFallbackModel: z.string().trim().min(2, "Select or enter a Black fallback model.").max(160).nullable().optional(),
  isPublic: z.boolean().optional().default(true),
  moveDelayMs: z.number().int().min(400).max(15e3).optional().default(1200),
  maxPlies: z.number().int().min(20).max(300).optional().default(160),
  autoStart: z.boolean().optional().default(true)
});
var updateMatchPlayersSchema = z.object({
  whiteConnectionId: z.string().uuid("Select a valid White AI connection.").optional(),
  whiteModel: z.string().trim().min(2, "Select or enter a White model.").max(160).optional(),
  whiteFallbackConnectionId: z.string().uuid("Select a valid White fallback connection.").nullable().optional(),
  whiteFallbackModel: z.string().trim().min(2, "Select or enter a White fallback model.").max(160).nullable().optional(),
  blackConnectionId: z.string().uuid("Select a valid Black AI connection.").optional(),
  blackModel: z.string().trim().min(2, "Select or enter a Black model.").max(160).optional(),
  blackFallbackConnectionId: z.string().uuid("Select a valid Black fallback connection.").nullable().optional(),
  blackFallbackModel: z.string().trim().min(2, "Select or enter a Black fallback model.").max(160).nullable().optional(),
  resume: z.boolean().optional()
});
var updateMatchVisibilitySchema = z.object({
  isPublic: z.boolean()
});
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    encryptionKeyConfigured: isEncryptionKeyConfigured()
  });
});
app.get("/api/providers", (_req, res) => {
  res.json({
    providers: AI_PROVIDERS.map((id) => PROVIDER_CATALOG[id])
  });
});
app.get("/api/providers/:provider/models", async (req, res) => {
  const providerParam = String(req.params.provider);
  if (!AI_PROVIDERS.includes(providerParam)) {
    res.status(404).json({ error: "Unknown AI provider." });
    return;
  }
  const meta = PROVIDER_CATALOG[providerParam];
  if (!meta.supportsPublicDiscovery) {
    res.status(400).json({
      error: `${meta.name} requires your own API key to discover available models. Add a key in Providers first.`
    });
    return;
  }
  try {
    const forceRefresh = req.query.refresh === "1";
    const result = await discoverProviderModels(providerParam, void 0, { forceRefresh });
    res.json(result);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : `Unable to fetch ${meta.name} models.`
    });
  }
});
app.post("/api/auth/register", rateLimitAuth, (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid registration data." });
    return;
  }
  const { email, displayName, password } = parsed.data;
  if (findUserByEmail(db, email)) {
    res.status(409).json({ error: "An account with this email already exists." });
    return;
  }
  const passwordHash = hashPassword(password);
  const userRow = createUser(db, email, displayName, passwordHash);
  const token = issueSession(req, res, userRow.id);
  res.status(201).json({ user: toUserDTO(userRow), token });
});
app.post("/api/auth/login", rateLimitAuth, (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid login data." });
    return;
  }
  const { email, password } = parsed.data;
  const userRow = findUserByEmail(db, email);
  if (!userRow || !verifyPassword(password, userRow.password_hash)) {
    res.status(401).json({ error: "Incorrect email or password." });
    return;
  }
  const token = issueSession(req, res, userRow.id);
  res.json({ user: toUserDTO(userRow), token });
});
app.post("/api/auth/logout", (req, res) => {
  revokeCurrentSession(req, res);
  res.json({ ok: true });
});
app.get("/api/auth/me", attachOptionalAuth, (req, res) => {
  if (!req.user) {
    res.json({ user: null, encryptionKeyConfigured: isEncryptionKeyConfigured() });
    return;
  }
  res.json({ user: req.user, encryptionKeyConfigured: isEncryptionKeyConfigured() });
});
app.patch("/api/account/profile", requireAuth, (req, res) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid profile data." });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(`UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?`).run(
    parsed.data.displayName,
    now,
    req.user.id
  );
  const updated = findUserById(db, req.user.id);
  res.json({ user: toUserDTO(updated) });
});
app.patch("/api/account/password", requireAuth, (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid password input." });
    return;
  }
  const userRow = findUserById(db, req.user.id);
  if (!verifyPassword(parsed.data.currentPassword, userRow.password_hash)) {
    res.status(400).json({ error: "Current password is incorrect." });
    return;
  }
  const newHash = hashPassword(parsed.data.newPassword);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(
    newHash,
    now,
    req.user.id
  );
  deleteUserSessions(db, req.user.id, req.sessionTokenHash);
  res.json({ ok: true });
});
app.delete("/api/account", requireAuth, (req, res) => {
  const userMatches = listUserMatches(db, req.user.id, 500);
  for (const m of userMatches) {
    if (m.status === "running") {
      try {
        abortMatch(m.id);
      } catch {
      }
    }
  }
  db.prepare(`DELETE FROM users WHERE id = ?`).run(req.user.id);
  revokeCurrentSession(req, res);
  res.json({ ok: true });
});
app.get("/api/connections", requireAuth, (req, res) => {
  const rows = listUserConnections(db, req.user.id);
  res.json({
    connections: rows.map(toConnectionDTO),
    encryptionKeyConfigured: isEncryptionKeyConfigured()
  });
});
app.post("/api/connections", requireAuth, async (req, res) => {
  const parsed = createConnectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid connection data." });
    return;
  }
  const { provider, label } = parsed.data;
  const rawApiKey = (parsed.data.apiKey ?? "").trim();
  const isCustom = provider === "custom";
  let normalizedBaseUrl = null;
  let defaultModel = null;
  if (isCustom) {
    const rawBaseUrl = (parsed.data.baseUrl ?? "").trim();
    if (!rawBaseUrl) {
      res.status(400).json({ error: "API Base URL is required for a Custom Provider." });
      return;
    }
    try {
      normalizedBaseUrl = await assertSafeCustomBaseUrl(rawBaseUrl);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: "Unable to validate the Custom Provider Base URL." });
      return;
    }
    defaultModel = (parsed.data.defaultModel ?? "").trim() || null;
  } else if (rawApiKey.length < 10) {
    res.status(400).json({ error: "Enter a valid API key." });
    return;
  }
  const encrypted = rawApiKey ? encryptSecret(rawApiKey) : { encryptedKey: "", iv: "", authTag: "" };
  const keyHint = rawApiKey ? maskApiKey(rawApiKey) : "No key";
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const id = generateId();
  db.prepare(
    `INSERT INTO ai_connections (
      id, user_id, provider, label, base_url, default_model, encrypted_key, iv, auth_tag, key_hint,
      last_tested_at, last_test_status, last_test_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'untested', NULL, ?, ?)`
  ).run(
    id,
    req.user.id,
    provider,
    label,
    normalizedBaseUrl,
    defaultModel,
    encrypted.encryptedKey,
    encrypted.iv,
    encrypted.authTag,
    keyHint,
    now,
    now
  );
  const created = findConnectionByIdForUser(db, id, req.user.id);
  res.status(201).json({ connection: toConnectionDTO(created) });
});
app.patch("/api/connections/:id", requireAuth, async (req, res) => {
  const existing = findConnectionByIdForUser(db, String(req.params.id), req.user.id);
  if (!existing) {
    res.status(404).json({ error: "Connection not found." });
    return;
  }
  const parsed = updateConnectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid update data." });
    return;
  }
  const isCustom = existing.provider === "custom";
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const nextLabel = parsed.data.label ?? existing.label;
  let nextBaseUrl = existing.base_url ?? null;
  let baseUrlChanged = false;
  if (isCustom && parsed.data.baseUrl !== void 0) {
    const rawBaseUrl = (parsed.data.baseUrl ?? "").trim();
    if (!rawBaseUrl) {
      res.status(400).json({ error: "API Base URL is required for a Custom Provider." });
      return;
    }
    try {
      nextBaseUrl = await assertSafeCustomBaseUrl(rawBaseUrl);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: "Unable to validate the Custom Provider Base URL." });
      return;
    }
    baseUrlChanged = nextBaseUrl !== (existing.base_url ?? null);
  }
  const nextDefaultModel = isCustom ? parsed.data.defaultModel !== void 0 ? (parsed.data.defaultModel ?? "").trim() || null : existing.default_model ?? null : null;
  const defaultModelChanged = nextDefaultModel !== (existing.default_model ?? null);
  const incomingKey = (parsed.data.apiKey ?? "").trim();
  if (incomingKey) {
    if (!isCustom && incomingKey.length < 10) {
      res.status(400).json({ error: "Enter a valid API key." });
      return;
    }
    invalidateModelCache(`conn:${existing.id}`);
    const encrypted = encryptSecret(incomingKey);
    const keyHint = maskApiKey(incomingKey);
    db.prepare(
      `UPDATE ai_connections
       SET label = ?, base_url = ?, default_model = ?, encrypted_key = ?, iv = ?, auth_tag = ?, key_hint = ?,
           last_tested_at = NULL, last_test_status = 'untested', last_test_error = NULL, updated_at = ?
       WHERE id = ? AND user_id = ?`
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
      req.user.id
    );
  } else if (isCustom && parsed.data.clearApiKey) {
    invalidateModelCache(`conn:${existing.id}`);
    db.prepare(
      `UPDATE ai_connections
       SET label = ?, base_url = ?, default_model = ?, encrypted_key = '', iv = '', auth_tag = '', key_hint = 'No key',
           last_tested_at = NULL, last_test_status = 'untested', last_test_error = NULL, updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(nextLabel, nextBaseUrl, nextDefaultModel, now, existing.id, req.user.id);
  } else {
    if (baseUrlChanged || defaultModelChanged) {
      invalidateModelCache(`conn:${existing.id}`);
      db.prepare(
        `UPDATE ai_connections
         SET label = ?, base_url = ?, default_model = ?,
             last_tested_at = NULL, last_test_status = 'untested', last_test_error = NULL, updated_at = ?
         WHERE id = ? AND user_id = ?`
      ).run(nextLabel, nextBaseUrl, nextDefaultModel, now, existing.id, req.user.id);
    } else {
      db.prepare(
        `UPDATE ai_connections SET label = ?, updated_at = ? WHERE id = ? AND user_id = ?`
      ).run(nextLabel, now, existing.id, req.user.id);
    }
  }
  const updated = findConnectionByIdForUser(db, existing.id, req.user.id);
  res.json({ connection: toConnectionDTO(updated) });
});
app.get("/api/connections/:id/models", requireAuth, async (req, res) => {
  const existing = findConnectionByIdForUser(db, String(req.params.id), req.user.id);
  if (!existing) {
    res.status(404).json({ error: "Connection not found." });
    return;
  }
  let apiKey;
  try {
    apiKey = resolveConnectionApiKey(existing);
  } catch {
    res.status(422).json({
      error: "Saved key cannot be decrypted after server restart because ENCRYPTION_KEY is not configured. Re-enter the API key to update it."
    });
    return;
  }
  try {
    const forceRefresh = req.query.refresh === "1";
    const result = await discoverProviderModels(existing.provider, apiKey, {
      cacheKey: `conn:${existing.id}`,
      forceRefresh,
      baseUrl: existing.base_url ?? null,
      defaultModel: existing.default_model ?? null,
      customLabel: existing.label
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : "Unable to discover models from provider."
    });
  }
});
app.post("/api/connections/:id/test", requireAuth, async (req, res) => {
  const existing = findConnectionByIdForUser(db, String(req.params.id), req.user.id);
  if (!existing) {
    res.status(404).json({ error: "Connection not found." });
    return;
  }
  let apiKey;
  try {
    apiKey = resolveConnectionApiKey(existing);
  } catch {
    const msg = "Saved key cannot be decrypted after server restart because ENCRYPTION_KEY is not configured. Re-enter the API key to update it.";
    db.prepare(
      `UPDATE ai_connections SET last_tested_at = ?, last_test_status = 'error', last_test_error = ?, updated_at = ? WHERE id = ? AND user_id = ?`
    ).run((/* @__PURE__ */ new Date()).toISOString(), msg, (/* @__PURE__ */ new Date()).toISOString(), existing.id, req.user.id);
    const updated2 = findConnectionByIdForUser(db, existing.id, req.user.id);
    res.status(422).json({ ok: false, error: msg, connection: toConnectionDTO(updated2) });
    return;
  }
  const result = await testProviderConnection(existing.provider, apiKey, {
    baseUrl: existing.base_url ?? null,
    defaultModel: existing.default_model ?? null,
    customLabel: existing.label
  });
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `UPDATE ai_connections
     SET last_tested_at = ?, last_test_status = ?, last_test_error = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`
  ).run(now, result.ok ? "ok" : "error", result.ok ? null : result.error ?? "Connection failed.", now, existing.id, req.user.id);
  const updated = findConnectionByIdForUser(db, existing.id, req.user.id);
  res.json({
    ok: result.ok,
    modelTested: result.modelTested,
    latencyMs: result.latencyMs,
    error: result.error,
    connection: toConnectionDTO(updated)
  });
});
app.delete("/api/connections/:id", requireAuth, (req, res) => {
  const existing = findConnectionByIdForUser(db, String(req.params.id), req.user.id);
  if (!existing) {
    res.status(404).json({ error: "Connection not found." });
    return;
  }
  const running = db.prepare(
    `SELECT id FROM matches WHERE user_id = ? AND status = 'running' AND (white_connection_id = ? OR black_connection_id = ?)`
  ).all(req.user.id, existing.id, existing.id);
  for (const m of running) {
    try {
      pauseMatch(m.id);
    } catch {
    }
  }
  invalidateModelCache(`conn:${existing.id}`);
  db.prepare(`DELETE FROM ai_connections WHERE id = ? AND user_id = ?`).run(
    existing.id,
    req.user.id
  );
  res.json({ ok: true });
});
app.get("/api/public/matches", (req, res) => {
  const statusFilter = typeof req.query.status === "string" ? req.query.status : void 0;
  const limitParam = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
  const rows = listPublicMatches(db, statusFilter, limitParam);
  res.json({
    matches: rows.map((r) => enrichMatchDTO(toMatchDTO(r)))
  });
});
app.get("/api/matches", requireAuth, (req, res) => {
  const rows = listUserMatches(db, req.user.id, 100);
  res.json({
    matches: rows.map((r) => enrichMatchDTO(toMatchDTO(r, req.user.id)))
  });
});
app.post("/api/matches", requireAuth, (req, res) => {
  const parsed = createMatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid match settings." });
    return;
  }
  const input = parsed.data;
  const whiteConn = findConnectionByIdForUser(db, input.whiteConnectionId, req.user.id);
  const blackConn = findConnectionByIdForUser(db, input.blackConnectionId, req.user.id);
  if (!whiteConn || !blackConn) {
    res.status(403).json({
      error: "Both White and Black AI connections must belong to your signed-in account."
    });
    return;
  }
  let whiteFbConn = null;
  if (input.whiteFallbackConnectionId || input.whiteFallbackModel) {
    if (!input.whiteFallbackConnectionId || !input.whiteFallbackModel) {
      res.status(400).json({ error: "Select both a connection and model for White fallback." });
      return;
    }
    whiteFbConn = findConnectionByIdForUser(db, input.whiteFallbackConnectionId, req.user.id);
    if (!whiteFbConn) {
      res.status(403).json({ error: "White fallback AI connection must belong to your account." });
      return;
    }
  }
  let blackFbConn = null;
  if (input.blackFallbackConnectionId || input.blackFallbackModel) {
    if (!input.blackFallbackConnectionId || !input.blackFallbackModel) {
      res.status(400).json({ error: "Select both a connection and model for Black fallback." });
      return;
    }
    blackFbConn = findConnectionByIdForUser(db, input.blackFallbackConnectionId, req.user.id);
    if (!blackFbConn) {
      res.status(403).json({ error: "Black fallback AI connection must belong to your account." });
      return;
    }
  }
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
      error: "One or more saved API keys could not be decrypted. Please re-enter them in Providers before starting a match."
    });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const id = generateId();
  const title = input.title?.trim() || `${input.whiteModel} vs ${input.blackModel}`;
  db.prepare(
    `INSERT INTO matches (
      id, user_id, title, is_public, status,
      white_connection_id, white_provider, white_model, white_label,
      white_fallback_connection_id, white_fallback_provider, white_fallback_model, white_fallback_label,
      black_connection_id, black_provider, black_model, black_label,
      black_fallback_connection_id, black_fallback_provider, black_fallback_model, black_fallback_label,
      move_delay_ms, max_plies, current_fen, pgn, turn, move_count,
      result, result_reason, error_message, error_meta_json, started_at, completed_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'w', 0, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`
  ).run(
    id,
    req.user.id,
    title,
    input.isPublic ? 1 : 0,
    whiteConn.id,
    whiteConn.provider,
    input.whiteModel,
    whiteConn.label,
    whiteFbConn?.id ?? null,
    whiteFbConn?.provider ?? null,
    whiteFbConn ? input.whiteFallbackModel : null,
    whiteFbConn?.label ?? null,
    blackConn.id,
    blackConn.provider,
    input.blackModel,
    blackConn.label,
    blackFbConn?.id ?? null,
    blackFbConn?.provider ?? null,
    blackFbConn ? input.blackFallbackModel : null,
    blackFbConn?.label ?? null,
    input.moveDelayMs,
    input.maxPlies,
    INITIAL_FEN,
    now,
    now
  );
  let matchDto = enrichMatchDTO(toMatchDTO(findMatchById(db, id), req.user.id));
  if (input.autoStart) {
    matchDto = { ...startOrResumeMatch(id), isOwner: true };
  }
  res.status(201).json({ match: matchDto, moves: [] });
});
app.get("/api/matches/:id", attachOptionalAuth, (req, res) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  const isOwner = Boolean(req.user && req.user.id === row.user_id);
  if (!row.is_public && !isOwner) {
    res.status(403).json({ error: "This match is private." });
    return;
  }
  if (row.status !== "completed" && row.status !== "aborted") {
    reconcileMatchIfGameOver(row.id);
  }
  const latestRow = findMatchById(db, row.id);
  const moves = listMatchMoves(db, latestRow.id).map(toMoveDTO);
  res.json({
    match: enrichMatchDTO(toMatchDTO(latestRow, req.user?.id)),
    moves,
    thinking: getThinkingState(latestRow.id)
  });
});
app.post("/api/matches/:id/start", requireAuth, (req, res) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  if (row.user_id !== req.user.id) {
    res.status(403).json({ error: "Only the match owner can start or resume this match." });
    return;
  }
  try {
    const match = { ...startOrResumeMatch(row.id), isOwner: true };
    res.json({ match });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Unable to start match." });
  }
});
app.post("/api/matches/:id/pause", requireAuth, (req, res) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  if (row.user_id !== req.user.id) {
    res.status(403).json({ error: "Only the match owner can pause this match." });
    return;
  }
  const match = { ...pauseMatch(row.id), isOwner: true };
  res.json({ match });
});
app.post("/api/matches/:id/abort", requireAuth, (req, res) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  if (row.user_id !== req.user.id) {
    res.status(403).json({ error: "Only the match owner can end this match." });
    return;
  }
  const match = { ...abortMatch(row.id), isOwner: true };
  res.json({ match });
});
app.patch("/api/matches/:id/players", requireAuth, (req, res) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  if (row.user_id !== req.user.id) {
    res.status(403).json({ error: "Only the match owner can switch AI providers or models." });
    return;
  }
  if (row.status === "completed" || row.status === "aborted") {
    res.status(400).json({ error: `Cannot switch models on a ${row.status} match.` });
    return;
  }
  const parsed = updateMatchPlayersSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid player update." });
    return;
  }
  const input = parsed.data;
  if (row.status === "running") {
    pauseMatch(row.id);
  }
  let nextWhiteConnId = row.white_connection_id;
  let nextWhiteProvider = row.white_provider;
  let nextWhiteLabel = row.white_label;
  let nextWhiteModel = input.whiteModel ?? row.white_model;
  if (input.whiteConnectionId) {
    const conn = findConnectionByIdForUser(db, input.whiteConnectionId, req.user.id);
    if (!conn) {
      res.status(403).json({ error: "White AI connection must belong to your account." });
      return;
    }
    try {
      resolveConnectionApiKey(conn);
    } catch {
      res.status(422).json({ error: "Selected White API key could not be decrypted. Re-save it in Providers." });
      return;
    }
    nextWhiteConnId = conn.id;
    nextWhiteProvider = conn.provider;
    nextWhiteLabel = conn.label;
  }
  let nextBlackConnId = row.black_connection_id;
  let nextBlackProvider = row.black_provider;
  let nextBlackLabel = row.black_label;
  let nextBlackModel = input.blackModel ?? row.black_model;
  if (input.blackConnectionId) {
    const conn = findConnectionByIdForUser(db, input.blackConnectionId, req.user.id);
    if (!conn) {
      res.status(403).json({ error: "Black AI connection must belong to your account." });
      return;
    }
    try {
      resolveConnectionApiKey(conn);
    } catch {
      res.status(422).json({ error: "Selected Black API key could not be decrypted. Re-save it in Providers." });
      return;
    }
    nextBlackConnId = conn.id;
    nextBlackProvider = conn.provider;
    nextBlackLabel = conn.label;
  }
  let nextWhiteFbConnId = row.white_fallback_connection_id ?? null;
  let nextWhiteFbProvider = row.white_fallback_provider ?? null;
  let nextWhiteFbModel = row.white_fallback_model ?? null;
  let nextWhiteFbLabel = row.white_fallback_label ?? null;
  if ("whiteFallbackConnectionId" in input || "whiteFallbackModel" in input) {
    if (input.whiteFallbackConnectionId === null || input.whiteFallbackModel === null) {
      nextWhiteFbConnId = null;
      nextWhiteFbProvider = null;
      nextWhiteFbModel = null;
      nextWhiteFbLabel = null;
    } else {
      const fbConnId = input.whiteFallbackConnectionId ?? nextWhiteFbConnId;
      const fbModel = input.whiteFallbackModel ?? nextWhiteFbModel;
      if (!fbConnId || !fbModel) {
        res.status(400).json({ error: "Select both a connection and model for White fallback, or clear both." });
        return;
      }
      const conn = findConnectionByIdForUser(db, fbConnId, req.user.id);
      if (!conn) {
        res.status(403).json({ error: "White fallback AI connection must belong to your account." });
        return;
      }
      try {
        resolveConnectionApiKey(conn);
      } catch {
        res.status(422).json({ error: "Selected White fallback API key could not be decrypted. Re-save it in Providers." });
        return;
      }
      nextWhiteFbConnId = conn.id;
      nextWhiteFbProvider = conn.provider;
      nextWhiteFbModel = fbModel;
      nextWhiteFbLabel = conn.label;
    }
  }
  let nextBlackFbConnId = row.black_fallback_connection_id ?? null;
  let nextBlackFbProvider = row.black_fallback_provider ?? null;
  let nextBlackFbModel = row.black_fallback_model ?? null;
  let nextBlackFbLabel = row.black_fallback_label ?? null;
  if ("blackFallbackConnectionId" in input || "blackFallbackModel" in input) {
    if (input.blackFallbackConnectionId === null || input.blackFallbackModel === null) {
      nextBlackFbConnId = null;
      nextBlackFbProvider = null;
      nextBlackFbModel = null;
      nextBlackFbLabel = null;
    } else {
      const fbConnId = input.blackFallbackConnectionId ?? nextBlackFbConnId;
      const fbModel = input.blackFallbackModel ?? nextBlackFbModel;
      if (!fbConnId || !fbModel) {
        res.status(400).json({ error: "Select both a connection and model for Black fallback, or clear both." });
        return;
      }
      const conn = findConnectionByIdForUser(db, fbConnId, req.user.id);
      if (!conn) {
        res.status(403).json({ error: "Black fallback AI connection must belong to your account." });
        return;
      }
      try {
        resolveConnectionApiKey(conn);
      } catch {
        res.status(422).json({ error: "Selected Black fallback API key could not be decrypted. Re-save it in Providers." });
        return;
      }
      nextBlackFbConnId = conn.id;
      nextBlackFbProvider = conn.provider;
      nextBlackFbModel = fbModel;
      nextBlackFbLabel = conn.label;
    }
  }
  const nextStatus = row.status === "error" ? "paused" : row.status;
  const now = (/* @__PURE__ */ new Date()).toISOString();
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
     WHERE id = ?`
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
    row.id
  );
  let updatedDto = enrichMatchDTO(toMatchDTO(findMatchById(db, row.id), req.user.id));
  broadcast(row.id, { type: "match:status", match: enrichMatchDTO(toMatchDTO(findMatchById(db, row.id))) });
  if (input.resume) {
    try {
      updatedDto = { ...startOrResumeMatch(row.id), isOwner: true };
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Saved changes, but could not resume match." });
      return;
    }
  }
  res.json({ match: updatedDto });
});
app.patch("/api/matches/:id/visibility", requireAuth, (req, res) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  if (row.user_id !== req.user.id) {
    res.status(403).json({ error: "Only the match owner can change visibility." });
    return;
  }
  const parsed = updateMatchVisibilitySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid visibility setting." });
    return;
  }
  db.prepare(`UPDATE matches SET is_public = ?, updated_at = ? WHERE id = ?`).run(
    parsed.data.isPublic ? 1 : 0,
    (/* @__PURE__ */ new Date()).toISOString(),
    row.id
  );
  const updated = findMatchById(db, row.id);
  res.json({ match: enrichMatchDTO(toMatchDTO(updated, req.user.id)) });
});
app.delete("/api/matches/:id", requireAuth, (req, res) => {
  const row = findMatchById(db, String(req.params.id));
  if (!row) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  if (row.user_id !== req.user.id) {
    res.status(403).json({ error: "Only the match owner can delete this match." });
    return;
  }
  if (row.status === "running") {
    pauseMatch(row.id);
  }
  db.prepare(`DELETE FROM matches WHERE id = ?`).run(row.id);
  res.json({ ok: true });
});
app.use("/api/*", (_req, res) => {
  res.status(404).json({ error: "API endpoint not found." });
});
var server = http.createServer(app);
var wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (request, socket, head) => {
  const reqUrl = new URL2(request.url || "/", `http://${request.headers.host || "localhost"}`);
  if (reqUrl.pathname !== "/ws") {
    socket.destroy();
    return;
  }
  const matchId = reqUrl.searchParams.get("matchId");
  if (!matchId) {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return;
  }
  const row = findMatchById(db, matchId);
  if (!row) {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  const viewer = resolveSessionFromHeaders(
    request.headers.authorization,
    request.headers.cookie
  );
  const isOwner = Boolean(viewer && viewer.id === row.user_id);
  if (!row.is_public && !isOwner) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (ws) => {
    joinMatchRoom(matchId, ws);
    if (row.status !== "completed" && row.status !== "aborted") {
      reconcileMatchIfGameOver(matchId);
    }
    const freshRow = findMatchById(db, matchId);
    if (freshRow) {
      const moves = listMatchMoves(db, matchId).map(toMoveDTO);
      const initPayload = {
        type: "match:state",
        match: enrichMatchDTO(toMatchDTO(freshRow, viewer?.id)),
        moves,
        thinking: getThinkingState(matchId)
      };
      ws.send(JSON.stringify(initPayload));
    }
    ws.on("message", (data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === "ping") {
          ws.send(JSON.stringify({ type: "pong" }));
        }
      } catch {
      }
    });
    ws.on("close", () => {
      leaveMatchRoom(matchId, ws);
    });
    ws.on("error", () => {
      leaveMatchRoom(matchId, ws);
    });
  });
});
async function mountFrontend() {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
    app.use("*", async (req, res, next) => {
      try {
        const templatePath = path2.resolve(process.cwd(), "index.html");
        const template = fs2.readFileSync(templatePath, "utf-8");
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ "Content-Type": "text/html" }).end(html);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path2.resolve(process.cwd(), "dist");
    app.use(express.static(distDir, { index: false }));
    app.get("*", (_req, res) => {
      res.sendFile(path2.join(distDir, "index.html"));
    });
  }
}
await mountFrontend();
server.listen(PORT, "0.0.0.0", () => {
  console.log(`[RookArena] Server listening on http://0.0.0.0:${PORT} (${IS_PROD ? "production" : "development"})`);
});
var shutdown = () => {
  stopAllActiveMatches();
  server.close(() => {
    process.exit(0);
  });
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
