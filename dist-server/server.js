// server.ts
import "dotenv/config";
import cookieParser from "cookie-parser";
import express from "express";
import fs3 from "node:fs";
import http from "node:http";
import path3 from "node:path";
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

// server/firebaseAdmin.ts
import { getApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import fs from "node:fs";
import path from "node:path";
var cachedApp = null;
function readFirebaseProjectId() {
  const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    const configProjectId = parsed.projectId?.trim();
    if (configProjectId && configProjectId !== "remixed-project-id") {
      return configProjectId;
    }
  }
  const envProjectId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (envProjectId) {
    return envProjectId;
  }
  throw new Error("Firebase projectId is not configured in firebase-applet-config.json.");
}
function getFirebaseAdminApp() {
  if (cachedApp) {
    return cachedApp;
  }
  if (getApps().length > 0) {
    cachedApp = getApp();
    return cachedApp;
  }
  const projectId = readFirebaseProjectId();
  cachedApp = initializeApp({ projectId });
  return cachedApp;
}
var FirebaseAuthError = class extends Error {
  constructor(message, status = 401) {
    super(message);
    this.status = status;
  }
};
async function verifyFirebaseGoogleIdToken(token) {
  if (!token || typeof token !== "string" || token.length < 20) {
    throw new FirebaseAuthError("Invalid authentication token.", 401);
  }
  let decoded;
  try {
    const auth = getAuth(getFirebaseAdminApp());
    decoded = await auth.verifyIdToken(token);
  } catch (err) {
    const code = err?.code || "";
    if (code === "auth/id-token-expired") {
      throw new FirebaseAuthError("Your Google session expired. Please sign in again.", 401);
    }
    throw new FirebaseAuthError("Invalid or unverifiable Firebase ID token.", 401);
  }
  const signInProvider = decoded.firebase?.sign_in_provider || "";
  if (signInProvider !== "google.com") {
    throw new FirebaseAuthError("Only Google Sign-In accounts are permitted.", 403);
  }
  const email = (decoded.email || "").toLowerCase().trim();
  if (!email) {
    throw new FirebaseAuthError("Google account email is missing from the ID token.", 401);
  }
  if (decoded.email_verified !== true) {
    throw new FirebaseAuthError("Google account email must be verified.", 403);
  }
  const picture = typeof decoded.picture === "string" && decoded.picture.startsWith("https://") ? decoded.picture.slice(0, 500) : null;
  const name = typeof decoded.name === "string" && decoded.name.trim() ? decoded.name.trim().slice(0, 60) : null;
  return {
    uid: decoded.uid,
    email,
    name,
    picture,
    emailVerified: true,
    signInProvider
  };
}
var secureTokenFetchOverride = null;
function readFirebaseWebApiKey() {
  const envKey = process.env.FIREBASE_API_KEY?.trim();
  if (envKey) return envKey;
  const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
  if (!fs.existsSync(configPath)) {
    throw new Error("Missing firebase-applet-config.json.");
  }
  const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const apiKey = parsed.apiKey?.trim();
  if (!apiKey) {
    throw new Error("Firebase apiKey is missing from firebase-applet-config.json.");
  }
  return apiKey;
}
async function exchangeFirebaseRefreshToken(refreshToken, expectedUid) {
  if (!refreshToken || refreshToken.length < 20) {
    throw new FirebaseAuthError("Refresh token is missing or invalid.", 401);
  }
  const apiKey = readFirebaseWebApiKey();
  const url = `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`;
  const transport = secureTokenFetchOverride ?? globalThis.fetch;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken
  });
  const res = await transport(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(15e3)
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.id_token || !payload.user_id) {
    const code = payload.error?.message || `HTTP_${res.status}`;
    throw new FirebaseAuthError(
      `Unable to refresh match authentication session (${code}).`,
      401
    );
  }
  if (payload.user_id !== expectedUid) {
    throw new FirebaseAuthError("Refreshed token UID does not match match owner.", 403);
  }
  const expiresInSec = Math.max(60, Number(payload.expires_in) || 3600);
  return {
    idToken: payload.id_token,
    refreshToken: payload.refresh_token || refreshToken,
    expiresAtMs: Date.now() + expiresInSec * 1e3,
    uid: payload.user_id
  };
}

// server/firestoreRepo.ts
import fs2 from "node:fs";
import path2 from "node:path";

// server/crypto.ts
import crypto from "node:crypto";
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
function generateId() {
  return crypto.randomUUID();
}

// server/firestoreRepo.ts
var FirestoreRepoError = class extends Error {
  constructor(message, httpStatus, code) {
    super(message);
    this.name = "FirestoreRepoError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
};
var cachedConfig = null;
var fetchOverride = null;
function getTransport() {
  return fetchOverride ?? globalThis.fetch;
}
function getFirestoreConfig() {
  if (cachedConfig) return cachedConfig;
  let projectId = "";
  let databaseId = "";
  const configPath = path2.resolve(process.cwd(), "firebase-applet-config.json");
  if (fs2.existsSync(configPath)) {
    const parsed = JSON.parse(fs2.readFileSync(configPath, "utf8"));
    const configProjectId = parsed.projectId?.trim() || "";
    if (configProjectId && configProjectId !== "remixed-project-id") {
      projectId = configProjectId;
      databaseId = parsed.firestoreDatabaseId?.trim() || "";
    }
  }
  projectId = projectId || process.env.FIREBASE_PROJECT_ID?.trim() || "";
  databaseId = databaseId || process.env.FIRESTORE_DATABASE_ID?.trim() || "";
  if (!projectId || projectId === "remixed-project-id") {
    throw new Error("Firebase projectId is not configured in firebase-applet-config.json.");
  }
  const effectiveDbId = databaseId || "(default)";
  const dbRoot = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(effectiveDbId)}`;
  cachedConfig = {
    projectId,
    databaseId: effectiveDbId,
    documentsBase: `${dbRoot}/documents`,
    commitUrl: `${dbRoot}/documents:commit`,
    queryUrl: `${dbRoot}/documents:runQuery`
  };
  return cachedConfig;
}
function isFirestoreConfigured() {
  try {
    getFirestoreConfig();
    return true;
  } catch {
    return false;
  }
}
function plyDocId(ply) {
  return String(ply).padStart(4, "0");
}
function toFsValue(value) {
  if (value === null || value === void 0) {
    return { nullValue: null };
  }
  if (typeof value === "boolean") {
    return { booleanValue: value };
  }
  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === "string") {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toFsValue) } };
  }
  if (typeof value === "object") {
    const obj = value;
    if (typeof obj.__fsTimestamp === "string") {
      return { timestampValue: obj.__fsTimestamp };
    }
    const fields = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== void 0) {
        fields[k] = toFsValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}
function fsTimestamp(isoString) {
  if (!isoString) return null;
  return { __fsTimestamp: isoString };
}
function fromFsValue(value) {
  if (!value) return null;
  if ("nullValue" in value) return null;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("timestampValue" in value) return value.timestampValue ?? null;
  if ("stringValue" in value) return value.stringValue ?? "";
  if ("arrayValue" in value) {
    return (value.arrayValue?.values ?? []).map(fromFsValue);
  }
  if ("mapValue" in value) {
    const out = {};
    for (const [k, v] of Object.entries(value.mapValue?.fields ?? {})) {
      out[k] = fromFsValue(v);
    }
    return out;
  }
  return null;
}
function fromFsDoc(doc) {
  const out = {};
  for (const [k, v] of Object.entries(doc.fields ?? {})) {
    out[k] = fromFsValue(v);
  }
  return out;
}
function toFsFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== void 0) {
      fields[k] = toFsValue(v);
    }
  }
  return fields;
}
function docResourceName(relativePath) {
  const cfg = getFirestoreConfig();
  return `projects/${cfg.projectId}/databases/${cfg.databaseId}/documents/${relativePath}`;
}
function buildHeaders(idToken) {
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json"
  };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }
  return headers;
}
async function parseErrorResponse(res) {
  const body = await res.json().catch(() => ({}));
  const message = body.error?.message || `Firestore request failed (HTTP ${res.status}).`;
  const code = body.error?.status || String(res.status);
  return new FirestoreRepoError(message, res.status, code);
}
async function fsGetDoc(relativePath, idToken) {
  const cfg = getFirestoreConfig();
  const url = `${cfg.documentsBase}/${relativePath}`;
  const res = await getTransport()(url, {
    method: "GET",
    headers: buildHeaders(idToken),
    signal: AbortSignal.timeout(15e3)
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const doc = await res.json();
  return {
    data: fromFsDoc(doc),
    updateTime: doc.updateTime || ""
  };
}
async function fsListCollection(collectionPath, idToken, pageSize = 300) {
  const cfg = getFirestoreConfig();
  const results = [];
  let pageToken;
  for (let page = 0; page < 5; page++) {
    const params = new URLSearchParams({ pageSize: String(Math.min(300, pageSize)) });
    if (pageToken) params.set("pageToken", pageToken);
    const url = `${cfg.documentsBase}/${collectionPath}?${params.toString()}`;
    const res = await getTransport()(url, {
      method: "GET",
      headers: buildHeaders(idToken),
      signal: AbortSignal.timeout(15e3)
    });
    if (res.status === 404) {
      return [];
    }
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    const payload = await res.json();
    for (const doc of payload.documents ?? []) {
      results.push({
        data: fromFsDoc(doc),
        updateTime: doc.updateTime || "",
        name: doc.name
      });
    }
    if (!payload.nextPageToken || results.length >= pageSize) {
      break;
    }
    pageToken = payload.nextPageToken;
  }
  return results;
}
async function fsRunEqualityQuery(collectionId, fieldPath, value, idToken, limit = 100, parentPath) {
  const cfg = getFirestoreConfig();
  const queryUrl = parentPath ? `${cfg.documentsBase}/${parentPath}:runQuery` : cfg.queryUrl;
  const body = {
    structuredQuery: {
      from: [{ collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath },
          op: "EQUAL",
          value: toFsValue(value)
        }
      },
      limit
    }
  };
  const res = await getTransport()(queryUrl, {
    method: "POST",
    headers: buildHeaders(idToken),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15e3)
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const rows = await res.json();
  const out = [];
  for (const row of rows) {
    if (row.document) {
      out.push({
        data: fromFsDoc(row.document),
        updateTime: row.document.updateTime || "",
        name: row.document.name
      });
    }
  }
  return out;
}
async function fsCommit(writes, idToken) {
  const cfg = getFirestoreConfig();
  const res = await getTransport()(cfg.commitUrl, {
    method: "POST",
    headers: buildHeaders(idToken),
    body: JSON.stringify({ writes }),
    signal: AbortSignal.timeout(15e3)
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const data = await res.json();
  return {
    commitTime: data.commitTime || (/* @__PURE__ */ new Date()).toISOString(),
    writeResults: data.writeResults || []
  };
}
function toUserDTO(doc) {
  return {
    id: doc.uid,
    uid: doc.uid,
    email: doc.email,
    displayName: doc.displayName,
    photoURL: doc.photoURL || null,
    createdAt: doc.createdAt,
    lastLoginAt: doc.lastLoginAt,
    updatedAt: doc.lastLoginAt || doc.createdAt
  };
}
function resolveConnectionApiKey(doc) {
  if (!doc.encryptedKey && !doc.iv && !doc.authTag) {
    if (doc.provider === "custom") {
      return "";
    }
    throw new Error("Stored API key is missing.");
  }
  return decryptSecret(doc.encryptedKey, doc.iv, doc.authTag);
}
function toConnectionDTO(doc) {
  const hasApiKey = Boolean(doc.encryptedKey && doc.iv && doc.authTag);
  return {
    id: doc.id,
    provider: doc.provider,
    label: doc.label,
    keyHint: hasApiKey ? doc.keyHint : "No key",
    hasApiKey,
    baseUrl: doc.baseUrl ?? null,
    defaultModel: doc.defaultModel ?? null,
    lastTestedAt: doc.lastTestedAt ?? null,
    lastTestStatus: doc.lastTestStatus,
    lastTestError: doc.lastTestError ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt
  };
}
function toMatchDTO(doc, requesterUserId) {
  return {
    id: doc.id,
    userId: doc.userId,
    ownerName: doc.ownerName || "Arena Host",
    title: doc.title,
    isPublic: Boolean(doc.isPublic),
    status: doc.status,
    whiteConnectionId: doc.whiteConnectionId ?? null,
    whiteProvider: doc.whiteProvider,
    whiteModel: doc.whiteModel,
    whiteLabel: doc.whiteLabel,
    whiteFallbackConnectionId: doc.whiteFallbackConnectionId ?? null,
    whiteFallbackProvider: doc.whiteFallbackProvider ?? null,
    whiteFallbackModel: doc.whiteFallbackModel ?? null,
    whiteFallbackLabel: doc.whiteFallbackLabel ?? null,
    blackConnectionId: doc.blackConnectionId ?? null,
    blackProvider: doc.blackProvider,
    blackModel: doc.blackModel,
    blackLabel: doc.blackLabel,
    blackFallbackConnectionId: doc.blackFallbackConnectionId ?? null,
    blackFallbackProvider: doc.blackFallbackProvider ?? null,
    blackFallbackModel: doc.blackFallbackModel ?? null,
    blackFallbackLabel: doc.blackFallbackLabel ?? null,
    moveDelayMs: doc.moveDelayMs,
    maxPlies: doc.maxPlies,
    currentFen: doc.currentFen,
    pgn: doc.pgn,
    turn: doc.turn,
    moveCount: doc.moveCount,
    result: doc.result ?? null,
    resultReason: doc.resultReason ?? null,
    errorMessage: doc.errorMessage ?? null,
    errorMeta: doc.errorMeta ?? null,
    startedAt: doc.startedAt ?? null,
    completedAt: doc.completedAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    isOwner: Boolean(requesterUserId && requesterUserId === doc.userId)
  };
}
function toMoveDTO(doc) {
  return {
    id: doc.id,
    matchId: doc.matchId,
    ply: doc.ply,
    color: doc.color,
    san: doc.san,
    uci: doc.uci,
    fromSq: doc.fromSq,
    toSq: doc.toSq,
    promotion: doc.promotion ?? null,
    fenAfter: doc.fenAfter,
    provider: doc.provider,
    model: doc.model,
    latencyMs: doc.latencyMs,
    attempts: doc.attempts,
    rationale: doc.rationale ?? null,
    createdAt: doc.createdAt
  };
}
async function getUserProfile(uid, idToken) {
  const res = await fsGetDoc(`users/${encodeURIComponent(uid)}`, idToken);
  return res ? res.data : null;
}
async function ensureUserProfileDoc(profile, idToken) {
  const cleanEmail = profile.email.trim().slice(0, 160);
  const fallbackName = cleanEmail.split("@")[0]?.slice(0, 60) || "Arena User";
  const safeFallback = fallbackName.length >= 2 ? fallbackName : `${fallbackName} Player`;
  const cleanDisplayName = profile.displayName && profile.displayName.trim().length >= 2 ? profile.displayName.trim().slice(0, 60) : safeFallback;
  const cleanPhoto = typeof profile.photoURL === "string" && profile.photoURL.startsWith("https://") ? profile.photoURL.slice(0, 500) : "";
  const existing = await getUserProfile(profile.uid, idToken);
  if (!existing) {
    const resourceName = docResourceName(`users/${profile.uid}`);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    await fsCommit(
      [
        {
          update: {
            name: resourceName,
            fields: toFsFields({
              uid: profile.uid,
              displayName: cleanDisplayName,
              email: cleanEmail,
              photoURL: cleanPhoto
            })
          },
          updateTransforms: [
            { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
            { fieldPath: "lastLoginAt", setToServerValue: "REQUEST_TIME" }
          ],
          currentDocument: { exists: false }
        }
      ],
      idToken
    );
    return {
      uid: profile.uid,
      email: cleanEmail,
      displayName: cleanDisplayName,
      photoURL: cleanPhoto,
      createdAt: nowIso,
      lastLoginAt: nowIso
    };
  }
  const nextName = profile.syncDisplayName && profile.displayName && profile.displayName.trim().length >= 2 ? profile.displayName.trim().slice(0, 60) : existing.displayName;
  const nextPhoto = profile.photoURL !== void 0 ? cleanPhoto : existing.photoURL || "";
  const nameChanged = nextName !== existing.displayName;
  const photoChanged = nextPhoto !== (existing.photoURL || "");
  if (nameChanged) {
    await updateUserDisplayNameDoc(profile.uid, nextName, idToken);
  }
  if (photoChanged) {
    await fsCommit(
      [
        {
          update: {
            name: docResourceName(`users/${profile.uid}`),
            fields: toFsFields({ photoURL: nextPhoto })
          },
          updateMask: { fieldPaths: ["photoURL"] },
          updateTransforms: [{ fieldPath: "lastLoginAt", setToServerValue: "REQUEST_TIME" }],
          currentDocument: { exists: true }
        }
      ],
      idToken
    );
  }
  return {
    ...existing,
    displayName: nextName,
    photoURL: nextPhoto
  };
}
async function updateUserDisplayNameDoc(uid, displayName, idToken) {
  const cleanName = displayName.trim().slice(0, 60);
  await fsCommit(
    [
      {
        update: {
          name: docResourceName(`users/${uid}`),
          fields: toFsFields({ displayName: cleanName })
        },
        updateMask: { fieldPaths: ["displayName"] },
        currentDocument: { exists: true }
      }
    ],
    idToken
  );
  const updated = await getUserProfile(uid, idToken);
  if (!updated) {
    throw new FirestoreRepoError("User profile not found after update.", 404, "NOT_FOUND");
  }
  return updated;
}
async function syncOwnerNameAcrossMatches(uid, ownerName, idToken) {
  const cleanName = ownerName.trim().slice(0, 60);
  const matches = await listUserMatches(uid, idToken, 100);
  const stale = matches.filter((m) => m.ownerName !== cleanName);
  if (stale.length === 0) return;
  for (let i = 0; i < stale.length; i += 200) {
    const chunk = stale.slice(i, i + 200);
    await fsCommit(
      chunk.map((m) => ({
        update: {
          name: docResourceName(`matches/${m.id}`),
          fields: toFsFields({ ownerName: cleanName })
        },
        updateMask: { fieldPaths: ["ownerName"] },
        updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
        currentDocument: { exists: true }
      })),
      idToken
    );
  }
}
async function listUserConnections(uid, idToken) {
  const items = await fsRunEqualityQuery(
    "connections",
    "userId",
    uid,
    idToken,
    200,
    `users/${encodeURIComponent(uid)}`
  );
  return items.map((item) => item.data).sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
}
async function findConnectionByIdForUser(uid, connectionId, idToken) {
  const res = await fsGetDoc(
    `users/${encodeURIComponent(uid)}/connections/${encodeURIComponent(connectionId)}`,
    idToken
  );
  if (!res || res.data.userId !== uid) return null;
  return res.data;
}
async function createConnectionDoc(uid, input, idToken) {
  const id = input.id || generateId();
  const payload = {
    id,
    userId: uid,
    provider: input.provider,
    label: input.label,
    baseUrl: input.baseUrl ?? null,
    defaultModel: input.defaultModel ?? null,
    encryptedKey: input.encryptedKey,
    iv: input.iv,
    authTag: input.authTag,
    keyHint: input.keyHint,
    lastTestedAt: null,
    lastTestStatus: "untested",
    lastTestError: null
  };
  await fsCommit(
    [
      {
        update: {
          name: docResourceName(`users/${uid}/connections/${id}`),
          fields: toFsFields(payload)
        },
        updateTransforms: [
          { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
          { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
        ],
        currentDocument: { exists: false }
      }
    ],
    idToken
  );
  return await findConnectionByIdForUser(uid, id, idToken);
}
async function updateConnectionDoc(uid, connectionId, patch, idToken) {
  const fieldsToUpdate = {};
  const fieldPaths = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v !== void 0) {
      fieldsToUpdate[k] = k === "lastTestedAt" ? fsTimestamp(v) : v;
      fieldPaths.push(k);
    }
  }
  await fsCommit(
    [
      {
        update: {
          name: docResourceName(`users/${uid}/connections/${connectionId}`),
          fields: toFsFields(fieldsToUpdate)
        },
        updateMask: { fieldPaths },
        updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
        currentDocument: { exists: true }
      }
    ],
    idToken
  );
  const updated = await findConnectionByIdForUser(uid, connectionId, idToken);
  if (!updated) {
    throw new FirestoreRepoError("Connection not found after update.", 404, "NOT_FOUND");
  }
  return updated;
}
async function deleteConnectionDoc(uid, connectionId, idToken) {
  await fsCommit(
    [
      {
        delete: docResourceName(`users/${uid}/connections/${connectionId}`)
      }
    ],
    idToken
  );
}
async function findMatchById(matchId, idToken) {
  const res = await fsGetDoc(`matches/${encodeURIComponent(matchId)}`, idToken);
  if (!res) return null;
  return { doc: res.data, updateTime: res.updateTime };
}
async function listUserMatches(uid, idToken, limit = 100) {
  const items = await fsRunEqualityQuery("matches", "userId", uid, idToken, limit);
  return items.map((item) => item.data).sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}
async function listPublicMatches(statusFilter, limit = 50) {
  const items = await fsRunEqualityQuery("matches", "isPublic", true, null, 100);
  let matches = items.map((item) => item.data);
  if (statusFilter === "live") {
    matches = matches.filter((m) => ["running", "paused", "waiting"].includes(m.status));
    const rank = (s) => s === "running" ? 0 : s === "paused" ? 1 : 2;
    matches.sort((a, b) => {
      const diff = rank(a.status) - rank(b.status);
      return diff !== 0 ? diff : (b.updatedAt || "").localeCompare(a.updatedAt || "");
    });
  } else if (statusFilter === "completed") {
    matches = matches.filter((m) => ["completed", "aborted"].includes(m.status));
    matches.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  } else {
    const rank = (s) => s === "running" ? 0 : s === "waiting" ? 1 : s === "paused" ? 2 : 3;
    matches.sort((a, b) => {
      const diff = rank(a.status) - rank(b.status);
      return diff !== 0 ? diff : (b.updatedAt || "").localeCompare(a.updatedAt || "");
    });
  }
  return matches.slice(0, limit);
}
async function createMatchDoc(input, idToken) {
  const payload = {
    ...input,
    startedAt: fsTimestamp(input.startedAt),
    completedAt: fsTimestamp(input.completedAt)
  };
  await fsCommit(
    [
      {
        update: {
          name: docResourceName(`matches/${input.id}`),
          fields: toFsFields(payload)
        },
        updateTransforms: [
          { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
          { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
        ],
        currentDocument: { exists: false }
      }
    ],
    idToken
  );
  const created = await findMatchById(input.id, idToken);
  if (!created) {
    throw new FirestoreRepoError("Match not found after creation.", 500, "INTERNAL");
  }
  return created;
}
async function updateMatchFields(matchId, patch, idToken, options) {
  const fieldsToUpdate = {};
  const fieldPaths = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v !== void 0) {
      if (k === "startedAt" || k === "completedAt") {
        fieldsToUpdate[k] = fsTimestamp(v);
      } else {
        fieldsToUpdate[k] = v;
      }
      fieldPaths.push(k);
    }
  }
  await fsCommit(
    [
      {
        update: {
          name: docResourceName(`matches/${matchId}`),
          fields: toFsFields(fieldsToUpdate)
        },
        updateMask: { fieldPaths },
        updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
        currentDocument: options?.expectedUpdateTime ? { exists: true, updateTime: options.expectedUpdateTime } : { exists: true }
      }
    ],
    idToken
  );
  const updated = await findMatchById(matchId, idToken);
  if (!updated) {
    throw new FirestoreRepoError("Match not found after update.", 404, "NOT_FOUND");
  }
  return updated;
}
async function clearDeletedConnectionReferences(uid, connectionId, idToken) {
  const matches = await listUserMatches(uid, idToken, 100);
  const writes = [];
  for (const m of matches) {
    const patch = {};
    const paths = [];
    if (m.whiteConnectionId === connectionId) {
      patch.whiteConnectionId = null;
      paths.push("whiteConnectionId");
    }
    if (m.blackConnectionId === connectionId) {
      patch.blackConnectionId = null;
      paths.push("blackConnectionId");
    }
    if (paths.length === 1) {
      writes.push({
        update: {
          name: docResourceName(`matches/${m.id}`),
          fields: toFsFields(patch)
        },
        updateMask: { fieldPaths: paths },
        updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
        currentDocument: { exists: true }
      });
    } else if (paths.length === 2) {
      writes.push({
        update: {
          name: docResourceName(`matches/${m.id}`),
          fields: toFsFields({ whiteConnectionId: null })
        },
        updateMask: { fieldPaths: ["whiteConnectionId"] },
        updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
        currentDocument: { exists: true }
      });
      writes.push({
        update: {
          name: docResourceName(`matches/${m.id}`),
          fields: toFsFields({ blackConnectionId: null })
        },
        updateMask: { fieldPaths: ["blackConnectionId"] },
        updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
        currentDocument: { exists: true }
      });
    }
  }
  for (let i = 0; i < writes.length; i += 200) {
    await fsCommit(writes.slice(i, i + 200), idToken);
  }
}
async function listMatchMoves(matchId, idToken) {
  const items = await fsListCollection(
    `matches/${encodeURIComponent(matchId)}/moves`,
    idToken,
    310
  );
  return items.map((item) => item.data).sort((a, b) => a.ply - b.ply);
}
async function commitMoveAndMatchAtomically(params) {
  const moveKey = plyDocId(params.move.ply);
  const movePath = `matches/${params.matchId}/moves/${moveKey}`;
  const matchPath = `matches/${params.matchId}`;
  const matchTransforms = [
    { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
  ];
  const matchFields = {
    currentFen: params.matchUpdate.currentFen,
    pgn: params.matchUpdate.pgn,
    turn: params.matchUpdate.turn,
    moveCount: params.matchUpdate.moveCount,
    status: params.matchUpdate.status,
    result: params.matchUpdate.result,
    resultReason: params.matchUpdate.resultReason,
    errorMessage: null,
    errorMeta: null
  };
  const matchFieldPaths = Object.keys(matchFields);
  if (params.matchUpdate.completedAt !== null) {
    matchTransforms.push({ fieldPath: "completedAt", setToServerValue: "REQUEST_TIME" });
  } else {
    matchFields.completedAt = null;
    matchFieldPaths.push("completedAt");
  }
  const commitRes = await fsCommit(
    [
      {
        update: {
          name: docResourceName(movePath),
          fields: toFsFields(params.move)
        },
        updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }],
        // Guarantees the same ply can never be inserted twice even across concurrent runners.
        currentDocument: { exists: false }
      },
      {
        update: {
          name: docResourceName(matchPath),
          fields: toFsFields(matchFields)
        },
        updateMask: { fieldPaths: matchFieldPaths },
        updateTransforms: matchTransforms,
        // Optimistic concurrency guard: rejects stale board writes immediately.
        currentDocument: params.expectedMatchUpdateTime ? { exists: true, updateTime: params.expectedMatchUpdateTime } : { exists: true }
      }
    ],
    params.idToken
  );
  const updatedMatch = await findMatchById(params.matchId, params.idToken);
  if (!updatedMatch) {
    throw new FirestoreRepoError("Match disappeared after move commit.", 500, "INTERNAL");
  }
  const committedMove = {
    ...params.move,
    createdAt: commitRes.commitTime
  };
  return { match: updatedMatch, move: committedMove };
}
async function deleteMatchWithMoves(matchId, idToken) {
  const moves = await listMatchMoves(matchId, idToken);
  const deleteWrites = moves.map((m) => ({
    delete: docResourceName(`matches/${matchId}/moves/${plyDocId(m.ply)}`)
  }));
  for (let i = 0; i < deleteWrites.length; i += 200) {
    await fsCommit(deleteWrites.slice(i, i + 200), idToken);
  }
  await fsCommit(
    [
      {
        delete: docResourceName(`matches/${matchId}`)
      }
    ],
    idToken
  );
}
async function deleteAllUserData(uid, idToken) {
  const matches = await listUserMatches(uid, idToken, 200);
  for (const m of matches) {
    await deleteMatchWithMoves(m.id, idToken);
  }
  const connections = await listUserConnections(uid, idToken);
  const connDeletes = connections.map((c) => ({
    delete: docResourceName(`users/${uid}/connections/${c.id}`)
  }));
  for (let i = 0; i < connDeletes.length; i += 200) {
    await fsCommit(connDeletes.slice(i, i + 200), idToken);
  }
  await fsCommit(
    [
      {
        delete: docResourceName(`users/${uid}`)
      }
    ],
    idToken
  );
}

// server/auth.ts
var SESSION_COOKIE_NAME = "rookarena_session";
var SESSION_COOKIE_MAX_AGE_MS = 1e3 * 60 * 55;
function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = req.get("x-forwarded-proto");
  if (proto && proto.split(",")[0].trim() === "https") return true;
  return false;
}
function setIdTokenCookie(req, res, idToken) {
  const secure = isSecureRequest(req);
  res.cookie(SESSION_COOKIE_NAME, idToken, {
    httpOnly: true,
    secure,
    sameSite: secure ? "none" : "lax",
    partitioned: secure,
    maxAge: SESSION_COOKIE_MAX_AGE_MS,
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
function extractBearerOrCookieToken(req) {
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
function fallbackUserFromClaims(decoded) {
  const fallbackName = decoded.email.split("@")[0]?.slice(0, 60) || "Arena User";
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  return {
    id: decoded.uid,
    uid: decoded.uid,
    email: decoded.email,
    displayName: decoded.name || (fallbackName.length >= 2 ? fallbackName : `${fallbackName} Player`),
    photoURL: decoded.picture ?? null,
    createdAt: nowIso,
    lastLoginAt: nowIso,
    updatedAt: nowIso
  };
}
async function resolveSessionFromHeaders(authHeader, cookieHeader) {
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
  try {
    const decoded = await verifyFirebaseGoogleIdToken(token);
    const doc = await getUserProfile(decoded.uid, token);
    return {
      user: doc ? toUserDTO(doc) : fallbackUserFromClaims(decoded),
      idToken: token
    };
  } catch {
    return null;
  }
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
async function attachOptionalAuth(req, _res, next) {
  const { token } = extractBearerOrCookieToken(req);
  if (!token) {
    next();
    return;
  }
  try {
    const decoded = await verifyFirebaseGoogleIdToken(token);
    const doc = await ensureUserProfileDoc(
      {
        uid: decoded.uid,
        email: decoded.email,
        displayName: decoded.name || void 0,
        photoURL: decoded.picture
      },
      token
    );
    req.firebaseUser = decoded;
    req.user = toUserDTO(doc);
    req.idToken = token;
  } catch {
  }
  next();
}
async function requireAuth(req, res, next) {
  const { token, viaCookie } = extractBearerOrCookieToken(req);
  if (!token) {
    res.status(401).json({ error: "Authentication required. Please continue with Google." });
    return;
  }
  if (viaCookie && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    if (!isSameOrigin(req) && !req.get("x-requested-with")) {
      res.status(403).json({ error: "Cross-origin request blocked." });
      return;
    }
  }
  try {
    const decoded = await verifyFirebaseGoogleIdToken(token);
    const doc = await ensureUserProfileDoc(
      {
        uid: decoded.uid,
        email: decoded.email,
        displayName: decoded.name || void 0,
        photoURL: decoded.picture
      },
      token
    );
    req.firebaseUser = decoded;
    req.user = toUserDTO(doc);
    req.idToken = token;
    next();
  } catch (err) {
    if (err instanceof FirebaseAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof FirestoreRepoError) {
      const status = err.httpStatus === 401 ? 401 : err.httpStatus === 403 ? 403 : 502;
      res.status(status).json({ error: err.message });
      return;
    }
    res.status(401).json({ error: "Authentication verification failed. Please sign in with Google again." });
  }
}
function revokeCurrentSession(req, res) {
  clearSessionCookie(req, res);
}
var authAttempts = /* @__PURE__ */ new Map();
function rateLimitAuth(req, res, next) {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const windowMs = 6e4;
  const maxRequests = 40;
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
var TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1e3;
var runners = /* @__PURE__ */ new Map();
var startingLocks = /* @__PURE__ */ new Set();
var rooms = /* @__PURE__ */ new Map();
function getSpectatorCount(matchId) {
  return rooms.get(matchId)?.size ?? 0;
}
function getThinkingState(matchId) {
  return runners.get(matchId)?.thinking ?? null;
}
function hasActiveRunner(matchId) {
  const runner = runners.get(matchId);
  return Boolean(runner && !runner.paused && !runner.aborted);
}
function getJwtExpiryMs(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return Date.now() + 50 * 60 * 1e3;
    const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
    const payload = JSON.parse(payloadJson);
    if (typeof payload.exp === "number" && Number.isFinite(payload.exp)) {
      return payload.exp * 1e3;
    }
  } catch {
  }
  return Date.now() + 50 * 60 * 1e3;
}
function wipeRunnerTokens(runner) {
  runner.refreshToken = null;
}
function updateOwnerTokenForRunners(uid, idToken, refreshToken) {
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
function clearOwnerRefreshTokens(uid) {
  if (!uid) return;
  for (const runner of runners.values()) {
    if (runner.ownerUid === uid) {
      wipeRunnerTokens(runner);
    }
  }
}
function isUnauthenticatedError(err) {
  return err instanceof FirestoreRepoError && (err.httpStatus === 401 || err.code === "UNAUTHENTICATED");
}
async function ensureFreshRunnerToken(runner, forceRefresh = false) {
  const needsRefresh = forceRefresh || runner.idTokenExpiresAtMs - Date.now() <= TOKEN_REFRESH_BUFFER_MS;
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
async function withRunnerAuth(runner, op) {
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
    spectatorCount: getSpectatorCount(match.id),
    runnerActive: hasActiveRunner(match.id)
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
function rebuildChessForMatch(matchDoc, moveDocs) {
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
      chess.load(mv.fenAfter);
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
async function updateMatchStatusInDb(matchId, fields, idToken, expectedUpdateTime) {
  const patch = {
    status: fields.status,
    errorMessage: fields.errorMessage ?? null,
    errorMeta: fields.errorMeta ?? null
  };
  if (fields.result !== void 0) patch.result = fields.result;
  if (fields.resultReason !== void 0) patch.resultReason = fields.resultReason;
  if (fields.startedAt !== void 0) patch.startedAt = fields.startedAt;
  if (fields.completedAt !== void 0) patch.completedAt = fields.completedAt;
  const updated = await updateMatchFields(matchId, patch, idToken, {
    expectedUpdateTime
  });
  return enrichMatchDTO(toMatchDTO(updated.doc));
}
async function reconcileMatchIfGameOver(matchId, idToken) {
  const existing = await findMatchById(matchId, idToken);
  if (!existing || existing.doc.status === "completed" || existing.doc.status === "aborted") {
    return null;
  }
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
      status: "completed",
      result: gameEnd.result,
      resultReason: gameEnd.reason,
      completedAt: existing.doc.completedAt ?? (/* @__PURE__ */ new Date()).toISOString(),
      errorMessage: null,
      errorMeta: null
    },
    idToken,
    existing.updateTime
  );
  broadcast(matchId, { type: "match:thinking", thinking: null });
  broadcast(matchId, { type: "match:status", match: done });
  return done;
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
    quotaLimit: apiError.quotaLimit ?? null,
    retryAfterMs: typeof apiError.retryAfterMs === "number" && Number.isFinite(apiError.retryAfterMs) ? Math.max(0, Math.round(apiError.retryAfterMs)) : null,
    retryAt: apiError.retryAt ?? null,
    isDailyQuota: Boolean(apiError.isDailyQuota)
  };
  return { error: apiError, meta };
}
async function promoteFallbackForSide(matchDoc, color, runner, expectedUpdateTime) {
  const isWhite = color === "w";
  const currentConnId = isWhite ? matchDoc.whiteConnectionId : matchDoc.blackConnectionId;
  const currentProvider = isWhite ? matchDoc.whiteProvider : matchDoc.blackProvider;
  const currentModel = isWhite ? matchDoc.whiteModel : matchDoc.blackModel;
  const fbConnId = isWhite ? matchDoc.whiteFallbackConnectionId : matchDoc.blackFallbackConnectionId;
  const fbProvider = isWhite ? matchDoc.whiteFallbackProvider : matchDoc.blackFallbackProvider;
  const fbModel = isWhite ? matchDoc.whiteFallbackModel : matchDoc.blackFallbackModel;
  if (!fbConnId || !fbModel) {
    return { promoted: false, reason: "No fallback configured." };
  }
  if (fbConnId === currentConnId && fbModel === currentModel) {
    return { promoted: false, reason: "Fallback matches the active model." };
  }
  const fbConn = await withRunnerAuth(
    runner,
    (tok) => findConnectionByIdForUser(matchDoc.userId, fbConnId, tok)
  );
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
  const patch = isWhite ? {
    whiteConnectionId: fbConn.id,
    whiteProvider: fbConn.provider,
    whiteModel: fbModel,
    whiteLabel: fbConn.label,
    whiteFallbackConnectionId: null,
    whiteFallbackProvider: null,
    whiteFallbackModel: null,
    whiteFallbackLabel: null,
    errorMessage: null,
    errorMeta: null
  } : {
    blackConnectionId: fbConn.id,
    blackProvider: fbConn.provider,
    blackModel: fbModel,
    blackLabel: fbConn.label,
    blackFallbackConnectionId: null,
    blackFallbackProvider: null,
    blackFallbackModel: null,
    blackFallbackLabel: null,
    errorMessage: null,
    errorMeta: null
  };
  const updated = await withRunnerAuth(
    runner,
    (tok) => updateMatchFields(matchDoc.id, patch, tok, { expectedUpdateTime })
  );
  return {
    promoted: true,
    fromProvider: currentProvider,
    fromModel: currentModel,
    toProvider: fbProvider ?? fbConn.provider,
    toModel: fbModel,
    updatedMatch: enrichMatchDTO(toMatchDTO(updated.doc))
  };
}
async function startOrResumeMatch(matchId, idToken, refreshToken) {
  if (startingLocks.has(matchId)) {
    const current = await findMatchById(matchId, idToken);
    if (!current) throw new Error("Match not found.");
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
    if (!current) throw new Error("Match not found.");
    return enrichMatchDTO(toMatchDTO(current.doc));
  }
  startingLocks.add(matchId);
  try {
    const found = await findMatchById(matchId, idToken);
    if (!found) throw new Error("Match not found.");
    const doc = found.doc;
    if (doc.status === "completed" || doc.status === "aborted") {
      throw new Error(`Match is already ${doc.status} and cannot be resumed.`);
    }
    const finalized = await reconcileMatchIfGameOver(matchId, idToken);
    if (finalized) {
      return finalized;
    }
    if (!doc.whiteConnectionId || !doc.blackConnectionId) {
      throw new Error("Both AI provider connections must still exist to run this match.");
    }
    const existingRunner = runners.get(matchId);
    if (existingRunner && existingRunner.promise && !existingRunner.paused && !existingRunner.aborted) {
      existingRunner.idToken = idToken;
      existingRunner.idTokenExpiresAtMs = getJwtExpiryMs(idToken);
      if (refreshToken && refreshToken.length >= 20) {
        existingRunner.refreshToken = refreshToken;
      }
      return enrichMatchDTO(toMatchDTO(doc));
    }
    const runner = {
      ownerUid: doc.userId,
      idToken,
      idTokenExpiresAtMs: getJwtExpiryMs(idToken),
      refreshToken: refreshToken && refreshToken.length >= 20 ? refreshToken : null,
      paused: false,
      aborted: false,
      inFlight: false,
      thinking: null,
      promise: null
    };
    runners.set(matchId, runner);
    const startedAt = doc.startedAt || (/* @__PURE__ */ new Date()).toISOString();
    let updated;
    try {
      updated = await updateMatchStatusInDb(
        matchId,
        {
          status: "running",
          errorMessage: null,
          errorMeta: null,
          startedAt
        },
        idToken,
        found.updateTime
      );
    } catch (err) {
      wipeRunnerTokens(runner);
      if (runners.get(matchId) === runner) {
        runners.delete(matchId);
      }
      throw err;
    }
    broadcast(matchId, { type: "match:status", match: updated });
    runner.promise = runMatchLoop(matchId, runner).catch((err) => {
      if (isUnauthenticatedError(err)) {
        broadcast(matchId, {
          type: "match:error",
          message: "Your match session could not be refreshed automatically. Your latest move is safely saved in Cloud Firestore \u2014 reopen the match and click Resume Match.",
          errorMeta: null,
          match: { ...updated, runnerActive: false }
        });
      }
    }).finally(() => {
      runner.inFlight = false;
      runner.thinking = null;
      wipeRunnerTokens(runner);
      if (runners.get(matchId) === runner) {
        broadcast(matchId, { type: "match:thinking", thinking: null });
        runners.delete(matchId);
      }
    });
    return updated;
  } finally {
    startingLocks.delete(matchId);
  }
}
async function pauseMatch(matchId, idToken) {
  const existing = await findMatchById(matchId, idToken);
  if (!existing) {
    throw new Error("Match not found.");
  }
  if (existing.doc.status === "completed" || existing.doc.status === "aborted") {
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
      status: "paused",
      errorMessage: null,
      errorMeta: null
    },
    idToken
  );
  broadcast(matchId, { type: "match:thinking", thinking: null });
  broadcast(matchId, { type: "match:status", match: updated });
  return updated;
}
async function abortMatch(matchId, idToken) {
  const existing = await findMatchById(matchId, idToken);
  if (!existing) {
    throw new Error("Match not found.");
  }
  if (existing.doc.status === "completed" || existing.doc.status === "aborted") {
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
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const updated = await updateMatchStatusInDb(
    matchId,
    {
      status: "aborted",
      result: null,
      resultReason: "Match ended by host.",
      completedAt: now,
      errorMessage: null,
      errorMeta: null
    },
    idToken
  );
  broadcast(matchId, { type: "match:thinking", thinking: null });
  broadcast(matchId, { type: "match:status", match: updated });
  return updated;
}
function stopAllActiveMatches() {
  for (const runner of runners.values()) {
    runner.paused = true;
    wipeRunnerTokens(runner);
  }
}
async function runMatchLoop(matchId, runner) {
  const fallbackUsedByPly = /* @__PURE__ */ new Map();
  while (!runner.paused && !runner.aborted && runners.get(matchId) === runner) {
    const matchWithMeta = await withRunnerAuth(runner, (tok) => findMatchById(matchId, tok));
    if (!matchWithMeta || matchWithMeta.doc.status !== "running") {
      return;
    }
    const matchDoc = matchWithMeta.doc;
    const moveDocs = await withRunnerAuth(runner, (tok) => listMatchMoves(matchId, tok));
    const chess = rebuildChessForMatch(matchDoc, moveDocs);
    const effectivePlies = moveDocs.length > 0 ? moveDocs.length : matchDoc.moveCount;
    const gameEnd = determineGameEnd(chess, matchDoc.maxPlies, effectivePlies);
    if (gameEnd || chess.isGameOver() || chess.moves().length === 0) {
      const finalEnd = gameEnd ?? {
        result: "1/2-1/2",
        reason: "Draw by chess rules."
      };
      const done = await withRunnerAuth(
        runner,
        (tok) => updateMatchStatusInDb(
          matchId,
          {
            status: "completed",
            result: finalEnd.result,
            resultReason: finalEnd.reason,
            completedAt: (/* @__PURE__ */ new Date()).toISOString(),
            errorMessage: null,
            errorMeta: null
          },
          tok,
          matchWithMeta.updateTime
        )
      );
      runner.paused = true;
      runner.thinking = null;
      broadcast(matchId, { type: "match:thinking", thinking: null });
      broadcast(matchId, { type: "match:status", match: done });
      return;
    }
    const color = chess.turn();
    const plyKey = `${moveDocs.length}:${color}`;
    const connectionId = color === "w" ? matchDoc.whiteConnectionId : matchDoc.blackConnectionId;
    const provider = color === "w" ? matchDoc.whiteProvider : matchDoc.blackProvider;
    const model = color === "w" ? matchDoc.whiteModel : matchDoc.blackModel;
    const label = color === "w" ? matchDoc.whiteLabel : matchDoc.blackLabel;
    const sideName = color === "w" ? "White" : "Black";
    if (!connectionId) {
      const errored = await withRunnerAuth(
        runner,
        (tok) => updateMatchStatusInDb(
          matchId,
          {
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
          },
          tok
        )
      );
      broadcast(matchId, {
        type: "match:error",
        message: errored.errorMessage,
        errorMeta: errored.errorMeta,
        match: errored
      });
      return;
    }
    const connDoc = await withRunnerAuth(
      runner,
      (tok) => findConnectionByIdForUser(matchDoc.userId, connectionId, tok)
    );
    if (!connDoc) {
      const errored = await withRunnerAuth(
        runner,
        (tok) => updateMatchStatusInDb(
          matchId,
          {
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
          },
          tok
        )
      );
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
      apiKey = resolveConnectionApiKey(connDoc);
    } catch {
      const errored = await withRunnerAuth(
        runner,
        (tok) => updateMatchStatusInDb(
          matchId,
          {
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
          },
          tok
        )
      );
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
          ply: moveDocs.length,
          lastErrorFeedback,
          baseUrl: connDoc.baseUrl ?? null,
          customLabel: connDoc.label
        });
        totalLatencyMs += proposal.latencyMs;
        if (runner.paused || runner.aborted || runners.get(matchId) !== runner) return;
        const sandbox = rebuildChessForMatch(matchDoc, moveDocs);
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
          const promoted = await promoteFallbackForSide(
            matchDoc,
            color,
            runner,
            matchWithMeta.updateTime
          );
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
          const errored = await withRunnerAuth(
            runner,
            (tok) => updateMatchStatusInDb(
              matchId,
              {
                status: "error",
                errorMessage: finalMessage,
                errorMeta: meta
              },
              tok
            )
          );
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
      const errored = await withRunnerAuth(
        runner,
        (tok) => updateMatchStatusInDb(
          matchId,
          {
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
          },
          tok
        )
      );
      broadcast(matchId, {
        type: "match:error",
        message: errMsg,
        errorMeta: errored.errorMeta,
        match: errored
      });
      return;
    }
    const nextPly = moveDocs.length + 1;
    const moveId = generateId();
    const endAfterMove = determineGameEnd(chess, matchDoc.maxPlies, nextPly);
    let committed;
    try {
      committed = await withRunnerAuth(
        runner,
        (tok) => commitMoveAndMatchAtomically({
          matchId,
          move: {
            id: moveId,
            matchId,
            ply: nextPly,
            color,
            san: acceptedMove.san,
            uci: acceptedMove.uci,
            fromSq: acceptedMove.from,
            toSq: acceptedMove.to,
            promotion: acceptedMove.promotion,
            fenAfter: acceptedMove.fenAfter,
            provider,
            model,
            latencyMs: totalLatencyMs,
            attempts: attemptsUsed,
            rationale: chosenRationale
          },
          matchUpdate: {
            currentFen: acceptedMove.fenAfter,
            pgn: chess.pgn(),
            turn: chess.turn(),
            moveCount: nextPly,
            status: endAfterMove ? "completed" : "running",
            result: endAfterMove ? endAfterMove.result : null,
            resultReason: endAfterMove ? endAfterMove.reason : null,
            completedAt: endAfterMove ? (/* @__PURE__ */ new Date()).toISOString() : null,
            errorMessage: null,
            errorMeta: null
          },
          expectedMatchUpdateTime: matchWithMeta.updateTime,
          idToken: tok
        })
      );
    } catch (err) {
      if (err instanceof FirestoreRepoError && (err.httpStatus === 409 || err.code === "ALREADY_EXISTS" || err.code === "FAILED_PRECONDITION" || err.code === "ABORTED")) {
        return;
      }
      throw err;
    }
    const matchDto = enrichMatchDTO(toMatchDTO(committed.match.doc));
    const moveDto = toMoveDTO(committed.move);
    broadcast(matchId, { type: "match:move", move: moveDto, match: matchDto });
    if (endAfterMove) {
      runner.paused = true;
      runner.thinking = null;
      broadcast(matchId, { type: "match:thinking", thinking: null });
      broadcast(matchId, { type: "match:status", match: matchDto });
      return;
    }
    await sleep(
      Math.max(250, matchDoc.moveDelayMs),
      () => runner.paused || runner.aborted || runners.get(matchId) !== runner
    );
  }
}

// server.ts
var PORT = Number(process.env.PORT || 3e3);
var IS_PROD = process.env.NODE_ENV === "production";
var app = express();
app.set("trust proxy", true);
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
function handleRouteError(res, err, fallbackMessage) {
  if (err instanceof FirestoreRepoError) {
    const status = err.httpStatus === 401 ? 401 : err.httpStatus === 403 ? 403 : err.httpStatus === 404 ? 404 : err.httpStatus === 409 || err.code === "ALREADY_EXISTS" || err.code === "FAILED_PRECONDITION" || err.code === "ABORTED" ? 409 : 502;
    res.status(status).json({ error: err.message });
    return;
  }
  if (err instanceof FirebaseAuthError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : fallbackMessage });
}
var refreshTokenSchema = z.string().trim().min(20).max(4096).optional();
var syncSessionSchema = z.object({
  displayName: z.string().trim().min(2).max(60).optional(),
  photoURL: z.string().trim().max(500).optional().nullable(),
  refreshToken: refreshTokenSchema
});
var startMatchSchema = z.object({
  refreshToken: refreshTokenSchema
});
var updateProfileSchema = z.object({
  displayName: z.string().trim().min(2, "Display name must be at least 2 characters.").max(60)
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
  autoStart: z.boolean().optional().default(true),
  refreshToken: refreshTokenSchema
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
  resume: z.boolean().optional(),
  refreshToken: refreshTokenSchema
});
var updateMatchVisibilitySchema = z.object({
  isPublic: z.boolean()
});
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    database: "firestore",
    firestoreConfigured: isFirestoreConfigured(),
    encryptionKeyConfigured: isEncryptionKeyConfigured(),
    tokenRefreshReady: true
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
app.post("/api/auth/session", rateLimitAuth, async (req, res) => {
  const { token } = extractBearerOrCookieToken(req);
  if (!token) {
    res.status(401).json({ error: "Missing Firebase ID token. Please continue with Google." });
    return;
  }
  const parsed = syncSessionSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid profile payload." });
    return;
  }
  try {
    const decoded = await verifyFirebaseGoogleIdToken(token);
    const hasCustomDisplayName = Boolean(parsed.data.displayName);
    const doc = await ensureUserProfileDoc(
      {
        uid: decoded.uid,
        email: decoded.email,
        displayName: parsed.data.displayName || decoded.name || void 0,
        photoURL: parsed.data.photoURL && parsed.data.photoURL.startsWith("https://") ? parsed.data.photoURL : decoded.picture,
        syncDisplayName: hasCustomDisplayName
      },
      token
    );
    updateOwnerTokenForRunners(decoded.uid, token, parsed.data.refreshToken);
    if (hasCustomDisplayName) {
      void syncOwnerNameAcrossMatches(decoded.uid, doc.displayName, token).catch(() => {
      });
    }
    setIdTokenCookie(req, res, token);
    res.json({
      user: toUserDTO(doc),
      encryptionKeyConfigured: isEncryptionKeyConfigured()
    });
  } catch (err) {
    if (err instanceof FirebaseAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof FirestoreRepoError) {
      handleRouteError(res, err, "Failed to sync user profile with Firestore.");
      return;
    }
    res.status(401).json({ error: "Failed to verify Google sign-in session." });
  }
});
app.post("/api/auth/logout", attachOptionalAuth, (req, res) => {
  if (req.user?.id) {
    clearOwnerRefreshTokens(req.user.id);
  }
  revokeCurrentSession(req, res);
  res.json({ ok: true });
});
app.get("/api/auth/me", attachOptionalAuth, (req, res) => {
  if (!req.user) {
    res.json({ user: null, encryptionKeyConfigured: isEncryptionKeyConfigured() });
    return;
  }
  if (req.idToken) {
    updateOwnerTokenForRunners(req.user.id, req.idToken);
  }
  res.json({ user: req.user, encryptionKeyConfigured: isEncryptionKeyConfigured() });
});
app.patch("/api/account/profile", requireAuth, async (req, res) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid profile data." });
    return;
  }
  try {
    const uid = req.user.id;
    const idToken = req.idToken;
    updateOwnerTokenForRunners(uid, idToken);
    const updated = await updateUserDisplayNameDoc(uid, parsed.data.displayName, idToken);
    await syncOwnerNameAcrossMatches(uid, updated.displayName, idToken);
    res.json({ user: toUserDTO(updated) });
  } catch (err) {
    handleRouteError(res, err, "Unable to update username in Firestore.");
  }
});
app.delete("/api/account", requireAuth, async (req, res) => {
  try {
    const uid = req.user.id;
    const idToken = req.idToken;
    const userMatches = await listUserMatches(uid, idToken, 200);
    for (const m of userMatches) {
      if (m.status === "running") {
        try {
          await abortMatch(m.id, idToken);
        } catch {
        }
      }
    }
    await deleteAllUserData(uid, idToken);
    revokeCurrentSession(req, res);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err, "Failed to delete RookArena data.");
  }
});
app.get("/api/connections", requireAuth, async (req, res) => {
  try {
    updateOwnerTokenForRunners(req.user.id, req.idToken);
    const docs = await listUserConnections(req.user.id, req.idToken);
    res.json({
      connections: docs.map(toConnectionDTO),
      encryptionKeyConfigured: isEncryptionKeyConfigured()
    });
  } catch (err) {
    handleRouteError(res, err, "Unable to load AI provider connections.");
  }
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
  try {
    const encrypted = rawApiKey ? encryptSecret(rawApiKey) : { encryptedKey: "", iv: "", authTag: "" };
    const keyHint = rawApiKey ? maskApiKey(rawApiKey) : "No key";
    const created = await createConnectionDoc(
      req.user.id,
      {
        provider,
        label,
        baseUrl: normalizedBaseUrl,
        defaultModel,
        encryptedKey: encrypted.encryptedKey,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        keyHint
      },
      req.idToken
    );
    res.status(201).json({ connection: toConnectionDTO(created) });
  } catch (err) {
    handleRouteError(res, err, "Failed to save AI provider connection.");
  }
});
app.patch("/api/connections/:id", requireAuth, async (req, res) => {
  try {
    const uid = req.user.id;
    const idToken = req.idToken;
    const existing = await findConnectionByIdForUser(uid, String(req.params.id), idToken);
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
    const nextLabel = parsed.data.label ?? existing.label;
    let nextBaseUrl = existing.baseUrl ?? null;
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
      baseUrlChanged = nextBaseUrl !== (existing.baseUrl ?? null);
    }
    const nextDefaultModel = isCustom ? parsed.data.defaultModel !== void 0 ? (parsed.data.defaultModel ?? "").trim() || null : existing.defaultModel ?? null : null;
    const defaultModelChanged = nextDefaultModel !== (existing.defaultModel ?? null);
    const incomingKey = (parsed.data.apiKey ?? "").trim();
    let updated;
    if (incomingKey) {
      if (!isCustom && incomingKey.length < 10) {
        res.status(400).json({ error: "Enter a valid API key." });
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
          lastTestStatus: "untested",
          lastTestError: null
        },
        idToken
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
          encryptedKey: "",
          iv: "",
          authTag: "",
          keyHint: "No key",
          lastTestedAt: null,
          lastTestStatus: "untested",
          lastTestError: null
        },
        idToken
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
          lastTestStatus: "untested",
          lastTestError: null
        },
        idToken
      );
    } else {
      updated = await updateConnectionDoc(uid, existing.id, { label: nextLabel }, idToken);
    }
    res.json({ connection: toConnectionDTO(updated) });
  } catch (err) {
    handleRouteError(res, err, "Failed to update AI provider connection.");
  }
});
app.get("/api/connections/:id/models", requireAuth, async (req, res) => {
  try {
    const existing = await findConnectionByIdForUser(req.user.id, String(req.params.id), req.idToken);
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
        baseUrl: existing.baseUrl ?? null,
        defaultModel: existing.defaultModel ?? null,
        customLabel: existing.label
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : "Unable to discover models from provider."
      });
    }
  } catch (err) {
    handleRouteError(res, err, "Unable to load provider models.");
  }
});
app.post("/api/connections/:id/test", requireAuth, async (req, res) => {
  try {
    const uid = req.user.id;
    const idToken = req.idToken;
    const existing = await findConnectionByIdForUser(uid, String(req.params.id), idToken);
    if (!existing) {
      res.status(404).json({ error: "Connection not found." });
      return;
    }
    let apiKey;
    try {
      apiKey = resolveConnectionApiKey(existing);
    } catch {
      const msg = "Saved key cannot be decrypted after server restart because ENCRYPTION_KEY is not configured. Re-enter the API key to update it.";
      const updated2 = await updateConnectionDoc(
        uid,
        existing.id,
        {
          lastTestedAt: (/* @__PURE__ */ new Date()).toISOString(),
          lastTestStatus: "error",
          lastTestError: msg
        },
        idToken
      );
      res.status(422).json({ ok: false, error: msg, connection: toConnectionDTO(updated2) });
      return;
    }
    const result = await testProviderConnection(existing.provider, apiKey, {
      baseUrl: existing.baseUrl ?? null,
      defaultModel: existing.defaultModel ?? null,
      customLabel: existing.label
    });
    const updated = await updateConnectionDoc(
      uid,
      existing.id,
      {
        lastTestedAt: (/* @__PURE__ */ new Date()).toISOString(),
        lastTestStatus: result.ok ? "ok" : "error",
        lastTestError: result.ok ? null : result.error ?? "Connection failed."
      },
      idToken
    );
    res.json({
      ok: result.ok,
      modelTested: result.modelTested,
      latencyMs: result.latencyMs,
      error: result.error,
      connection: toConnectionDTO(updated)
    });
  } catch (err) {
    handleRouteError(res, err, "Failed to test provider connection.");
  }
});
app.delete("/api/connections/:id", requireAuth, async (req, res) => {
  try {
    const uid = req.user.id;
    const idToken = req.idToken;
    const existing = await findConnectionByIdForUser(uid, String(req.params.id), idToken);
    if (!existing) {
      res.status(404).json({ error: "Connection not found." });
      return;
    }
    const userMatches = await listUserMatches(uid, idToken, 100);
    for (const m of userMatches) {
      if (m.status === "running" && (m.whiteConnectionId === existing.id || m.blackConnectionId === existing.id)) {
        try {
          await pauseMatch(m.id, idToken);
        } catch {
        }
      }
    }
    await clearDeletedConnectionReferences(uid, existing.id, idToken);
    invalidateModelCache(`conn:${existing.id}`);
    await deleteConnectionDoc(uid, existing.id, idToken);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err, "Failed to delete provider connection.");
  }
});
app.get("/api/public/matches", async (req, res) => {
  try {
    const statusFilter = typeof req.query.status === "string" ? req.query.status : void 0;
    const limitParam = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
    const docs = await listPublicMatches(statusFilter, limitParam);
    res.json({
      matches: docs.map((d) => enrichMatchDTO(toMatchDTO(d)))
    });
  } catch (err) {
    handleRouteError(res, err, "Unable to load public matches.");
  }
});
app.get("/api/matches", requireAuth, async (req, res) => {
  try {
    updateOwnerTokenForRunners(req.user.id, req.idToken);
    const docs = await listUserMatches(req.user.id, req.idToken, 100);
    res.json({
      matches: docs.map((d) => enrichMatchDTO(toMatchDTO(d, req.user.id)))
    });
  } catch (err) {
    handleRouteError(res, err, "Unable to load your matches.");
  }
});
app.post("/api/matches", requireAuth, async (req, res) => {
  const parsed = createMatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid match settings." });
    return;
  }
  const input = parsed.data;
  const uid = req.user.id;
  const idToken = req.idToken;
  try {
    const [whiteConn, blackConn] = await Promise.all([
      findConnectionByIdForUser(uid, input.whiteConnectionId, idToken),
      findConnectionByIdForUser(uid, input.blackConnectionId, idToken)
    ]);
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
      whiteFbConn = await findConnectionByIdForUser(uid, input.whiteFallbackConnectionId, idToken);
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
      blackFbConn = await findConnectionByIdForUser(uid, input.blackFallbackConnectionId, idToken);
      if (!blackFbConn) {
        res.status(403).json({ error: "Black fallback AI connection must belong to your account." });
        return;
      }
    }
    try {
      resolveConnectionApiKey(whiteConn);
      resolveConnectionApiKey(blackConn);
      if (whiteFbConn) resolveConnectionApiKey(whiteFbConn);
      if (blackFbConn) resolveConnectionApiKey(blackFbConn);
    } catch {
      res.status(422).json({
        error: "One or more saved API keys could not be decrypted. Please re-enter them in Providers before starting a match."
      });
      return;
    }
    const id = generateId();
    const title = (input.title?.trim() || `${input.whiteModel} vs ${input.blackModel}`).slice(0, 100);
    const created = await createMatchDoc(
      {
        id,
        userId: uid,
        ownerName: (req.user.displayName || "Arena Host").slice(0, 60),
        title,
        isPublic: input.isPublic,
        status: "waiting",
        whiteConnectionId: whiteConn.id,
        whiteProvider: whiteConn.provider,
        whiteModel: input.whiteModel,
        whiteLabel: whiteConn.label,
        whiteFallbackConnectionId: whiteFbConn?.id ?? null,
        whiteFallbackProvider: whiteFbConn?.provider ?? null,
        whiteFallbackModel: whiteFbConn ? input.whiteFallbackModel : null,
        whiteFallbackLabel: whiteFbConn?.label ?? null,
        blackConnectionId: blackConn.id,
        blackProvider: blackConn.provider,
        blackModel: input.blackModel,
        blackLabel: blackConn.label,
        blackFallbackConnectionId: blackFbConn?.id ?? null,
        blackFallbackProvider: blackFbConn?.provider ?? null,
        blackFallbackModel: blackFbConn ? input.blackFallbackModel : null,
        blackFallbackLabel: blackFbConn?.label ?? null,
        moveDelayMs: input.moveDelayMs,
        maxPlies: input.maxPlies,
        currentFen: INITIAL_FEN,
        pgn: "",
        turn: "w",
        moveCount: 0,
        result: null,
        resultReason: null,
        errorMessage: null,
        errorMeta: null,
        startedAt: null,
        completedAt: null
      },
      idToken
    );
    let matchDto = enrichMatchDTO(toMatchDTO(created.doc, uid));
    if (input.autoStart) {
      matchDto = { ...await startOrResumeMatch(id, idToken, input.refreshToken), isOwner: true };
    }
    res.status(201).json({ match: matchDto, moves: [] });
  } catch (err) {
    handleRouteError(res, err, "Unable to create match.");
  }
});
app.get("/api/matches/:id", attachOptionalAuth, async (req, res) => {
  try {
    const matchId = String(req.params.id);
    const found = await findMatchById(matchId, req.idToken);
    if (!found) {
      res.status(404).json({ error: "Match not found." });
      return;
    }
    const isOwner = Boolean(req.user && req.user.id === found.doc.userId);
    if (!found.doc.isPublic && !isOwner) {
      res.status(403).json({ error: "This match is private." });
      return;
    }
    if (isOwner && req.idToken) {
      updateOwnerTokenForRunners(req.user.id, req.idToken);
      if (found.doc.status !== "completed" && found.doc.status !== "aborted") {
        await reconcileMatchIfGameOver(found.doc.id, req.idToken);
      }
    }
    const latest = await findMatchById(matchId, req.idToken) ?? found;
    const moves = (await listMatchMoves(latest.doc.id, req.idToken)).map(toMoveDTO);
    res.json({
      match: enrichMatchDTO(toMatchDTO(latest.doc, req.user?.id)),
      moves,
      thinking: getThinkingState(latest.doc.id)
    });
  } catch (err) {
    handleRouteError(res, err, "Unable to load match.");
  }
});
app.post("/api/matches/:id/start", requireAuth, async (req, res) => {
  try {
    const parsedBody = startMatchSchema.safeParse(req.body ?? {});
    const refreshToken = parsedBody.success ? parsedBody.data.refreshToken : void 0;
    const found = await findMatchById(String(req.params.id), req.idToken);
    if (!found) {
      res.status(404).json({ error: "Match not found." });
      return;
    }
    if (found.doc.userId !== req.user.id) {
      res.status(403).json({ error: "Only the match owner can start or resume this match." });
      return;
    }
    updateOwnerTokenForRunners(req.user.id, req.idToken, refreshToken);
    const match = {
      ...await startOrResumeMatch(found.doc.id, req.idToken, refreshToken),
      isOwner: true
    };
    res.json({ match });
  } catch (err) {
    if (err instanceof FirestoreRepoError) {
      handleRouteError(res, err, "Unable to start match.");
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : "Unable to start match." });
  }
});
app.post("/api/matches/:id/pause", requireAuth, async (req, res) => {
  try {
    const found = await findMatchById(String(req.params.id), req.idToken);
    if (!found) {
      res.status(404).json({ error: "Match not found." });
      return;
    }
    if (found.doc.userId !== req.user.id) {
      res.status(403).json({ error: "Only the match owner can pause this match." });
      return;
    }
    const match = { ...await pauseMatch(found.doc.id, req.idToken), isOwner: true };
    res.json({ match });
  } catch (err) {
    handleRouteError(res, err, "Unable to pause match.");
  }
});
app.post("/api/matches/:id/abort", requireAuth, async (req, res) => {
  try {
    const found = await findMatchById(String(req.params.id), req.idToken);
    if (!found) {
      res.status(404).json({ error: "Match not found." });
      return;
    }
    if (found.doc.userId !== req.user.id) {
      res.status(403).json({ error: "Only the match owner can end this match." });
      return;
    }
    const match = { ...await abortMatch(found.doc.id, req.idToken), isOwner: true };
    res.json({ match });
  } catch (err) {
    handleRouteError(res, err, "Unable to end match.");
  }
});
app.patch("/api/matches/:id/players", requireAuth, async (req, res) => {
  try {
    const uid = req.user.id;
    const idToken = req.idToken;
    const found = await findMatchById(String(req.params.id), idToken);
    if (!found) {
      res.status(404).json({ error: "Match not found." });
      return;
    }
    const doc = found.doc;
    if (doc.userId !== uid) {
      res.status(403).json({ error: "Only the match owner can switch AI providers or models." });
      return;
    }
    if (doc.status === "completed" || doc.status === "aborted") {
      res.status(400).json({ error: `Cannot switch models on a ${doc.status} match.` });
      return;
    }
    const parsed = updateMatchPlayersSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid player update." });
      return;
    }
    const input = parsed.data;
    if (doc.status === "running") {
      await pauseMatch(doc.id, idToken);
    }
    let nextWhiteConnId = doc.whiteConnectionId;
    let nextWhiteProvider = doc.whiteProvider;
    let nextWhiteLabel = doc.whiteLabel;
    const nextWhiteModel = input.whiteModel ?? doc.whiteModel;
    if (input.whiteConnectionId) {
      const conn = await findConnectionByIdForUser(uid, input.whiteConnectionId, idToken);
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
    let nextBlackConnId = doc.blackConnectionId;
    let nextBlackProvider = doc.blackProvider;
    let nextBlackLabel = doc.blackLabel;
    const nextBlackModel = input.blackModel ?? doc.blackModel;
    if (input.blackConnectionId) {
      const conn = await findConnectionByIdForUser(uid, input.blackConnectionId, idToken);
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
    let nextWhiteFbConnId = doc.whiteFallbackConnectionId ?? null;
    let nextWhiteFbProvider = doc.whiteFallbackProvider ?? null;
    let nextWhiteFbModel = doc.whiteFallbackModel ?? null;
    let nextWhiteFbLabel = doc.whiteFallbackLabel ?? null;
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
        const conn = await findConnectionByIdForUser(uid, fbConnId, idToken);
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
    let nextBlackFbConnId = doc.blackFallbackConnectionId ?? null;
    let nextBlackFbProvider = doc.blackFallbackProvider ?? null;
    let nextBlackFbModel = doc.blackFallbackModel ?? null;
    let nextBlackFbLabel = doc.blackFallbackLabel ?? null;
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
        const conn = await findConnectionByIdForUser(uid, fbConnId, idToken);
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
    const nextStatus = doc.status === "error" ? "paused" : doc.status;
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
        errorMeta: null
      },
      idToken
    );
    let updatedDto = enrichMatchDTO(toMatchDTO(updated.doc, uid));
    broadcast(doc.id, { type: "match:status", match: enrichMatchDTO(toMatchDTO(updated.doc)) });
    if (input.resume) {
      try {
        updatedDto = {
          ...await startOrResumeMatch(doc.id, idToken, input.refreshToken),
          isOwner: true
        };
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Saved changes, but could not resume match." });
        return;
      }
    }
    res.json({ match: updatedDto });
  } catch (err) {
    handleRouteError(res, err, "Unable to update match players.");
  }
});
app.patch("/api/matches/:id/visibility", requireAuth, async (req, res) => {
  try {
    const found = await findMatchById(String(req.params.id), req.idToken);
    if (!found) {
      res.status(404).json({ error: "Match not found." });
      return;
    }
    if (found.doc.userId !== req.user.id) {
      res.status(403).json({ error: "Only the match owner can change visibility." });
      return;
    }
    const parsed = updateMatchVisibilitySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid visibility setting." });
      return;
    }
    const updated = await updateMatchFields(
      found.doc.id,
      { isPublic: parsed.data.isPublic },
      req.idToken
    );
    res.json({ match: enrichMatchDTO(toMatchDTO(updated.doc, req.user.id)) });
  } catch (err) {
    handleRouteError(res, err, "Unable to update match visibility.");
  }
});
app.delete("/api/matches/:id", requireAuth, async (req, res) => {
  try {
    const found = await findMatchById(String(req.params.id), req.idToken);
    if (!found) {
      res.status(404).json({ error: "Match not found." });
      return;
    }
    if (found.doc.userId !== req.user.id) {
      res.status(403).json({ error: "Only the match owner can delete this match." });
      return;
    }
    if (found.doc.status === "running") {
      await pauseMatch(found.doc.id, req.idToken);
    }
    await deleteMatchWithMoves(found.doc.id, req.idToken);
    res.json({ ok: true });
  } catch (err) {
    handleRouteError(res, err, "Unable to delete match.");
  }
});
app.use("/api/*", (_req, res) => {
  res.status(404).json({ error: "API endpoint not found." });
});
var server = http.createServer(app);
var wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (request, socket, head) => {
  void (async () => {
    try {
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
      const session = await resolveSessionFromHeaders(
        request.headers.authorization,
        request.headers.cookie
      );
      let found;
      try {
        found = await findMatchById(matchId, session?.idToken);
      } catch (err) {
        if (err instanceof FirestoreRepoError && err.httpStatus === 403) {
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }
        throw err;
      }
      if (!found) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }
      const isOwner = Boolean(session && session.user.id === found.doc.userId);
      if (!found.doc.isPublic && !isOwner) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      if (isOwner && session?.idToken) {
        updateOwnerTokenForRunners(session.user.id, session.idToken);
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        joinMatchRoom(matchId, ws);
        void (async () => {
          try {
            if (isOwner && session?.idToken && found.doc.status !== "completed" && found.doc.status !== "aborted") {
              await reconcileMatchIfGameOver(matchId, session.idToken);
            }
            const fresh = await findMatchById(matchId, session?.idToken) ?? found;
            const moves = (await listMatchMoves(matchId, session?.idToken)).map(toMoveDTO);
            if (ws.readyState === 1) {
              ws.send(
                JSON.stringify({
                  type: "match:state",
                  match: enrichMatchDTO(toMatchDTO(fresh.doc, session?.user.id)),
                  moves,
                  thinking: getThinkingState(matchId)
                })
              );
            }
          } catch {
          }
        })();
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
    } catch {
      try {
        socket.destroy();
      } catch {
      }
    }
  })();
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
        const templatePath = path3.resolve(process.cwd(), "index.html");
        const template = fs3.readFileSync(templatePath, "utf-8");
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ "Content-Type": "text/html" }).end(html);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path3.resolve(process.cwd(), "dist");
    app.use(express.static(distDir, { index: false }));
    app.get("*", (_req, res) => {
      res.sendFile(path3.join(distDir, "index.html"));
    });
  }
}
await mountFrontend();
server.listen(PORT, "0.0.0.0", () => {
  console.log(
    `[RookArena] Server listening on http://0.0.0.0:${PORT} (${IS_PROD ? "production" : "development"}) \u2014 DB: Cloud Firestore`
  );
});
var shutdown = () => {
  stopAllActiveMatches();
  server.close(() => {
    process.exit(0);
  });
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
