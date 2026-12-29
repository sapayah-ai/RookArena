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

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

export interface UserDoc {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  createdAt: string;
  lastLoginAt: string;
}

export interface AIConnectionDoc {
  id: string;
  userId: string;
  provider: AIProvider;
  label: string;
  baseUrl: string | null;
  defaultModel: string | null;
  encryptedKey: string;
  iv: string;
  authTag: string;
  keyHint: string;
  lastTestedAt: string | null;
  lastTestStatus: 'ok' | 'error' | 'untested';
  lastTestError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MatchDoc {
  id: string;
  userId: string;
  ownerName: string;
  title: string;
  isPublic: boolean;
  status: MatchStatus;
  whiteConnectionId: string | null;
  whiteProvider: AIProvider;
  whiteModel: string;
  whiteLabel: string;
  whiteFallbackConnectionId: string | null;
  whiteFallbackProvider: AIProvider | null;
  whiteFallbackModel: string | null;
  whiteFallbackLabel: string | null;
  blackConnectionId: string | null;
  blackProvider: AIProvider;
  blackModel: string;
  blackLabel: string;
  blackFallbackConnectionId: string | null;
  blackFallbackProvider: AIProvider | null;
  blackFallbackModel: string | null;
  blackFallbackLabel: string | null;
  moveDelayMs: number;
  maxPlies: number;
  currentFen: string;
  pgn: string;
  turn: 'w' | 'b';
  moveCount: number;
  result: MatchResult;
  resultReason: string | null;
  errorMessage: string | null;
  errorMeta: MatchErrorMeta | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MatchWithMeta {
  doc: MatchDoc;
  updateTime: string;
}

export interface MoveDoc {
  id: string;
  matchId: string;
  ply: number;
  color: 'w' | 'b';
  san: string;
  uci: string;
  fromSq: string;
  toSq: string;
  promotion: string | null;
  fenAfter: string;
  provider: AIProvider;
  model: string;
  latencyMs: number;
  attempts: number;
  rationale: string | null;
  createdAt: string;
}

export class FirestoreRepoError extends Error {
  httpStatus: number;
  code: string;
  constructor(message: string, httpStatus: number, code: string) {
    super(message);
    this.name = 'FirestoreRepoError';
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

let cachedConfig: { projectId: string; databaseId: string; documentsBase: string; commitUrl: string; queryUrl: string } | null = null;
let fetchOverride: typeof fetch | null = null;

/** Allows automated tests to inject a deterministic in-memory Firestore transport. */
export function setFirestoreFetchForTests(customFetch: typeof fetch | null): void {
  fetchOverride = customFetch;
}

function getTransport(): typeof fetch {
  return fetchOverride ?? globalThis.fetch;
}

export function getFirestoreConfig() {
  if (cachedConfig) return cachedConfig;

  let projectId = '';
  let databaseId = '';

  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseAppletConfig;
    const configProjectId = parsed.projectId?.trim() || '';
    if (configProjectId && configProjectId !== 'remixed-project-id') {
      projectId = configProjectId;
      databaseId = parsed.firestoreDatabaseId?.trim() || '';
    }
  }

  projectId = projectId || process.env.FIREBASE_PROJECT_ID?.trim() || '';
  databaseId = databaseId || process.env.FIRESTORE_DATABASE_ID?.trim() || '';

  if (!projectId || projectId === 'remixed-project-id') {
    throw new Error('Firebase projectId is not configured in firebase-applet-config.json.');
  }
  const effectiveDbId = databaseId || '(default)';
  const dbRoot = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(effectiveDbId)}`;
  cachedConfig = {
    projectId,
    databaseId: effectiveDbId,
    documentsBase: `${dbRoot}/documents`,
    commitUrl: `${dbRoot}/documents:commit`,
    queryUrl: `${dbRoot}/documents:runQuery`,
  };
  return cachedConfig;
}

export function isFirestoreConfigured(): boolean {
  try {
    getFirestoreConfig();
    return true;
  } catch {
    return false;
  }
}

export function plyDocId(ply: number): string {
  return String(ply).padStart(4, '0');
}

export interface FsValue {
  nullValue?: null;
  booleanValue?: boolean;
  integerValue?: string;
  doubleValue?: number;
  timestampValue?: string;
  stringValue?: string;
  arrayValue?: { values?: FsValue[] };
  mapValue?: { fields?: Record<string, FsValue> };
}

interface FsDocument {
  name: string;
  fields?: Record<string, FsValue>;
  createTime?: string;
  updateTime?: string;
}

interface FsFieldTransform {
  fieldPath: string;
  setToServerValue: 'REQUEST_TIME';
}

interface FsWrite {
  update?: {
    name: string;
    fields: Record<string, FsValue>;
  };
  updateMask?: {
    fieldPaths: string[];
  };
  updateTransforms?: FsFieldTransform[];
  delete?: string;
  currentDocument?: {
    exists?: boolean;
    updateTime?: string;
  };
}

export function toFsValue(value: unknown): FsValue {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toFsValue) } };
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.__fsTimestamp === 'string') {
      return { timestampValue: obj.__fsTimestamp };
    }
    const fields: Record<string, FsValue> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) {
        fields[k] = toFsValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

export function fsTimestamp(isoString: string | null | undefined): unknown {
  if (!isoString) return null;
  return { __fsTimestamp: isoString };
}

export function fromFsValue(value: FsValue | undefined): unknown {
  if (!value) return null;
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue ?? null;
  if ('stringValue' in value) return value.stringValue ?? '';
  if ('arrayValue' in value) {
    return (value.arrayValue?.values ?? []).map(fromFsValue);
  }
  if ('mapValue' in value) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value.mapValue?.fields ?? {})) {
      out[k] = fromFsValue(v);
    }
    return out;
  }
  return null;
}

function fromFsDoc<T>(doc: FsDocument): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields ?? {})) {
    out[k] = fromFsValue(v);
  }
  return out as T;
}

function toFsFields(obj: Record<string, unknown>): Record<string, FsValue> {
  const fields: Record<string, FsValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFsValue(v);
    }
  }
  return fields;
}

function docResourceName(relativePath: string): string {
  const cfg = getFirestoreConfig();
  return `projects/${cfg.projectId}/databases/${cfg.databaseId}/documents/${relativePath}`;
}

function buildHeaders(idToken?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }
  return headers;
}

async function parseErrorResponse(res: Response): Promise<FirestoreRepoError> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; status?: string; code?: number };
  };
  const message = body.error?.message || `Firestore request failed (HTTP ${res.status}).`;
  const code = body.error?.status || String(res.status);
  return new FirestoreRepoError(message, res.status, code);
}

async function fsGetDoc<T>(relativePath: string, idToken?: string | null): Promise<{ data: T; updateTime: string } | null> {
  const cfg = getFirestoreConfig();
  const url = `${cfg.documentsBase}/${relativePath}`;
  const res = await getTransport()(url, {
    method: 'GET',
    headers: buildHeaders(idToken),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const doc = (await res.json()) as FsDocument;
  return {
    data: fromFsDoc<T>(doc),
    updateTime: doc.updateTime || '',
  };
}

async function fsListCollection<T>(
  collectionPath: string,
  idToken?: string | null,
  pageSize = 300,
): Promise<Array<{ data: T; updateTime: string; name: string }>> {
  const cfg = getFirestoreConfig();
  const results: Array<{ data: T; updateTime: string; name: string }> = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 5; page++) {
    const params = new URLSearchParams({ pageSize: String(Math.min(300, pageSize)) });
    if (pageToken) params.set('pageToken', pageToken);
    const url = `${cfg.documentsBase}/${collectionPath}?${params.toString()}`;
    const res = await getTransport()(url, {
      method: 'GET',
      headers: buildHeaders(idToken),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) {
      return [];
    }
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }
    const payload = (await res.json()) as {
      documents?: FsDocument[];
      nextPageToken?: string;
    };
    for (const doc of payload.documents ?? []) {
      results.push({
        data: fromFsDoc<T>(doc),
        updateTime: doc.updateTime || '',
        name: doc.name,
      });
    }
    if (!payload.nextPageToken || results.length >= pageSize) {
      break;
    }
    pageToken = payload.nextPageToken;
  }

  return results;
}

async function fsRunEqualityQuery<T>(
  collectionId: string,
  fieldPath: string,
  value: unknown,
  idToken?: string | null,
  limit = 100,
  parentPath?: string,
): Promise<Array<{ data: T; updateTime: string; name: string }>> {
  const cfg = getFirestoreConfig();
  const queryUrl = parentPath
    ? `${cfg.documentsBase}/${parentPath}:runQuery`
    : cfg.queryUrl;
  const body = {
    structuredQuery: {
      from: [{ collectionId }],
      where: {
        fieldFilter: {
          field: { fieldPath },
          op: 'EQUAL',
          value: toFsValue(value),
        },
      },
      limit,
    },
  };

  const res = await getTransport()(queryUrl, {
    method: 'POST',
    headers: buildHeaders(idToken),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const rows = (await res.json()) as Array<{ document?: FsDocument }>;
  const out: Array<{ data: T; updateTime: string; name: string }> = [];
  for (const row of rows) {
    if (row.document) {
      out.push({
        data: fromFsDoc<T>(row.document),
        updateTime: row.document.updateTime || '',
        name: row.document.name,
      });
    }
  }
  return out;
}

async function fsCommit(writes: FsWrite[], idToken: string): Promise<{ commitTime: string; writeResults: Array<{ updateTime?: string }> }> {
  const cfg = getFirestoreConfig();
  const res = await getTransport()(cfg.commitUrl, {
    method: 'POST',
    headers: buildHeaders(idToken),
    body: JSON.stringify({ writes }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }
  const data = (await res.json()) as {
    commitTime?: string;
    writeResults?: Array<{ updateTime?: string }>;
  };
  return {
    commitTime: data.commitTime || new Date().toISOString(),
    writeResults: data.writeResults || [],
  };
}

// --- DTO Converters (Never leak encrypted keys, IVs, auth tags, or Custom Provider baseUrl on matches) ---

export function toUserDTO(doc: UserDoc): UserDTO {
  return {
    id: doc.uid,
    uid: doc.uid,
    email: doc.email,
    displayName: doc.displayName,
    photoURL: doc.photoURL || null,
    createdAt: doc.createdAt,
    lastLoginAt: doc.lastLoginAt,
    updatedAt: doc.lastLoginAt || doc.createdAt,
  };
}

export function resolveConnectionApiKey(doc: AIConnectionDoc): string {
  if (!doc.encryptedKey && !doc.iv && !doc.authTag) {
    if (doc.provider === 'custom') {
      return '';
    }
    throw new Error('Stored API key is missing.');
  }
  return decryptSecret(doc.encryptedKey, doc.iv, doc.authTag);
}

export function toConnectionDTO(doc: AIConnectionDoc): AIConnectionDTO {
  const hasApiKey = Boolean(doc.encryptedKey && doc.iv && doc.authTag);
  return {
    id: doc.id,
    provider: doc.provider,
    label: doc.label,
    keyHint: hasApiKey ? doc.keyHint : 'No key',
    hasApiKey,
    baseUrl: doc.baseUrl ?? null,
    defaultModel: doc.defaultModel ?? null,
    lastTestedAt: doc.lastTestedAt ?? null,
    lastTestStatus: doc.lastTestStatus,
    lastTestError: doc.lastTestError ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function toMatchDTO(doc: MatchDoc, requesterUserId?: string | null): MatchDTO {
  return {
    id: doc.id,
    userId: doc.userId,
    ownerName: doc.ownerName || 'Arena Host',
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
    isOwner: Boolean(requesterUserId && requesterUserId === doc.userId),
  };
}

export function toMoveDTO(doc: MoveDoc): MoveDTO {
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
    createdAt: doc.createdAt,
  };
}

// --- Users (/users/{uid}) ---

export async function getUserProfile(uid: string, idToken: string): Promise<UserDoc | null> {
  const res = await fsGetDoc<UserDoc>(`users/${encodeURIComponent(uid)}`, idToken);
  return res ? res.data : null;
}

export async function ensureUserProfileDoc(
  profile: {
    uid: string;
    email: string;
    displayName?: string;
    photoURL?: string | null;
    syncDisplayName?: boolean;
  },
  idToken: string,
): Promise<UserDoc> {
  const cleanEmail = profile.email.trim().slice(0, 160);
  const fallbackName = cleanEmail.split('@')[0]?.slice(0, 60) || 'Arena User';
  const safeFallback = fallbackName.length >= 2 ? fallbackName : `${fallbackName} Player`;
  const cleanDisplayName =
    profile.displayName && profile.displayName.trim().length >= 2
      ? profile.displayName.trim().slice(0, 60)
      : safeFallback;
  const cleanPhoto =
    typeof profile.photoURL === 'string' && profile.photoURL.startsWith('https://')
      ? profile.photoURL.slice(0, 500)
      : '';

  const existing = await getUserProfile(profile.uid, idToken);
  if (!existing) {
    const resourceName = docResourceName(`users/${profile.uid}`);
    const nowIso = new Date().toISOString();
    await fsCommit(
      [
        {
          update: {
            name: resourceName,
            fields: toFsFields({
              uid: profile.uid,
              displayName: cleanDisplayName,
              email: cleanEmail,
              photoURL: cleanPhoto,
            }),
          },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'lastLoginAt', setToServerValue: 'REQUEST_TIME' },
          ],
          currentDocument: { exists: false },
        },
      ],
      idToken,
    );
    return {
      uid: profile.uid,
      email: cleanEmail,
      displayName: cleanDisplayName,
      photoURL: cleanPhoto,
      createdAt: nowIso,
      lastLoginAt: nowIso,
    };
  }

  // Existing user: preserve custom Firestore displayName unless explicitly requested.
  const nextName =
    profile.syncDisplayName && profile.displayName && profile.displayName.trim().length >= 2
      ? profile.displayName.trim().slice(0, 60)
      : existing.displayName;
  const nextPhoto = profile.photoURL !== undefined ? cleanPhoto : existing.photoURL || '';
  const nameChanged = nextName !== existing.displayName;
  const photoChanged = nextPhoto !== (existing.photoURL || '');

  if (nameChanged) {
    await updateUserDisplayNameDoc(profile.uid, nextName, idToken);
  }
  if (photoChanged) {
    await fsCommit(
      [
        {
          update: {
            name: docResourceName(`users/${profile.uid}`),
            fields: toFsFields({ photoURL: nextPhoto }),
          },
          updateMask: { fieldPaths: ['photoURL'] },
          updateTransforms: [{ fieldPath: 'lastLoginAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: { exists: true },
        },
      ],
      idToken,
    );
  }

  return {
    ...existing,
    displayName: nextName,
    photoURL: nextPhoto,
  };
}

export async function updateUserDisplayNameDoc(
  uid: string,
  displayName: string,
  idToken: string,
): Promise<UserDoc> {
  const cleanName = displayName.trim().slice(0, 60);
  await fsCommit(
    [
      {
        update: {
          name: docResourceName(`users/${uid}`),
          fields: toFsFields({ displayName: cleanName }),
        },
        updateMask: { fieldPaths: ['displayName'] },
        currentDocument: { exists: true },
      },
    ],
    idToken,
  );
  const updated = await getUserProfile(uid, idToken);
  if (!updated) {
    throw new FirestoreRepoError('User profile not found after update.', 404, 'NOT_FOUND');
  }
  return updated;
}

export async function syncOwnerNameAcrossMatches(
  uid: string,
  ownerName: string,
  idToken: string,
): Promise<void> {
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
          fields: toFsFields({ ownerName: cleanName }),
        },
        updateMask: { fieldPaths: ['ownerName'] },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { exists: true },
      })),
      idToken,
    );
  }
}

// --- AI Connections (/users/{uid}/connections/{connectionId}) ---

export async function listUserConnections(
  uid: string,
  idToken: string,
): Promise<AIConnectionDoc[]> {
  const items = await fsRunEqualityQuery<AIConnectionDoc>(
    'connections',
    'userId',
    uid,
    idToken,
    200,
    `users/${encodeURIComponent(uid)}`,
  );
  return items
    .map((item) => item.data)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export async function findConnectionByIdForUser(
  uid: string,
  connectionId: string,
  idToken: string,
): Promise<AIConnectionDoc | null> {
  const res = await fsGetDoc<AIConnectionDoc>(
    `users/${encodeURIComponent(uid)}/connections/${encodeURIComponent(connectionId)}`,
    idToken,
  );
  if (!res || res.data.userId !== uid) return null;
  return res.data;
}

export async function createConnectionDoc(
  uid: string,
  input: {
    id?: string;
    provider: AIProvider;
    label: string;
    baseUrl: string | null;
    defaultModel: string | null;
    encryptedKey: string;
    iv: string;
    authTag: string;
    keyHint: string;
  },
  idToken: string,
): Promise<AIConnectionDoc> {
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
    lastTestStatus: 'untested' as const,
    lastTestError: null,
  };
  await fsCommit(
    [
      {
        update: {
          name: docResourceName(`users/${uid}/connections/${id}`),
          fields: toFsFields(payload),
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
        currentDocument: { exists: false },
      },
    ],
    idToken,
  );
  return (await findConnectionByIdForUser(uid, id, idToken))!;
}

export async function updateConnectionDoc(
  uid: string,
  connectionId: string,
  patch: Partial<
    Pick<
      AIConnectionDoc,
      | 'label'
      | 'baseUrl'
      | 'defaultModel'
      | 'encryptedKey'
      | 'iv'
      | 'authTag'
      | 'keyHint'
      | 'lastTestedAt'
      | 'lastTestStatus'
      | 'lastTestError'
    >
  >,
  idToken: string,
): Promise<AIConnectionDoc> {
  const fieldsToUpdate: Record<string, unknown> = {};
  const fieldPaths: string[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) {
      fieldsToUpdate[k] = k === 'lastTestedAt' ? fsTimestamp(v as string | null) : v;
      fieldPaths.push(k);
    }
  }
  await fsCommit(
    [
      {
        update: {
          name: docResourceName(`users/${uid}/connections/${connectionId}`),
          fields: toFsFields(fieldsToUpdate),
        },
        updateMask: { fieldPaths },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { exists: true },
      },
    ],
    idToken,
  );
  const updated = await findConnectionByIdForUser(uid, connectionId, idToken);
  if (!updated) {
    throw new FirestoreRepoError('Connection not found after update.', 404, 'NOT_FOUND');
  }
  return updated;
}

export async function deleteConnectionDoc(
  uid: string,
  connectionId: string,
  idToken: string,
): Promise<void> {
  await fsCommit(
    [
      {
        delete: docResourceName(`users/${uid}/connections/${connectionId}`),
      },
    ],
    idToken,
  );
}

// --- Matches (/matches/{matchId}) ---

export async function findMatchById(
  matchId: string,
  idToken?: string | null,
): Promise<MatchWithMeta | null> {
  const res = await fsGetDoc<MatchDoc>(`matches/${encodeURIComponent(matchId)}`, idToken);
  if (!res) return null;
  return { doc: res.data, updateTime: res.updateTime };
}

export async function listUserMatches(
  uid: string,
  idToken: string,
  limit = 100,
): Promise<MatchDoc[]> {
  const items = await fsRunEqualityQuery<MatchDoc>('matches', 'userId', uid, idToken, limit);
  return items
    .map((item) => item.data)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

export async function listPublicMatches(
  statusFilter?: string,
  limit = 50,
): Promise<MatchDoc[]> {
  const items = await fsRunEqualityQuery<MatchDoc>('matches', 'isPublic', true, null, 100);
  let matches = items.map((item) => item.data);

  if (statusFilter === 'live') {
    matches = matches.filter((m) => ['running', 'paused', 'waiting'].includes(m.status));
    const rank = (s: MatchStatus) => (s === 'running' ? 0 : s === 'paused' ? 1 : 2);
    matches.sort((a, b) => {
      const diff = rank(a.status) - rank(b.status);
      return diff !== 0 ? diff : (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });
  } else if (statusFilter === 'completed') {
    matches = matches.filter((m) => ['completed', 'aborted'].includes(m.status));
    matches.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  } else {
    const rank = (s: MatchStatus) => (s === 'running' ? 0 : s === 'waiting' ? 1 : s === 'paused' ? 2 : 3);
    matches.sort((a, b) => {
      const diff = rank(a.status) - rank(b.status);
      return diff !== 0 ? diff : (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });
  }

  return matches.slice(0, limit);
}

export async function createMatchDoc(
  input: Omit<MatchDoc, 'createdAt' | 'updatedAt'>,
  idToken: string,
): Promise<MatchWithMeta> {
  const payload = {
    ...input,
    startedAt: fsTimestamp(input.startedAt),
    completedAt: fsTimestamp(input.completedAt),
  };
  await fsCommit(
    [
      {
        update: {
          name: docResourceName(`matches/${input.id}`),
          fields: toFsFields(payload),
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
        currentDocument: { exists: false },
      },
    ],
    idToken,
  );
  const created = await findMatchById(input.id, idToken);
  if (!created) {
    throw new FirestoreRepoError('Match not found after creation.', 500, 'INTERNAL');
  }
  return created;
}

export async function updateMatchFields(
  matchId: string,
  patch: Partial<Omit<MatchDoc, 'id' | 'userId' | 'createdAt' | 'updatedAt'>>,
  idToken: string,
  options?: { expectedUpdateTime?: string },
): Promise<MatchWithMeta> {
  const fieldsToUpdate: Record<string, unknown> = {};
  const fieldPaths: string[] = [];

  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) {
      if (k === 'startedAt' || k === 'completedAt') {
        fieldsToUpdate[k] = fsTimestamp(v as string | null);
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
          fields: toFsFields(fieldsToUpdate),
        },
        updateMask: { fieldPaths },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: options?.expectedUpdateTime
          ? { exists: true, updateTime: options.expectedUpdateTime }
          : { exists: true },
      },
    ],
    idToken,
  );

  const updated = await findMatchById(matchId, idToken);
  if (!updated) {
    throw new FirestoreRepoError('Match not found after update.', 404, 'NOT_FOUND');
  }
  return updated;
}

export async function clearDeletedConnectionReferences(
  uid: string,
  connectionId: string,
  idToken: string,
): Promise<void> {
  const matches = await listUserMatches(uid, idToken, 100);
  const writes: FsWrite[] = [];

  for (const m of matches) {
    const patch: Record<string, unknown> = {};
    const paths: string[] = [];
    if (m.whiteConnectionId === connectionId) {
      patch.whiteConnectionId = null;
      paths.push('whiteConnectionId');
    }
    if (m.blackConnectionId === connectionId) {
      patch.blackConnectionId = null;
      paths.push('blackConnectionId');
    }
    if (paths.length === 1) {
      writes.push({
        update: {
          name: docResourceName(`matches/${m.id}`),
          fields: toFsFields(patch),
        },
        updateMask: { fieldPaths: paths },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { exists: true },
      });
    } else if (paths.length === 2) {
      // Null one field per write to stay aligned with Action 3 rules even on completed matches.
      writes.push({
        update: {
          name: docResourceName(`matches/${m.id}`),
          fields: toFsFields({ whiteConnectionId: null }),
        },
        updateMask: { fieldPaths: ['whiteConnectionId'] },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { exists: true },
      });
      writes.push({
        update: {
          name: docResourceName(`matches/${m.id}`),
          fields: toFsFields({ blackConnectionId: null }),
        },
        updateMask: { fieldPaths: ['blackConnectionId'] },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        currentDocument: { exists: true },
      });
    }
  }

  for (let i = 0; i < writes.length; i += 200) {
    await fsCommit(writes.slice(i, i + 200), idToken);
  }
}

// --- Moves (/matches/{matchId}/moves/{plyDocId}) ---

export async function listMatchMoves(
  matchId: string,
  idToken?: string | null,
): Promise<MoveDoc[]> {
  const items = await fsListCollection<MoveDoc>(
    `matches/${encodeURIComponent(matchId)}/moves`,
    idToken,
    310,
  );
  return items.map((item) => item.data).sort((a, b) => a.ply - b.ply);
}

/**
 * Atomically persists a validated chess move and advances the parent match document
 * in a single Firestore commit with existence + optimistic concurrency preconditions.
 */
export async function commitMoveAndMatchAtomically(params: {
  matchId: string;
  move: Omit<MoveDoc, 'createdAt'>;
  matchUpdate: {
    currentFen: string;
    pgn: string;
    turn: 'w' | 'b';
    moveCount: number;
    status: MatchStatus;
    result: MatchResult;
    resultReason: string | null;
    completedAt: string | null;
    errorMessage: null;
    errorMeta: null;
  };
  expectedMatchUpdateTime: string;
  idToken: string;
}): Promise<{ match: MatchWithMeta; move: MoveDoc }> {
  const moveKey = plyDocId(params.move.ply);
  const movePath = `matches/${params.matchId}/moves/${moveKey}`;
  const matchPath = `matches/${params.matchId}`;

  const matchTransforms: FsFieldTransform[] = [
    { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
  ];
  const matchFields: Record<string, unknown> = {
    currentFen: params.matchUpdate.currentFen,
    pgn: params.matchUpdate.pgn,
    turn: params.matchUpdate.turn,
    moveCount: params.matchUpdate.moveCount,
    status: params.matchUpdate.status,
    result: params.matchUpdate.result,
    resultReason: params.matchUpdate.resultReason,
    errorMessage: null,
    errorMeta: null,
  };
  const matchFieldPaths = Object.keys(matchFields);
  if (params.matchUpdate.completedAt !== null) {
    matchTransforms.push({ fieldPath: 'completedAt', setToServerValue: 'REQUEST_TIME' });
  } else {
    matchFields.completedAt = null;
    matchFieldPaths.push('completedAt');
  }

  const commitRes = await fsCommit(
    [
      {
        update: {
          name: docResourceName(movePath),
          fields: toFsFields(params.move),
        },
        updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
        // Guarantees the same ply can never be inserted twice even across concurrent runners.
        currentDocument: { exists: false },
      },
      {
        update: {
          name: docResourceName(matchPath),
          fields: toFsFields(matchFields),
        },
        updateMask: { fieldPaths: matchFieldPaths },
        updateTransforms: matchTransforms,
        // Optimistic concurrency guard: rejects stale board writes immediately.
        currentDocument: params.expectedMatchUpdateTime
          ? { exists: true, updateTime: params.expectedMatchUpdateTime }
          : { exists: true },
      },
    ],
    params.idToken,
  );

  const updatedMatch = await findMatchById(params.matchId, params.idToken);
  if (!updatedMatch) {
    throw new FirestoreRepoError('Match disappeared after move commit.', 500, 'INTERNAL');
  }
  const committedMove: MoveDoc = {
    ...params.move,
    createdAt: commitRes.commitTime,
  };
  return { match: updatedMatch, move: committedMove };
}

export async function deleteMatchWithMoves(
  matchId: string,
  idToken: string,
): Promise<void> {
  const moves = await listMatchMoves(matchId, idToken);
  const deleteWrites: FsWrite[] = moves.map((m) => ({
    delete: docResourceName(`matches/${matchId}/moves/${plyDocId(m.ply)}`),
  }));
  for (let i = 0; i < deleteWrites.length; i += 200) {
    await fsCommit(deleteWrites.slice(i, i + 200), idToken);
  }
  await fsCommit(
    [
      {
        delete: docResourceName(`matches/${matchId}`),
      },
    ],
    idToken,
  );
}

export async function deleteAllUserData(uid: string, idToken: string): Promise<void> {
  const matches = await listUserMatches(uid, idToken, 200);
  for (const m of matches) {
    await deleteMatchWithMoves(m.id, idToken);
  }
  const connections = await listUserConnections(uid, idToken);
  const connDeletes: FsWrite[] = connections.map((c) => ({
    delete: docResourceName(`users/${uid}/connections/${c.id}`),
  }));
  for (let i = 0; i < connDeletes.length; i += 200) {
    await fsCommit(connDeletes.slice(i, i + 200), idToken);
  }
  await fsCommit(
    [
      {
        delete: docResourceName(`users/${uid}`),
      },
    ],
    idToken,
  );
}
