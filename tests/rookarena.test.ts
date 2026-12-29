import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Chess } from 'chess.js';
import {
  decryptSecret,
  encryptSecret,
  maskApiKey,
  scrubSecrets,
} from '../server/crypto.ts';
import {
  FirestoreRepoError,
  clearDeletedConnectionReferences,
  commitMoveAndMatchAtomically,
  createConnectionDoc,
  createMatchDoc,
  deleteAllUserData,
  deleteConnectionDoc,
  deleteMatchWithMoves,
  ensureUserProfileDoc,
  findConnectionByIdForUser,
  findMatchById,
  listMatchMoves,
  listPublicMatches,
  listUserConnections,
  listUserMatches,
  plyDocId,
  resolveConnectionApiKey,
  setFirestoreFetchForTests,
  syncOwnerNameAcrossMatches,
  toConnectionDTO,
  toMatchDTO,
  toUserDTO,
  updateMatchFields,
  updateUserDisplayNameDoc,
  type FsValue,
} from '../server/firestoreRepo.ts';
import {
  abortMatch,
  determineGameEnd,
  pauseMatch,
  rebuildChessForMatch,
  reconcileMatchIfGameOver,
  startOrResumeMatch,
  validateAndNormalizeMove,
  waitForMatchRunner,
} from '../server/matchEngine.ts';
import {
  PROVIDER_REGISTRY,
  classifyProviderError,
  discoverProviderModels,
  extractMoveFromResponse,
  parseAnthropicModelsPayload,
  parseGeminiModelsPayload,
  parseOpenAICompatibleModelsPayload,
  parseOpenRouterModelsPayload,
  parseRetryAfterMs,
  requestProviderMove,
  testProviderConnection,
} from '../server/providers.ts';
import {
  UnsafeUrlError,
  assertSafeCustomBaseUrl,
  normalizeAndValidateCustomBaseUrl,
} from '../server/urlGuard.ts';
import { AI_PROVIDERS, INITIAL_FEN, PROVIDER_CATALOG } from '../shared/types.ts';

// --- Deterministic In-Memory Firestore REST Simulator ---
interface StoredFsDoc {
  name: string;
  fields: Record<string, FsValue>;
  createTime: string;
  updateTime: string;
}

function createMockFirestoreServer() {
  const store = new Map<string, StoredFsDoc>();
  let tick = 1;
  const nextTs = () => {
    const ms = Date.parse('2026-12-28T00:00:00.000Z') + tick++ * 10;
    return new Date(ms).toISOString();
  };

  const extractRelPath = (fullUrlOrName: string): string => {
    const marker = '/documents/';
    const idx = fullUrlOrName.indexOf(marker);
    if (idx === -1) return fullUrlOrName;
    const after = fullUrlOrName.slice(idx + marker.length);
    return after.split('?')[0].split(':')[0].split('/').map(decodeURIComponent).join('/');
  };

  const uidFromAuth = (headers: Headers): string | null => {
    const auth = headers.get('authorization');
    if (!auth || !auth.toLowerCase().startsWith('bearer ')) return null;
    const tok = auth.slice(7).trim();
    if (!tok) return null;
    // Test token format: "token:<uid>"
    if (tok.startsWith('token:')) return tok.slice(6);
    return tok;
  };

  const getFieldValue = (doc: StoredFsDoc, fieldPath: string): unknown => {
    const val = doc.fields[fieldPath];
    if (!val) return null;
    if ('nullValue' in val) return null;
    if ('booleanValue' in val) return val.booleanValue;
    if ('integerValue' in val) return Number(val.integerValue);
    if ('doubleValue' in val) return val.doubleValue;
    if ('timestampValue' in val) return val.timestampValue;
    if ('stringValue' in val) return val.stringValue;
    return val;
  };

  const matchesValue = (actual: unknown, fsVal: FsValue): boolean => {
    if ('booleanValue' in fsVal) return actual === fsVal.booleanValue;
    if ('stringValue' in fsVal) return actual === fsVal.stringValue;
    if ('integerValue' in fsVal) return actual === Number(fsVal.integerValue);
    if ('nullValue' in fsVal) return actual === null;
    return false;
  };

  const canReadDoc = (relPath: string, doc: StoredFsDoc, uid: string | null): boolean => {
    const parts = relPath.split('/');
    if (parts[0] === 'users') {
      return uid !== null && uid === parts[1];
    }
    if (parts[0] === 'matches' && parts.length === 2) {
      return getFieldValue(doc, 'isPublic') === true || (uid !== null && getFieldValue(doc, 'userId') === uid);
    }
    if (parts[0] === 'matches' && parts[2] === 'moves') {
      const parent = store.get(`matches/${parts[1]}`);
      if (!parent) return false;
      return getFieldValue(parent, 'isPublic') === true || (uid !== null && getFieldValue(parent, 'userId') === uid);
    }
    return false;
  };

  const canWriteDoc = (relPath: string, uid: string | null): boolean => {
    if (!uid) return false;
    const parts = relPath.split('/');
    if (parts[0] === 'users') return uid === parts[1];
    if (parts[0] === 'matches') {
      const parent = store.get(`matches/${parts[1]}`);
      if (!parent) return true; // create checked by caller
      return getFieldValue(parent, 'userId') === uid;
    }
    return false;
  };

  const jsonRes = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  const errorRes = (status: number, code: string, message: string) =>
    jsonRes({ error: { code: status, status: code, message } }, status);

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const uid = uidFromAuth(headers);

    // 1. Atomic commit endpoint
    if (urlStr.endsWith(':commit') && method === 'POST') {
      if (!uid) return errorRes(403, 'PERMISSION_DENIED', 'Missing authentication token.');
      const body = JSON.parse(String(init?.body || '{}')) as {
        writes: Array<{
          update?: { name: string; fields: Record<string, FsValue> };
          updateMask?: { fieldPaths: string[] };
          updateTransforms?: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }>;
          delete?: string;
          currentDocument?: { exists?: boolean; updateTime?: string };
        }>;
      };

      const commitTime = nextTs();
      // Validate ALL preconditions first (all-or-nothing atomicity)
      for (const w of body.writes) {
        const target = w.update?.name || w.delete || '';
        const relPath = extractRelPath(target);
        const existing = store.get(relPath);

        if (w.update && relPath.startsWith('matches/')) {
          const parentPath = `matches/${relPath.split('/')[1]}`;
          const parent = store.get(parentPath);
          if (parent && getFieldValue(parent, 'userId') !== uid) {
            return errorRes(403, 'PERMISSION_DENIED', 'Only the match owner can mutate this match.');
          }
          if (relPath.split('/').length === 2 && !parent && w.update.fields.userId?.stringValue !== uid) {
            return errorRes(403, 'PERMISSION_DENIED', 'Cannot create match for another user.');
          }
          // Enforce terminal state lock for gameplay/status/player updates
          if (parent && relPath.split('/').length === 2 && w.updateMask) {
            const st = getFieldValue(parent, 'status');
            if (st === 'completed' || st === 'aborted') {
              const allowedTerminalKeys = new Set(['isPublic', 'ownerName', 'whiteConnectionId', 'blackConnectionId']);
              const touchesLocked = w.updateMask.fieldPaths.some((k) => !allowedTerminalKeys.has(k));
              if (touchesLocked) {
                return errorRes(403, 'PERMISSION_DENIED', 'Terminal match state cannot be modified.');
              }
            }
          }
        } else if (!canWriteDoc(relPath, uid)) {
          return errorRes(403, 'PERMISSION_DENIED', 'Insufficient permissions.');
        }

        if (w.currentDocument?.exists === false && existing) {
          return errorRes(409, 'ALREADY_EXISTS', `Document already exists: ${relPath}`);
        }
        if (w.currentDocument?.exists === true && !existing) {
          return errorRes(404, 'NOT_FOUND', `Document not found: ${relPath}`);
        }
        if (w.currentDocument?.updateTime && existing && existing.updateTime !== w.currentDocument.updateTime) {
          return errorRes(
            409,
            'FAILED_PRECONDITION',
            `Optimistic concurrency mismatch on ${relPath}`,
          );
        }
      }

      // Apply writes atomically
      const writeResults: Array<{ updateTime: string }> = [];
      for (const w of body.writes) {
        if (w.delete) {
          store.delete(extractRelPath(w.delete));
          writeResults.push({ updateTime: commitTime });
          continue;
        }
        if (w.update) {
          const relPath = extractRelPath(w.update.name);
          const existing = store.get(relPath);
          const nextFields: Record<string, FsValue> = existing ? { ...existing.fields } : {};
          if (w.updateMask?.fieldPaths) {
            for (const key of w.updateMask.fieldPaths) {
              if (key in w.update.fields) {
                nextFields[key] = w.update.fields[key];
              }
            }
          } else {
            Object.assign(nextFields, w.update.fields);
          }
          for (const tr of w.updateTransforms ?? []) {
            if (tr.setToServerValue === 'REQUEST_TIME') {
              nextFields[tr.fieldPath] = { timestampValue: commitTime };
            }
          }
          store.set(relPath, {
            name: w.update.name,
            fields: nextFields,
            createTime: existing?.createTime || commitTime,
            updateTime: commitTime,
          });
          writeResults.push({ updateTime: commitTime });
        }
      }

      return jsonRes({ commitTime, writeResults });
    }

    // 2. Structured query endpoint (root & subcollection)
    if (urlStr.endsWith(':runQuery') && method === 'POST') {
      const parentPrefix = urlStr.includes('/documents/users/')
        ? `${extractRelPath(urlStr)}/`
        : '';
      const body = JSON.parse(String(init?.body || '{}')) as {
        structuredQuery?: {
          from?: Array<{ collectionId: string }>;
          where?: { fieldFilter?: { field: { fieldPath: string }; op: string; value: FsValue } };
          limit?: number;
        };
      };
      const colId = body.structuredQuery?.from?.[0]?.collectionId;
      const filter = body.structuredQuery?.where?.fieldFilter;
      const limit = body.structuredQuery?.limit ?? 100;
      const results: Array<{ document: StoredFsDoc }> = [];

      for (const [relPath, doc] of store.entries()) {
        if (parentPrefix) {
          if (!relPath.startsWith(parentPrefix)) continue;
          const rest = relPath.slice(parentPrefix.length);
          const parts = rest.split('/');
          if (parts.length !== 2 || parts[0] !== colId) continue;
        } else {
          const parts = relPath.split('/');
          if (parts.length !== 2 || parts[0] !== colId) continue;
        }
        if (!canReadDoc(relPath, doc, uid)) continue;
        if (filter && !matchesValue(getFieldValue(doc, filter.field.fieldPath), filter.value)) {
          continue;
        }
        results.push({ document: doc });
        if (results.length >= limit) break;
      }

      return jsonRes(results.length > 0 ? results : [{ readTime: nextTs() }]);
    }

    // 3. Collection list or document GET
    if (method === 'GET') {
      const relPath = extractRelPath(urlStr);
      const parts = relPath.split('/').filter(Boolean);
      const isCollection = parts.length % 2 === 1;

      if (isCollection) {
        const prefix = `${relPath}/`;
        const docs: StoredFsDoc[] = [];
        for (const [k, doc] of store.entries()) {
          if (!k.startsWith(prefix)) continue;
          if (k.slice(prefix.length).includes('/')) continue;
          if (!canReadDoc(k, doc, uid)) {
            return errorRes(403, 'PERMISSION_DENIED', 'Missing or insufficient permissions.');
          }
          docs.push(doc);
        }
        return jsonRes({ documents: docs });
      }

      const doc = store.get(relPath);
      if (!doc) {
        if (relPath.startsWith('matches/') && !uid) {
          return errorRes(404, 'NOT_FOUND', 'Document not found.');
        }
        return errorRes(404, 'NOT_FOUND', 'Document not found.');
      }
      if (!canReadDoc(relPath, doc, uid)) {
        return errorRes(403, 'PERMISSION_DENIED', 'Missing or insufficient permissions.');
      }
      return jsonRes(doc);
    }

    return errorRes(400, 'INVALID_ARGUMENT', `Unhandled mock Firestore request: ${method} ${urlStr}`);
  }) as typeof fetch;

  return { mockFetch, store };
}

async function withMockFirestore<T>(fn: (store: Map<string, StoredFsDoc>) => Promise<T>): Promise<T> {
  const { mockFetch, store } = createMockFirestoreServer();
  setFirestoreFetchForTests(mockFetch);
  try {
    return await fn(store);
  } finally {
    setFirestoreFetchForTests(null);
  }
}

describe('RookArena crypto & secret handling', () => {
  it('encrypts and decrypts BYOK API keys with AES-256-GCM', () => {
    const fakeKey = 'AIzaSyTestSecretKeyExample1234567890';
    const sealed = encryptSecret(fakeKey);
    assert.notEqual(sealed.encryptedKey, fakeKey);
    assert.ok(sealed.iv.length > 0);
    assert.ok(sealed.authTag.length > 0);
    const opened = decryptSecret(sealed.encryptedKey, sealed.iv, sealed.authTag);
    assert.equal(opened, fakeKey);
  });

  it('rejects tampered ciphertext', () => {
    const sealed = encryptSecret('sk-test-tamper-check-000011112222');
    const badTag = Buffer.from(sealed.authTag, 'base64');
    badTag[0] ^= 0xff;
    assert.throws(() => decryptSecret(sealed.encryptedKey, sealed.iv, badTag.toString('base64')));
  });

  it('masks API keys and scrubs secrets across all 8 provider formats', () => {
    assert.equal(maskApiKey('sk-proj-abcdef9876'), '••••9876');
    const sample = [
      'AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456',
      'sk-ant-api03-1234567890abcdef123456',
      'sk-or-v1-1234567890abcdef123456',
      'gsk_1234567890abcdef123456',
      'xai-1234567890abcdef123456',
      'csk-1234567890abcdef123456',
      'Bearer custom-secret-token',
    ].join(' ');
    const scrubbed = scrubSecrets(sample, ['custom-secret-token']);
    assert.ok(!scrubbed.includes('AIzaSy'));
    assert.ok(!scrubbed.includes('sk-ant-'));
    assert.ok(!scrubbed.includes('sk-or-'));
    assert.ok(!scrubbed.includes('gsk_'));
    assert.ok(!scrubbed.includes('xai-'));
    assert.ok(!scrubbed.includes('csk-'));
    assert.ok(!scrubbed.includes('custom-secret-token'));
  });
});

describe('RookArena 8-provider registry & model discovery parsers', () => {
  it('registers all 8 cloud providers with distinct official HTTPS endpoints plus Custom Provider', () => {
    assert.equal(AI_PROVIDERS.length, 9);
    const hosts = new Set<string>();
    for (const id of AI_PROVIDERS) {
      const meta = PROVIDER_CATALOG[id];
      const adapter = PROVIDER_REGISTRY[id];
      assert.ok(meta && adapter);
      if (id === 'custom') {
        assert.equal(meta.requiresBaseUrl, true);
        assert.equal(meta.requiresApiKey, false);
        continue;
      }
      const modelsUrl = new URL(adapter.modelsUrl);
      assert.equal(modelsUrl.protocol, 'https:');
      assert.ok(!hosts.has(modelsUrl.host), `Expected distinct host for ${id}`);
      hosts.add(modelsUrl.host);
    }
  });

  it('parses OpenRouter models with honest free vs paid pricing', () => {
    const models = parseOpenRouterModelsPayload({
      data: [
        {
          id: 'vendor/free-model:free',
          name: 'Free Model',
          context_length: 32768,
          architecture: { output_modalities: ['text'] },
          pricing: { prompt: '0', completion: '0' },
          supported_parameters: ['response_format'],
        },
        {
          id: 'vendor/paid-model',
          name: 'Paid Model',
          context_length: 128000,
          architecture: { output_modalities: ['text'] },
          pricing: { prompt: '0.000001', completion: '0.000002' },
          supported_parameters: [],
        },
        {
          id: 'vendor/image-only',
          name: 'Image Model',
          architecture: { output_modalities: ['image'] },
          pricing: { prompt: '0', completion: '0' },
        },
      ],
    });
    assert.equal(models.length, 2);
    assert.equal(models[0].id, 'vendor/free-model:free');
    assert.equal(models[0].pricingTier, 'free');
    assert.equal(models[1].id, 'vendor/paid-model');
    assert.equal(models[1].pricingTier, 'paid');
    assert.equal(models[1].promptPricePer1M, 1);
    assert.equal(models[1].completionPricePer1M, 2);
  });

  it('parses Gemini, Anthropic, and OpenAI-compatible discovery payloads cleanly', () => {
    const gemini = parseGeminiModelsPayload({
      models: [
        {
          name: 'models/gemini-helium',
          displayName: 'Gemini Helium',
          supportedGenerationMethods: ['generateContent'],
          inputTokenLimit: 1000000,
        },
        {
          name: 'models/text-embedding-004',
          displayName: 'Embedding',
          supportedGenerationMethods: ['embedContent'],
        },
      ],
    });
    assert.equal(gemini.length, 1);
    assert.equal(gemini[0].id, 'gemini-helium');
    assert.equal(gemini[0].pricingTier, 'unknown');

    const anthropic = parseAnthropicModelsPayload({
      data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet 4' }],
    });
    assert.equal(anthropic.length, 1);
    assert.equal(anthropic[0].pricingTier, 'paid');

    const groq = parseOpenAICompatibleModelsPayload('groq', {
      data: [
        { id: 'llama-3.3-70b-versatile', active: true, context_window: 131072 },
        { id: 'whisper-large-v3', active: true },
        { id: 'old-model', active: false },
      ],
    });
    assert.equal(groq.length, 1);
    assert.equal(groq[0].id, 'llama-3.3-70b-versatile');
    assert.equal(groq[0].pricingTier, 'unknown');
  });
});

describe('RookArena chess rules & checkmate/draw safeguards', () => {
  it('accepts valid SAN, case-insensitive SAN, and UCI moves and rejects illegal moves', () => {
    const chess = new Chess();
    assert.equal(validateAndNormalizeMove(chess, 'e4')?.san, 'e4');
    assert.equal(validateAndNormalizeMove(chess, 'e7e5')?.san, 'e5');
    assert.equal(validateAndNormalizeMove(chess, 'nf3')?.san, 'Nf3');
    assert.equal(validateAndNormalizeMove(chess, 'Qxh8'), null);
    assert.equal(validateAndNormalizeMove(chess, 'not-a-move'), null);
  });

  it('detects Fool’s Mate, Scholar’s Mate, and accepts omitted/mismatched check suffixes', () => {
    const fools = new Chess();
    fools.move('f3');
    fools.move('e5');
    fools.move('g4');
    assert.equal(validateAndNormalizeMove(fools, 'Qh4+')?.san, 'Qh4#');
    assert.equal(determineGameEnd(fools, 160, 4)?.result, '0-1');

    const scholars = new Chess();
    scholars.move('e4');
    scholars.move('e5');
    scholars.move('Bc4');
    scholars.move('Nc6');
    scholars.move('Qh5');
    scholars.move('Nf6');
    assert.equal(validateAndNormalizeMove(scholars, 'Qxf7')?.san, 'Qxf7#');
    assert.equal(determineGameEnd(scholars, 160, 7)?.result, '1-0');
  });

  it('detects stalemate, insufficient material, threefold repetition, fifty-move, and max-plies draw', () => {
    const stalemate = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    assert.match(determineGameEnd(stalemate, 160, 20)?.reason || '', /stalemate/i);

    const kVsK = new Chess('8/8/8/4k3/8/8/8/4K3 w - - 0 1');
    assert.equal(determineGameEnd(kVsK, 160, 50)?.reason, 'Draw by insufficient material.');

    const rep = new Chess();
    for (let i = 0; i < 2; i++) {
      rep.move('Nf3');
      rep.move('Nf6');
      rep.move('Ng1');
      rep.move('Ng8');
    }
    assert.equal(determineGameEnd(rep, 160, 8)?.reason, 'Draw by threefold repetition.');

    const fifty = new Chess('8/8/8/4k3/8/8/4R3/4K3 w - - 100 60');
    assert.equal(determineGameEnd(fifty, 160, 120)?.reason, 'Draw by fifty-move rule.');

    assert.match(determineGameEnd(new Chess(), 60, 60)?.reason || '', /60 plies/);
  });

  it('extracts moves from JSON, fenced JSON, think-wrapped reasoning, and bare SAN', () => {
    assert.equal(extractMoveFromResponse('{"move": "Nf3", "rationale": "Develops knight."}').move, 'Nf3');
    assert.equal(extractMoveFromResponse('```json\n{"move": "d4"}\n```').move, 'd4');
    assert.equal(extractMoveFromResponse('<think>consider e4</think>\n{"move":"e4"}').move, 'e4');
    assert.equal(extractMoveFromResponse('e4').move, 'e4');
    assert.throws(() => extractMoveFromResponse(''));
  });
});

describe('RookArena rate-limit & quota error classification', () => {
  it('parses Retry-After headers, provider reset headers, and body retry hints', () => {
    assert.equal(parseRetryAfterMs(new Headers({ 'retry-after': '12' })), 12000);
    assert.equal(parseRetryAfterMs(new Headers({ 'x-ratelimit-reset-tokens': '1m23s' })), 83000);
    assert.equal(parseRetryAfterMs(null, 'Please retry in 42.5s.'), 42500);
    assert.equal(parseRetryAfterMs(null, '{"retryDelay":"30s"}'), 30000);
  });

  it('distinguishes daily quota exhaustion from transient RPM/TPM limits across providers', () => {
    const geminiDaily = classifyProviderError({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      status: 429,
      rawMessage: 'RESOURCE_EXHAUSTED: GenerateRequestsPerDayPerProjectPerModel-FreeTier limit: 20. Please retry in 14m.',
    });
    assert.equal(geminiDaily.kind, 'quota_exhausted');
    assert.equal(geminiDaily.isDailyQuota, true);

    const groqRpm = classifyProviderError({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      status: 429,
      rawMessage: 'Rate limit reached for requests per min (RPM): Limit 30.',
      headers: new Headers({ 'retry-after': '8' }),
    });
    assert.equal(groqRpm.kind, 'rate_limit');
    assert.equal(groqRpm.isDailyQuota, false);

    const deepseek402 = classifyProviderError({
      provider: 'deepseek',
      model: 'deepseek-chat',
      status: 402,
      rawMessage: 'Insufficient Balance',
    });
    assert.equal(deepseek402.kind, 'quota_exhausted');
  });

  it('classifies auth and model-not-found errors and scrubs API keys', () => {
    const fakeKey = 'sk-or-v1-supersecretkeyvalue123456';
    const authErr = classifyProviderError({
      provider: 'openrouter',
      model: 'openai/gpt-4o-mini',
      status: 401,
      rawMessage: `Invalid API key ${fakeKey}`,
      apiKey: fakeKey,
    });
    assert.equal(authErr.kind, 'auth');
    assert.ok(!authErr.message.includes('supersecretkeyvalue'));
  });
});

describe('RookArena Custom Provider URL safety & independent routing', () => {
  it('normalizes valid external URLs and rejects private, loopback, metadata, or malformed URLs', async () => {
    assert.equal(
      normalizeAndValidateCustomBaseUrl('https://gemma-kaggle.trycloudflare.com/v1/'),
      'https://gemma-kaggle.trycloudflare.com/v1',
    );
    assert.equal(
      normalizeAndValidateCustomBaseUrl('https://ollama.example.org/v1/chat/completions'),
      'https://ollama.example.org/v1',
    );

    const blockedUrls = [
      'http://localhost:11434/v1',
      'http://127.0.0.1:11434/v1',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.5:8080/v1',
      'http://192.168.1.1:11434/v1',
      'http://[::1]:11434/v1',
      'http://metadata.google.internal/computeMetadata/v1',
      'ftp://example.com/v1',
    ];
    for (const url of blockedUrls) {
      await assert.rejects(() => assertSafeCustomBaseUrl(url), UnsafeUrlError);
    }
  });

  it('routes two distinct Custom Provider Base URLs independently', async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url: urlStr, auth: new Headers(init?.headers).get('authorization') });
      if (urlStr.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: urlStr.includes('93.184') ? 'gemma2:9b' : 'gpt-oss:20b' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: `{"move":"${urlStr.includes('93.184') ? 'e4' : 'e5'}"}` } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const disc = await discoverProviderModels('custom', '', {
        baseUrl: 'https://93.184.216.34/v1',
        defaultModel: 'gemma2:9b',
        forceRefresh: true,
        cacheKey: 'test:fs-custom',
      });
      assert.equal(disc.models[0]?.id, 'gemma2:9b');

      const testRes = await testProviderConnection('custom', '', {
        baseUrl: 'https://93.184.216.34/v1',
        defaultModel: 'gemma2:9b',
      });
      assert.equal(testRes.ok, true);

      const moveW = await requestProviderMove({
        provider: 'custom',
        apiKey: '',
        model: 'gemma2:9b',
        color: 'w',
        fen: INITIAL_FEN,
        boardAscii: '',
        pgn: '',
        legalMoves: ['e4', 'd4'],
        inCheck: false,
        ply: 0,
        baseUrl: 'https://93.184.216.34/v1',
      });
      const moveB = await requestProviderMove({
        provider: 'custom',
        apiKey: 'secret-colab-key-1234',
        model: 'gpt-oss:20b',
        color: 'b',
        fen: INITIAL_FEN,
        boardAscii: '',
        pgn: '1. e4',
        legalMoves: ['e5', 'c5'],
        inCheck: false,
        ply: 1,
        baseUrl: 'https://1.1.1.1/v1',
      });
      assert.equal(moveW.move, 'e4');
      assert.equal(moveB.move, 'e5');
      assert.equal(calls.find((c) => c.url.includes('93.184') && c.url.endsWith('/chat/completions'))?.auth, null);
      assert.equal(
        calls.find((c) => c.url.includes('1.1.1.1') && c.url.endsWith('/chat/completions'))?.auth,
        'Bearer secret-colab-key-1234',
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('RookArena Cloud Firestore repository & match engine (zero SQLite)', () => {
  it('creates Google user profiles, preserves custom displayName across logins, and syncs ownerName on matches', async () => {
    await withMockFirestore(async () => {
      const aliceTok = 'token:uid_alice';
      const first = await ensureUserProfileDoc(
        {
          uid: 'uid_alice',
          email: 'alice@gmail.com',
          displayName: 'Alice Google',
          photoURL: 'https://lh3.googleusercontent.com/a/alice1',
        },
        aliceTok,
      );
      assert.equal(first.uid, 'uid_alice');
      assert.equal(first.displayName, 'Alice Google');

      const renamed = await updateUserDisplayNameDoc('uid_alice', 'Queen Alice', aliceTok);
      assert.equal(renamed.displayName, 'Queen Alice');

      // Subsequent login without syncDisplayName preserves custom displayName
      const second = await ensureUserProfileDoc(
        {
          uid: 'uid_alice',
          email: 'alice@gmail.com',
          displayName: 'Alice Google',
          photoURL: 'https://lh3.googleusercontent.com/a/alice2',
          syncDisplayName: false,
        },
        aliceTok,
      );
      assert.equal(second.displayName, 'Queen Alice');
      assert.equal(second.photoURL, 'https://lh3.googleusercontent.com/a/alice2');

      const dto = toUserDTO(second);
      assert.equal(dto.uid, 'uid_alice');
      assert.equal('password' in dto, false);

      await createMatchDoc(
        {
          id: 'match-owner-sync',
          userId: 'uid_alice',
          ownerName: 'Old Host Name',
          title: 'Sync Host Test',
          isPublic: true,
          status: 'waiting',
          whiteConnectionId: null,
          whiteProvider: 'openai',
          whiteModel: 'gpt-4o-mini',
          whiteLabel: 'OAI',
          whiteFallbackConnectionId: null,
          whiteFallbackProvider: null,
          whiteFallbackModel: null,
          whiteFallbackLabel: null,
          blackConnectionId: null,
          blackProvider: 'groq',
          blackModel: 'llama-3.3-70b-versatile',
          blackLabel: 'Groq',
          blackFallbackConnectionId: null,
          blackFallbackProvider: null,
          blackFallbackModel: null,
          blackFallbackLabel: null,
          moveDelayMs: 400,
          maxPlies: 120,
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
        aliceTok,
      );
      await syncOwnerNameAcrossMatches('uid_alice', 'Queen Alice', aliceTok);
      const refreshed = await findMatchById('match-owner-sync', aliceTok);
      assert.equal(refreshed?.doc.ownerName, 'Queen Alice');
    });
  });

  it('isolates AI connections per owner, strips encrypted keys, protects Custom Provider baseUrl, and filters public matches', async () => {
    await withMockFirestore(async () => {
      const aliceTok = 'token:uid_alice';
      const bobTok = 'token:uid_bob';
      const sealed = encryptSecret('sk-or-alice-secret-key-9999');

      const openrouter = await createConnectionDoc(
        'uid_alice',
        {
          id: 'conn-alice-or',
          provider: 'openrouter',
          label: 'Alice OR',
          baseUrl: null,
          defaultModel: null,
          encryptedKey: sealed.encryptedKey,
          iv: sealed.iv,
          authTag: sealed.authTag,
          keyHint: '••••9999',
        },
        aliceTok,
      );
      const customNoKey = await createConnectionDoc(
        'uid_alice',
        {
          id: 'conn-alice-custom',
          provider: 'custom',
          label: 'Kaggle Gemma',
          baseUrl: 'https://93.184.216.34/v1',
          defaultModel: 'gemma2:9b',
          encryptedKey: '',
          iv: '',
          authTag: '',
          keyHint: 'No key',
        },
        aliceTok,
      );

      assert.equal(resolveConnectionApiKey(customNoKey), '');
      assert.equal(resolveConnectionApiKey(openrouter), 'sk-or-alice-secret-key-9999');
      const connDto = toConnectionDTO(openrouter);
      assert.equal('encryptedKey' in connDto, false);
      assert.equal('authTag' in connDto, false);
      assert.equal(connDto.keyHint, '••••9999');

      const aliceConns = await listUserConnections('uid_alice', aliceTok);
      assert.equal(aliceConns.length, 2);

      // Cross-user read must be denied by Firestore rules
      await assert.rejects(
        () => findConnectionByIdForUser('uid_alice', 'conn-alice-or', bobTok),
        (err: unknown) => err instanceof FirestoreRepoError && err.httpStatus === 403,
      );

      await createMatchDoc(
        {
          id: 'm-public-custom',
          userId: 'uid_alice',
          ownerName: 'Alice',
          title: 'Public Custom',
          isPublic: true,
          status: 'waiting',
          whiteConnectionId: customNoKey.id,
          whiteProvider: 'custom',
          whiteModel: 'gemma2:9b',
          whiteLabel: 'Kaggle Gemma',
          whiteFallbackConnectionId: null,
          whiteFallbackProvider: null,
          whiteFallbackModel: null,
          whiteFallbackLabel: null,
          blackConnectionId: openrouter.id,
          blackProvider: 'openrouter',
          blackModel: 'meta-llama/llama-3.3-70b-instruct:free',
          blackLabel: 'Alice OR',
          blackFallbackConnectionId: null,
          blackFallbackProvider: null,
          blackFallbackModel: null,
          blackFallbackLabel: null,
          moveDelayMs: 400,
          maxPlies: 160,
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
        aliceTok,
      );
      await createMatchDoc(
        {
          id: 'm-private',
          userId: 'uid_alice',
          ownerName: 'Alice',
          title: 'Private Test',
          isPublic: false,
          status: 'waiting',
          whiteConnectionId: openrouter.id,
          whiteProvider: 'openrouter',
          whiteModel: 'openai/gpt-4o-mini',
          whiteLabel: 'Alice OR',
          whiteFallbackConnectionId: null,
          whiteFallbackProvider: null,
          whiteFallbackModel: null,
          whiteFallbackLabel: null,
          blackConnectionId: openrouter.id,
          blackProvider: 'openrouter',
          blackModel: 'openai/gpt-4o-mini',
          blackLabel: 'Alice OR',
          blackFallbackConnectionId: null,
          blackFallbackProvider: null,
          blackFallbackModel: null,
          blackFallbackLabel: null,
          moveDelayMs: 400,
          maxPlies: 160,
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
        aliceTok,
      );

      // Unauthenticated spectator sees only public match, and never leaks baseUrl or secrets
      const pubMatches = await listPublicMatches();
      assert.equal(pubMatches.length, 1);
      assert.equal(pubMatches[0].id, 'm-public-custom');
      const pubDto = toMatchDTO(pubMatches[0]);
      assert.equal('baseUrl' in pubDto, false);
      assert.equal(JSON.stringify(pubDto).includes('93.184.216.34'), false);

      await assert.rejects(
        () => findMatchById('m-private', null),
        (err: unknown) => err instanceof FirestoreRepoError && err.httpStatus === 403,
      );

      // Deleting a connection clears match references cleanly
      await clearDeletedConnectionReferences('uid_alice', customNoKey.id, aliceTok);
      await deleteConnectionDoc('uid_alice', customNoKey.id, aliceTok);
      const afterClear = await findMatchById('m-public-custom', aliceTok);
      assert.equal(afterClear?.doc.whiteConnectionId, null);
    });
  });

  it('commits Scholar’s Mate end-to-end via AI-vs-AI loop, locks terminal state, and cleans up subcollection moves on delete', async () => {
    const originalFetch = globalThis.fetch;
    await withMockFirestore(async (store) => {
      const aliceTok = 'token:uid_chess';
      const sealed = encryptSecret('sk-test-scholar-key-123456');
      const conn = await createConnectionDoc(
        'uid_chess',
        {
          id: 'conn-scholar',
          provider: 'custom',
          label: 'Mock AI',
          baseUrl: 'https://93.184.216.34/v1',
          defaultModel: 'mock-gm',
          encryptedKey: sealed.encryptedKey,
          iv: sealed.iv,
          authTag: sealed.authTag,
          keyHint: '••••3456',
        },
        aliceTok,
      );

      await createMatchDoc(
        {
          id: 'm-scholar',
          userId: 'uid_chess',
          ownerName: 'Host',
          title: 'Scholar Mate Live',
          isPublic: true,
          status: 'waiting',
          whiteConnectionId: conn.id,
          whiteProvider: 'custom',
          whiteModel: 'mock-gm',
          whiteLabel: 'Mock AI',
          whiteFallbackConnectionId: null,
          whiteFallbackProvider: null,
          whiteFallbackModel: null,
          whiteFallbackLabel: null,
          blackConnectionId: conn.id,
          blackProvider: 'custom',
          blackModel: 'mock-gm',
          blackLabel: 'Mock AI',
          blackFallbackConnectionId: null,
          blackFallbackProvider: null,
          blackFallbackModel: null,
          blackFallbackLabel: null,
          moveDelayMs: 400,
          maxPlies: 80,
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
        aliceTok,
      );

      const script = ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7'];
      let cursor = 0;
      const fsFetch = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr.includes('firestore.googleapis.com')) {
          return fsFetch(input, init);
        }
        const mv = script[cursor++] ?? 'e4';
        return new Response(
          JSON.stringify({ choices: [{ message: { content: `{"move":"${mv}","rationale":"Planned move ${mv}."}` } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch;

      await startOrResumeMatch('m-scholar', aliceTok);
      await waitForMatchRunner('m-scholar');

      const finalMatch = await findMatchById('m-scholar', aliceTok);
      assert.equal(finalMatch?.doc.status, 'completed');
      assert.equal(finalMatch?.doc.result, '1-0');
      assert.match(finalMatch?.doc.resultReason || '', /Checkmate/i);
      assert.equal(finalMatch?.doc.moveCount, 7);

      const moves = await listMatchMoves('m-scholar', null);
      assert.equal(moves.length, 7);
      assert.equal(moves[6].san, 'Qxf7#');
      assert.ok(store.has(`matches/m-scholar/moves/${plyDocId(7)}`));

      // Terminal state lock: pause/abort preserve completed; start throws
      assert.equal((await pauseMatch('m-scholar', aliceTok)).status, 'completed');
      assert.equal((await abortMatch('m-scholar', aliceTok)).result, '1-0');
      await assert.rejects(() => startOrResumeMatch('m-scholar', aliceTok), /already completed/i);

      // Rebuilding Chess from persisted Firestore docs alone (server-restart simulation)
      const rebuilt = rebuildChessForMatch(finalMatch!.doc, moves);
      assert.equal(rebuilt.isCheckmate(), true);

      // Deleting match cleans up subcollection moves completely
      await deleteMatchWithMoves('m-scholar', aliceTok);
      assert.equal(store.has('matches/m-scholar'), false);
      assert.equal(store.has(`matches/m-scholar/moves/${plyDocId(1)}`), false);
      assert.equal(store.has(`matches/m-scholar/moves/${plyDocId(7)}`), false);
    });
    globalThis.fetch = originalFetch;
  });

  it('promotes fallback automatically on 429 daily quota exhaustion while preserving board state', async () => {
    const originalFetch = globalThis.fetch;
    await withMockFirestore(async () => {
      const uid = 'uid_fb';
      const tok = `token:${uid}`;
      const sealed = encryptSecret('sk-test-fallback-key-123456');

      const primary = await createConnectionDoc(
        uid,
        {
          id: 'conn-primary',
          provider: 'custom',
          label: 'Primary',
          baseUrl: 'https://93.184.216.34/v1',
          defaultModel: 'primary-model',
          encryptedKey: sealed.encryptedKey,
          iv: sealed.iv,
          authTag: sealed.authTag,
          keyHint: '••••3456',
        },
        tok,
      );
      const backup = await createConnectionDoc(
        uid,
        {
          id: 'conn-backup',
          provider: 'custom',
          label: 'Backup',
          baseUrl: 'https://1.1.1.1/v1',
          defaultModel: 'backup-model',
          encryptedKey: sealed.encryptedKey,
          iv: sealed.iv,
          authTag: sealed.authTag,
          keyHint: '••••3456',
        },
        tok,
      );

      await createMatchDoc(
        {
          id: 'm-fb-live',
          userId: uid,
          ownerName: 'FB Host',
          title: 'Fallback Test',
          isPublic: true,
          status: 'waiting',
          whiteConnectionId: primary.id,
          whiteProvider: 'custom',
          whiteModel: 'primary-model',
          whiteLabel: 'Primary',
          whiteFallbackConnectionId: backup.id,
          whiteFallbackProvider: 'custom',
          whiteFallbackModel: 'backup-model',
          whiteFallbackLabel: 'Backup',
          blackConnectionId: backup.id,
          blackProvider: 'custom',
          blackModel: 'backup-model',
          blackLabel: 'Backup',
          blackFallbackConnectionId: null,
          blackFallbackProvider: null,
          blackFallbackModel: null,
          blackFallbackLabel: null,
          moveDelayMs: 400,
          maxPlies: 20,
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
        tok,
      );

      const fsFetch = globalThis.fetch;
      let moveCalls = 0;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr.includes('firestore.googleapis.com')) {
          return fsFetch(input, init);
        }
        if (urlStr.includes('93.184.216.34')) {
          return new Response(
            JSON.stringify({ error: { message: 'Daily request quota (RPD) exhausted' } }),
            { status: 429, headers: { 'content-type': 'application/json' } },
          );
        }
        moveCalls += 1;
        // Play 1 move then pause immediately so test finishes fast
        if (moveCalls === 1) {
          setTimeout(() => {
            void pauseMatch('m-fb-live', tok);
          }, 50);
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: `{"move":"${moveCalls === 1 ? 'e4' : 'e5'}"}` } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch;

      await startOrResumeMatch('m-fb-live', tok);
      await waitForMatchRunner('m-fb-live');

      const after = await findMatchById('m-fb-live', tok);
      assert.equal(after?.doc.whiteConnectionId, backup.id);
      assert.equal(after?.doc.whiteModel, 'backup-model');
      assert.equal(after?.doc.whiteFallbackConnectionId, null);
      assert.ok((after?.doc.moveCount ?? 0) >= 1);
      const moves = await listMatchMoves('m-fb-live', tok);
      assert.equal(moves[0].san, 'e4');
      assert.equal(moves[0].model, 'backup-model');
    });
    globalThis.fetch = originalFetch;
  });

  it('prevents concurrent ply collisions with atomic optimistic concurrency and handles two concurrent matches', async () => {
    await withMockFirestore(async () => {
      const tok = 'token:uid_conc';
      const mkMatch = (id: string) =>
        createMatchDoc(
          {
            id,
            userId: 'uid_conc',
            ownerName: 'Conc',
            title: `Match ${id}`,
            isPublic: true,
            status: 'waiting',
            whiteConnectionId: null,
            whiteProvider: 'openai',
            whiteModel: 'gpt-4o-mini',
            whiteLabel: 'OAI',
            whiteFallbackConnectionId: null,
            whiteFallbackProvider: null,
            whiteFallbackModel: null,
            whiteFallbackLabel: null,
            blackConnectionId: null,
            blackProvider: 'anthropic',
            blackModel: 'claude-sonnet-4',
            blackLabel: 'Claude',
            blackFallbackConnectionId: null,
            blackFallbackProvider: null,
            blackFallbackModel: null,
            blackFallbackLabel: null,
            moveDelayMs: 400,
            maxPlies: 100,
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
          tok,
        );

      const m1 = await mkMatch('m-conc-1');
      const m2 = await mkMatch('m-conc-2');
      await updateMatchFields('m-conc-1', { status: 'running' }, tok, { expectedUpdateTime: m1.updateTime });
      await updateMatchFields('m-conc-2', { status: 'running' }, tok, { expectedUpdateTime: m2.updateTime });
      const latest1 = (await findMatchById('m-conc-1', tok))!;
      const latest2 = (await findMatchById('m-conc-2', tok))!;

      const c1 = new Chess();
      const mv1 = c1.move('e4');
      const c2 = new Chess();
      const mv2 = c2.move('d4');

      // Two distinct matches commit ply 1 simultaneously without interfering
      await Promise.all([
        commitMoveAndMatchAtomically({
          matchId: 'm-conc-1',
          move: {
            id: 'mv-1a',
            matchId: 'm-conc-1',
            ply: 1,
            color: 'w',
            san: mv1.san,
            uci: 'e2e4',
            fromSq: 'e2',
            toSq: 'e4',
            promotion: null,
            fenAfter: c1.fen(),
            provider: 'openai',
            model: 'gpt-4o-mini',
            latencyMs: 120,
            attempts: 1,
            rationale: null,
          },
          matchUpdate: {
            currentFen: c1.fen(),
            pgn: c1.pgn(),
            turn: 'b',
            moveCount: 1,
            status: 'running',
            result: null,
            resultReason: null,
            completedAt: null,
            errorMessage: null,
            errorMeta: null,
          },
          expectedMatchUpdateTime: latest1.updateTime,
          idToken: tok,
        }),
        commitMoveAndMatchAtomically({
          matchId: 'm-conc-2',
          move: {
            id: 'mv-2a',
            matchId: 'm-conc-2',
            ply: 1,
            color: 'w',
            san: mv2.san,
            uci: 'd2d4',
            fromSq: 'd2',
            toSq: 'd4',
            promotion: null,
            fenAfter: c2.fen(),
            provider: 'anthropic',
            model: 'claude-sonnet-4',
            latencyMs: 150,
            attempts: 1,
            rationale: null,
          },
          matchUpdate: {
            currentFen: c2.fen(),
            pgn: c2.pgn(),
            turn: 'b',
            moveCount: 1,
            status: 'running',
            result: null,
            resultReason: null,
            completedAt: null,
            errorMessage: null,
            errorMeta: null,
          },
          expectedMatchUpdateTime: latest2.updateTime,
          idToken: tok,
        }),
      ]);

      // Racing a stale duplicate ply 1 onto m-conc-1 MUST fail atomically
      await assert.rejects(
        () =>
          commitMoveAndMatchAtomically({
            matchId: 'm-conc-1',
            move: {
              id: 'mv-1-stale',
              matchId: 'm-conc-1',
              ply: 1,
              color: 'w',
              san: 'c4',
              uci: 'c2c4',
              fromSq: 'c2',
              toSq: 'c4',
              promotion: null,
              fenAfter: new Chess('rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1').fen(),
              provider: 'openai',
              model: 'gpt-4o-mini',
              latencyMs: 100,
              attempts: 1,
              rationale: null,
            },
            matchUpdate: {
              currentFen: new Chess('rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1').fen(),
              pgn: '1. c4',
              turn: 'b',
              moveCount: 1,
              status: 'running',
              result: null,
              resultReason: null,
              completedAt: null,
              errorMessage: null,
              errorMeta: null,
            },
            expectedMatchUpdateTime: latest1.updateTime,
            idToken: tok,
          }),
        (err: unknown) => err instanceof FirestoreRepoError && err.httpStatus === 409,
      );

      // Reconciling a stalemate match stuck in Firestore updates status cleanly
      const staleFen = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
      await createMatchDoc(
        {
          id: 'm-stale-fs',
          userId: 'uid_conc',
          ownerName: 'Conc',
          title: 'Stalemate FS',
          isPublic: true,
          status: 'waiting',
          whiteConnectionId: null,
          whiteProvider: 'openai',
          whiteModel: 'gpt-4o-mini',
          whiteLabel: 'OAI',
          whiteFallbackConnectionId: null,
          whiteFallbackProvider: null,
          whiteFallbackModel: null,
          whiteFallbackLabel: null,
          blackConnectionId: null,
          blackProvider: 'openai',
          blackModel: 'gpt-4o-mini',
          blackLabel: 'OAI',
          blackFallbackConnectionId: null,
          blackFallbackProvider: null,
          blackFallbackModel: null,
          blackFallbackLabel: null,
          moveDelayMs: 400,
          maxPlies: 100,
          currentFen: staleFen,
          pgn: '',
          turn: 'b',
          moveCount: 12,
          result: null,
          resultReason: null,
          errorMessage: null,
          errorMeta: null,
          startedAt: null,
          completedAt: null,
        },
        tok,
      );
      const reconciled = await reconcileMatchIfGameOver('m-stale-fs', tok);
      assert.equal(reconciled?.status, 'completed');
      assert.equal(reconciled?.result, '1/2-1/2');

      // Delete all user data removes matches, moves, connections, and profile
      await ensureUserProfileDoc(
        { uid: 'uid_conc', email: 'conc@gmail.com', displayName: 'Conc' },
        tok,
      );
      await deleteAllUserData('uid_conc', tok);
      const remaining = await listUserMatches('uid_conc', tok);
      assert.equal(remaining.length, 0);
    });
  });
});
