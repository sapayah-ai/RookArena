import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { Chess } from 'chess.js';
import {
  decryptSecret,
  encryptSecret,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  maskApiKey,
  scrubSecrets,
  verifyPassword,
} from '../server/crypto.ts';
import {
  closeDb,
  createSession,
  createUser,
  findConnectionByIdForUser,
  findMatchById,
  getDb,
  getSessionUser,
  listPublicMatches,
  resolveConnectionApiKey,
  toConnectionDTO,
  toMatchDTO,
} from '../server/db.ts';
import {
  abortMatch,
  determineGameEnd,
  pauseMatch,
  rebuildChessForMatch,
  reconcileMatchIfGameOver,
  startOrResumeMatch,
  validateAndNormalizeMove,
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

  it('hashes and verifies passwords with scrypt', () => {
    const hash = hashPassword('GrandmasterPass!2026');
    assert.ok(hash.startsWith('scrypt:'));
    assert.equal(verifyPassword('GrandmasterPass!2026', hash), true);
    assert.equal(verifyPassword('WrongPassword', hash), false);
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

describe('RookArena chess rules validation', () => {
  it('accepts valid SAN, case-insensitive SAN, and UCI moves', () => {
    const chess = new Chess();
    assert.equal(validateAndNormalizeMove(chess, 'e4')?.san, 'e4');
    assert.equal(validateAndNormalizeMove(chess, 'e7e5')?.san, 'e5');
    assert.equal(validateAndNormalizeMove(chess, 'nf3')?.san, 'Nf3');
  });

  it('rejects illegal moves strictly', () => {
    const chess = new Chess();
    assert.equal(validateAndNormalizeMove(chess, 'e5'), null);
    assert.equal(validateAndNormalizeMove(chess, 'Ke2'), null);
    assert.equal(validateAndNormalizeMove(chess, 'Qxh8'), null);
    assert.equal(validateAndNormalizeMove(chess, 'not-a-move'), null);
    assert.equal(chess.fen(), INITIAL_FEN);
  });

  it('detects checkmate accurately (Fool’s Mate)', () => {
    const chess = new Chess();
    chess.move('f3');
    chess.move('e5');
    chess.move('g4');
    chess.move('Qh4#');
    const end = determineGameEnd(chess, 160, 4);
    assert.equal(end?.result, '0-1');
    assert.match(end?.reason || '', /Checkmate/i);
  });

  it('detects max-plies safety cap as draw', () => {
    const chess = new Chess();
    const end = determineGameEnd(chess, 60, 60);
    assert.equal(end?.result, '1/2-1/2');
    assert.match(end?.reason || '', /60 plies/);
  });

  it('extracts moves from JSON, fenced JSON, think-wrapped reasoning, and bare SAN', () => {
    const j = extractMoveFromResponse('{"move": "Nf3", "rationale": "Develops knight."}');
    assert.equal(j.move, 'Nf3');
    assert.equal(j.rationale, 'Develops knight.');

    const fenced = extractMoveFromResponse('```json\n{"move": "d4"}\n```');
    assert.equal(fenced.move, 'd4');

    const thought = extractMoveFromResponse('<think>consider e4 vs d4</think>\n{"move":"e4","rationale":"Controls center"}');
    assert.equal(thought.move, 'e4');

    const bare = extractMoveFromResponse('e4');
    assert.equal(bare.move, 'e4');

    assert.throws(() => extractMoveFromResponse(''));
  });
});

describe('RookArena database isolation, DTO safety & legacy migration', () => {
  it('enforces per-user ownership and strips encrypted keys from DTOs', () => {
    const db = getDb(':memory:');
    const alice = createUser(db, 'alice@example.com', 'Alice', hashPassword('password1234'));
    const bob = createUser(db, 'bob@example.com', 'Bob', hashPassword('password5678'));

    const token = generateOpaqueToken();
    createSession(db, hashToken(token), alice.id, 60_000);
    assert.equal(getSessionUser(db, hashToken(token))?.id, alice.id);

    const sealed = encryptSecret('sk-or-alice-secret-key-9999');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO ai_connections (id, user_id, provider, label, encrypted_key, iv, auth_tag, key_hint, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('conn-alice-1', alice.id, 'openrouter', 'Alice OpenRouter', sealed.encryptedKey, sealed.iv, sealed.authTag, '••••9999', now, now);

    const aliceRow = findConnectionByIdForUser(db, 'conn-alice-1', alice.id);
    assert.ok(aliceRow);
    assert.equal(findConnectionByIdForUser(db, 'conn-alice-1', bob.id), undefined);

    const dto = toConnectionDTO(aliceRow!);
    assert.equal('encrypted_key' in dto, false);
    assert.equal('encryptedKey' in dto, false);
    assert.equal('auth_tag' in dto, false);
    assert.equal(dto.keyHint, '••••9999');

    db.prepare(
      `INSERT INTO matches (id, user_id, title, is_public, status, white_provider, white_model, white_label, black_provider, black_model, black_label, current_fen, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'waiting', 'groq', 'llama-3.3-70b-versatile', 'G', 'anthropic', 'claude-sonnet-4', 'A', ?, ?, ?)`,
    ).run('m-pub', alice.id, 'Groq vs Claude', 1, INITIAL_FEN, now, now);
    db.prepare(
      `INSERT INTO matches (id, user_id, title, is_public, status, white_provider, white_model, white_label, black_provider, black_model, black_label, current_fen, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'waiting', 'cerebras', 'llama3.1-8b', 'C', 'deepseek', 'deepseek-chat', 'D', ?, ?, ?)`,
    ).run('m-priv', alice.id, 'Private Test', 0, INITIAL_FEN, now, now);

    const publicRows = listPublicMatches(db);
    assert.equal(publicRows.length, 1);
    assert.equal(publicRows[0].id, 'm-pub');
    db.close();
  });

  it('migrates legacy 2-provider database without losing existing rows', () => {
    const tmpPath = `/tmp/rookarena-migrate-${Date.now()}.db`;
    const legacy = new Database(tmpPath);
    const now = new Date().toISOString();
    legacy.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
      CREATE TABLE ai_connections (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL CHECK(provider IN ('gemini', 'openai')), label TEXT NOT NULL, encrypted_key TEXT NOT NULL, iv TEXT NOT NULL, auth_tag TEXT NOT NULL, key_hint TEXT NOT NULL, last_tested_at TEXT, last_test_status TEXT NOT NULL DEFAULT 'untested', last_test_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE matches (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, is_public INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'waiting', white_connection_id TEXT, white_provider TEXT NOT NULL CHECK(white_provider IN ('gemini', 'openai')), white_model TEXT NOT NULL, white_label TEXT NOT NULL, black_connection_id TEXT, black_provider TEXT NOT NULL CHECK(black_provider IN ('gemini', 'openai')), black_model TEXT NOT NULL, black_label TEXT NOT NULL, move_delay_ms INTEGER NOT NULL DEFAULT 1200, max_plies INTEGER NOT NULL DEFAULT 160, current_fen TEXT NOT NULL, pgn TEXT NOT NULL DEFAULT '', turn TEXT NOT NULL DEFAULT 'w', move_count INTEGER NOT NULL DEFAULT 0, result TEXT, result_reason TEXT, error_message TEXT, started_at TEXT, completed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE moves (id TEXT PRIMARY KEY, match_id TEXT NOT NULL, ply INTEGER NOT NULL, color TEXT NOT NULL, san TEXT NOT NULL, uci TEXT NOT NULL, from_sq TEXT NOT NULL, to_sq TEXT NOT NULL, promotion TEXT, fen_after TEXT NOT NULL, provider TEXT NOT NULL CHECK(provider IN ('gemini', 'openai')), model TEXT NOT NULL, latency_ms INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 1, rationale TEXT, created_at TEXT NOT NULL);
    `);
    legacy.prepare(`INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)`).run('u1', 'old@example.com', 'Old User', 'scrypt:1', now, now);
    legacy.prepare(`INSERT INTO ai_connections VALUES (?, ?, 'gemini', 'Old Gemini', 'enc', 'iv', 'tag', '••••1234', NULL, 'untested', NULL, ?, ?)`).run('c1', 'u1', now, now);
    legacy.close();

    const migrated = getDb(tmpPath);
    const preserved = migrated.prepare(`SELECT id, provider, label FROM ai_connections WHERE id = 'c1'`).get() as { id: string; provider: string; label: string };
    assert.equal(preserved.label, 'Old Gemini');
    // Verify new provider rows are now accepted
    migrated.prepare(
      `INSERT INTO ai_connections (id, user_id, provider, label, encrypted_key, iv, auth_tag, key_hint, created_at, updated_at)
       VALUES (?, ?, 'deepseek', 'DS Key', 'enc', 'iv', 'tag', '••••5678', ?, ?)`,
    ).run('c2', 'u1', now, now);

    // Verify additive fallback & error_meta_json columns were added safely
    migrated.prepare(
      `INSERT INTO matches (
        id, user_id, title, is_public, status,
        white_connection_id, white_provider, white_model, white_label,
        white_fallback_connection_id, white_fallback_provider, white_fallback_model, white_fallback_label,
        black_connection_id, black_provider, black_model, black_label,
        current_fen, error_meta_json, created_at, updated_at
      ) VALUES (?, 'u1', 'Fallback Match', 1, 'error', 'c1', 'gemini', 'gemini-helium', 'G', 'c2', 'deepseek', 'deepseek-chat', 'DS', 'c2', 'deepseek', 'deepseek-chat', 'DS', ?, ?, ?, ?)`,
    ).run(
      'm-fb',
      INITIAL_FEN,
      JSON.stringify({
        kind: 'quota_exhausted',
        color: 'w',
        provider: 'gemini',
        model: 'gemini-helium',
        quotaLimit: 'Daily request quota (RPD) exhausted',
        retryAfterMs: 3600000,
        retryAt: new Date(Date.now() + 3600000).toISOString(),
        isDailyQuota: true,
      }),
      now,
      now,
    );
    const dto = toMatchDTO(findMatchById(migrated, 'm-fb')!, 'u1');
    assert.equal(dto.whiteFallbackProvider, 'deepseek');
    assert.equal(dto.whiteFallbackModel, 'deepseek-chat');
    assert.equal(dto.errorMeta?.isDailyQuota, true);
    assert.equal(dto.errorMeta?.kind, 'quota_exhausted');
    migrated.close();
  });
});

describe('RookArena rate-limit & quota error classification', () => {
  it('parses Retry-After headers, provider reset headers, and body retry hints', () => {
    assert.equal(parseRetryAfterMs(new Headers({ 'retry-after': '12' })), 12000);
    const futureDate = new Date(Date.now() + 30_000).toUTCString();
    const dateMs = parseRetryAfterMs(new Headers({ 'retry-after': futureDate }));
    assert.ok(dateMs && dateMs > 20_000 && dateMs <= 31_000);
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
    assert.ok(geminiDaily.retryAfterMs && geminiDaily.retryAfterMs >= 800_000);

    const geminiZero = classifyProviderError({
      provider: 'gemini',
      model: 'gemini-pro',
      status: 429,
      rawMessage: 'Quota exceeded for metric, limit: 0',
    });
    assert.equal(geminiZero.kind, 'quota_exhausted');
    assert.match(geminiZero.quotaLimit || '', /Zero free-tier/);

    const openaiBilling = classifyProviderError({
      provider: 'openai',
      model: 'gpt-4o-mini',
      status: 429,
      rawMessage: 'insufficient_quota: You exceeded your current quota, please check your plan and billing details.',
    });
    assert.equal(openaiBilling.kind, 'quota_exhausted');
    assert.equal(openaiBilling.isDailyQuota, true);

    const groqTpd = classifyProviderError({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      status: 429,
      rawMessage: 'Rate limit reached for tokens per day (TPD): Limit 100000. Please try again in 5m10s.',
    });
    assert.equal(groqTpd.kind, 'quota_exhausted');
    assert.match(groqTpd.quotaLimit || '', /TPD/);

    const groqRpm = classifyProviderError({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      status: 429,
      rawMessage: 'Rate limit reached for requests per min (RPM): Limit 30.',
      headers: new Headers({ 'retry-after': '8' }),
    });
    assert.equal(groqRpm.kind, 'rate_limit');
    assert.equal(groqRpm.isDailyQuota, false);
    assert.equal(groqRpm.retryAfterMs, 8000);

    const openRouterFreeDaily = classifyProviderError({
      provider: 'openrouter',
      model: 'meta-llama/llama-3.3-70b-instruct:free',
      status: 429,
      rawMessage: 'Rate limit exceeded: free-models-per-day.',
    });
    assert.equal(openRouterFreeDaily.kind, 'quota_exhausted');
    assert.match(openRouterFreeDaily.quotaLimit || '', /Free-tier daily/);

    const anthropicCredit = classifyProviderError({
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      status: 400,
      rawMessage: 'Your credit balance is too low to access the Anthropic API.',
    });
    assert.equal(anthropicCredit.kind, 'quota_exhausted');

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

    const missingModel = classifyProviderError({
      provider: 'xai',
      model: 'grok-nonexistent',
      status: 404,
      rawMessage: 'Model not found',
    });
    assert.equal(missingModel.kind, 'not_found');
  });
});

describe('RookArena checkmate, stalemate, draw & termination safeguards', () => {
  it('detects check, Scholar’s Mate (1-0), and accepts omitted/mismatched check suffixes', () => {
    const chess = new Chess();
    chess.move('e4');
    chess.move('e5');
    chess.move('Bc4');
    chess.move('Nc6');
    chess.move('Qh5');
    chess.move('Nf6');

    // AI replies "Qxf7" without "#" — should still accept legal "Qxf7#"
    const mated = validateAndNormalizeMove(chess, 'Qxf7');
    assert.equal(mated?.san, 'Qxf7#');
    assert.equal(chess.inCheck(), true);
    assert.equal(chess.isCheckmate(), true);
    const end = determineGameEnd(chess, 160, 7);
    assert.equal(end?.result, '1-0');
    assert.match(end?.reason || '', /White wins/i);
  });

  it('accepts "+" suffix when the legal SAN is actually checkmate "#"', () => {
    const chess = new Chess();
    chess.move('f3');
    chess.move('e5');
    chess.move('g4');
    const mated = validateAndNormalizeMove(chess, 'Qh4+');
    assert.equal(mated?.san, 'Qh4#');
    const end = determineGameEnd(chess, 160, 4);
    assert.equal(end?.result, '0-1');
    assert.match(end?.reason || '', /Black wins/i);
  });

  it('detects stalemate, insufficient material, threefold repetition, and fifty-move draw', () => {
    const stalemate = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    assert.equal(stalemate.isStalemate(), true);
    assert.equal(stalemate.inCheck(), false);
    assert.equal(stalemate.moves().length, 0);
    const sEnd = determineGameEnd(stalemate, 160, 20);
    assert.equal(sEnd?.result, '1/2-1/2');
    assert.match(sEnd?.reason || '', /stalemate/i);

    const kVsK = new Chess('8/8/8/4k3/8/8/8/4K3 w - - 0 1');
    assert.equal(determineGameEnd(kVsK, 160, 50)?.reason, 'Draw by insufficient material.');

    const kBVsK = new Chess('8/8/8/4k3/8/8/4B3/4K3 w - - 0 1');
    assert.equal(determineGameEnd(kBVsK, 160, 50)?.reason, 'Draw by insufficient material.');

    const rep = new Chess();
    for (let i = 0; i < 2; i++) {
      rep.move('Nf3');
      rep.move('Nf6');
      rep.move('Ng1');
      rep.move('Ng8');
    }
    assert.equal(rep.isThreefoldRepetition(), true);
    assert.equal(determineGameEnd(rep, 160, 8)?.reason, 'Draw by threefold repetition.');

    const fifty = new Chess('8/8/8/4k3/8/8/4R3/4K3 w - - 100 60');
    assert.equal(fifty.isDrawByFiftyMoves(), true);
    assert.equal(determineGameEnd(fifty, 160, 120)?.reason, 'Draw by fifty-move rule.');
  });

  it('rebuilds custom FEN positions when no move rows exist and stops completed matches from reopening', () => {
    const tmpPath = `/tmp/rookarena-endguard-${Date.now()}.db`;
    const prevDbPath = process.env.DATABASE_PATH;
    closeDb();
    process.env.DATABASE_PATH = tmpPath;
    try {
      const db = getDb();
      const now = new Date().toISOString();
      const user = createUser(db, 'guard@example.com', 'Guard User', hashPassword('pass123456'));
      const sealed = encryptSecret('sk-test-guard-key-123456');
      db.prepare(
        `INSERT INTO ai_connections (id, user_id, provider, label, encrypted_key, iv, auth_tag, key_hint, created_at, updated_at)
         VALUES (?, ?, 'openai', 'OAI', ?, ?, ?, '••••3456', ?, ?)`,
      ).run('c-guard-1', user.id, sealed.encryptedKey, sealed.iv, sealed.authTag, now, now);

      // Scholar's Mate final FEN with 0 rows in moves table simulating a stuck running match
      const mateFen = 'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4';
      db.prepare(
        `INSERT INTO matches (
          id, user_id, title, is_public, status,
          white_connection_id, white_provider, white_model, white_label,
          black_connection_id, black_provider, black_model, black_label,
          current_fen, move_count, turn, created_at, updated_at
        ) VALUES ('m-mate', ?, 'Mate Guard', 1, 'running', 'c-guard-1', 'openai', 'gpt-4o-mini', 'OAI', 'c-guard-1', 'openai', 'gpt-4o-mini', 'OAI', ?, 7, 'b', ?, ?)`,
      ).run(user.id, mateFen, now, now);

      const matchRow = findMatchById(db, 'm-mate')!;
      const rebuilt = rebuildChessForMatch(matchRow, []);
      assert.equal(rebuilt.isCheckmate(), true);

      const reconciled = reconcileMatchIfGameOver('m-mate');
      assert.equal(reconciled?.status, 'completed');
      assert.equal(reconciled?.result, '1-0');
      assert.match(reconciled?.resultReason || '', /Checkmate/i);

      // Attempting to pause or abort a completed match must preserve status & result
      const afterPause = pauseMatch('m-mate');
      assert.equal(afterPause.status, 'completed');
      assert.equal(afterPause.result, '1-0');

      const afterAbort = abortMatch('m-mate');
      assert.equal(afterAbort.status, 'completed');
      assert.equal(afterAbort.result, '1-0');

      // Attempting to resume a completed match must throw
      assert.throws(() => startOrResumeMatch('m-mate'), /already completed/i);
    } finally {
      closeDb();
      if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = prevDbPath;
    }
  });

  it('finalizes a waiting stalemate match synchronously inside startOrResumeMatch without calling AI', () => {
    const tmpPath = `/tmp/rookarena-stalemate-${Date.now()}.db`;
    const prevDbPath = process.env.DATABASE_PATH;
    closeDb();
    process.env.DATABASE_PATH = tmpPath;
    try {
      const db = getDb();
      const now = new Date().toISOString();
      const user = createUser(db, 'stale@example.com', 'Stale User', hashPassword('pass123456'));
      const sealed = encryptSecret('sk-test-stale-key-123456');
      db.prepare(
        `INSERT INTO ai_connections (id, user_id, provider, label, encrypted_key, iv, auth_tag, key_hint, created_at, updated_at)
         VALUES (?, ?, 'openai', 'OAI', ?, ?, ?, '••••3456', ?, ?)`,
      ).run('c-stale-1', user.id, sealed.encryptedKey, sealed.iv, sealed.authTag, now, now);

      const staleFen = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
      db.prepare(
        `INSERT INTO matches (
          id, user_id, title, is_public, status,
          white_connection_id, white_provider, white_model, white_label,
          black_connection_id, black_provider, black_model, black_label,
          current_fen, move_count, turn, created_at, updated_at
        ) VALUES ('m-stale', ?, 'Stalemate Guard', 1, 'waiting', 'c-stale-1', 'openai', 'gpt-4o-mini', 'OAI', 'c-stale-1', 'openai', 'gpt-4o-mini', 'OAI', ?, 12, 'b', ?, ?)`,
      ).run(user.id, staleFen, now, now);

      const out = startOrResumeMatch('m-stale');
      assert.equal(out.status, 'completed');
      assert.equal(out.result, '1/2-1/2');
      assert.match(out.resultReason || '', /stalemate/i);
    } finally {
      closeDb();
      if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = prevDbPath;
    }
  });
});

describe('RookArena Custom Provider URL safety & OpenAI-compatible integration', () => {
  it('normalizes valid external URLs and rejects private, loopback, metadata, or malformed URLs', async () => {
    assert.equal(
      normalizeAndValidateCustomBaseUrl('https://gemma-kaggle.trycloudflare.com/v1/'),
      'https://gemma-kaggle.trycloudflare.com/v1',
    );
    assert.equal(
      normalizeAndValidateCustomBaseUrl('https://colab-host.ngrok-free.app'),
      'https://colab-host.ngrok-free.app/v1',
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
      'http://172.16.0.1:11434/v1',
      'http://192.168.1.1:11434/v1',
      'http://100.64.0.1:11434/v1',
      'http://[::1]:11434/v1',
      'http://[::ffff:127.0.0.1]:11434/v1',
      'http://metadata.google.internal/computeMetadata/v1',
      'ftp://example.com/v1',
      'https://user:pass@example.com/v1',
      'https://example.com/v1?foo=bar',
      'https://example.com/v1#frag',
    ];
    for (const url of blockedUrls) {
      await assert.rejects(() => assertSafeCustomBaseUrl(url), UnsafeUrlError, `Expected block: ${url}`);
    }
  });

  it('supports optional API key and protects encrypted keys on Custom Provider connections', () => {
    const db = getDb(':memory:');
    const alice = createUser(db, 'custom@example.com', 'Custom Host', hashPassword('password1234'));
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO ai_connections (id, user_id, provider, label, base_url, default_model, encrypted_key, iv, auth_tag, key_hint, created_at, updated_at)
       VALUES (?, ?, 'custom', 'Gemma Kaggle', 'https://93.184.216.34:11434/v1', 'gemma2:9b', '', '', '', 'No key', ?, ?)`,
    ).run('c-nokey', alice.id, now, now);

    const noKeyRow = findConnectionByIdForUser(db, 'c-nokey', alice.id)!;
    assert.equal(resolveConnectionApiKey(noKeyRow), '');
    const noKeyDto = toConnectionDTO(noKeyRow);
    assert.equal(noKeyDto.hasApiKey, false);
    assert.equal(noKeyDto.keyHint, 'No key');
    assert.equal(noKeyDto.baseUrl, 'https://93.184.216.34:11434/v1');
    assert.equal(noKeyDto.defaultModel, 'gemma2:9b');

    const sealed = encryptSecret('ollama-secret-token-987654');
    db.prepare(
      `INSERT INTO ai_connections (id, user_id, provider, label, base_url, default_model, encrypted_key, iv, auth_tag, key_hint, created_at, updated_at)
       VALUES (?, ?, 'custom', 'GPT-OSS Colab', 'https://1.1.1.1:11434/v1', 'gpt-oss:20b', ?, ?, ?, '••••7654', ?, ?)`,
    ).run('c-withkey', alice.id, sealed.encryptedKey, sealed.iv, sealed.authTag, now, now);

    const withKeyRow = findConnectionByIdForUser(db, 'c-withkey', alice.id)!;
    assert.equal(resolveConnectionApiKey(withKeyRow), 'ollama-secret-token-987654');
    const withKeyDto = toConnectionDTO(withKeyRow);
    assert.equal(withKeyDto.hasApiKey, true);
    assert.equal(withKeyDto.keyHint, '••••7654');
    assert.equal('encrypted_key' in withKeyDto, false);

    // Public match DTO must never leak Custom Provider baseUrl or API keys
    db.prepare(
      `INSERT INTO matches (
        id, user_id, title, is_public, status,
        white_connection_id, white_provider, white_model, white_label,
        black_connection_id, black_provider, black_model, black_label,
        current_fen, created_at, updated_at
      ) VALUES ('m-custom', ?, 'Kaggle vs Colab', 1, 'waiting', 'c-nokey', 'custom', 'gemma2:9b', 'Gemma Kaggle', 'c-withkey', 'custom', 'gpt-oss:20b', 'GPT-OSS Colab', ?, ?, ?)`,
    ).run(alice.id, INITIAL_FEN, now, now);
    const pubDto = toMatchDTO(findMatchById(db, 'm-custom')!);
    assert.equal('baseUrl' in pubDto, false);
    assert.equal(JSON.stringify(pubDto).includes('93.184.216.34'), false);
    assert.equal(JSON.stringify(pubDto).includes('ollama-secret'), false);
    db.close();
  });

  it('routes two distinct Custom Provider Base URLs independently for discovery, test, and chess moves', async () => {
    const calls: Array<{ url: string; auth: string | null; model?: string }> = [];
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      const auth = headers.get('authorization');
      let bodyModel: string | undefined;
      if (typeof init?.body === 'string') {
        try {
          bodyModel = (JSON.parse(init.body) as { model?: string }).model;
        } catch {
          bodyModel = undefined;
        }
      }
      calls.push({ url: urlStr, auth, model: bodyModel });

      if (urlStr === 'https://93.184.216.34/v1/models') {
        return new Response(JSON.stringify({ data: [{ id: 'gemma2:9b' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (urlStr === 'https://93.184.216.34/v1/chat/completions') {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"move":"e4","rationale":"Center."}' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (urlStr === 'https://1.1.1.1/v1/models') {
        return new Response(JSON.stringify({ data: [{ id: 'gpt-oss:20b' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (urlStr === 'https://1.1.1.1/v1/chat/completions') {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"move":"e5","rationale":"Reply."}' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    try {
      const discA = await discoverProviderModels('custom', '', {
        baseUrl: 'https://93.184.216.34/v1',
        defaultModel: 'gemma2:9b',
        forceRefresh: true,
        cacheKey: 'test:custom-a',
      });
      assert.equal(discA.models[0]?.id, 'gemma2:9b');

      const testA = await testProviderConnection('custom', '', {
        baseUrl: 'https://93.184.216.34/v1',
        defaultModel: 'gemma2:9b',
      });
      assert.equal(testA.ok, true);
      assert.equal(testA.modelTested, 'gemma2:9b');

      const moveWhite = await requestProviderMove({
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
        customLabel: 'Gemma Kaggle',
      });
      assert.equal(moveWhite.move, 'e4');

      const moveBlack = await requestProviderMove({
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
        customLabel: 'GPT-OSS Colab',
      });
      assert.equal(moveBlack.move, 'e5');

      const whiteCall = calls.find((c) => c.url === 'https://93.184.216.34/v1/chat/completions' && c.model === 'gemma2:9b');
      const blackCall = calls.find((c) => c.url === 'https://1.1.1.1/v1/chat/completions' && c.model === 'gpt-oss:20b');
      assert.ok(whiteCall && whiteCall.auth === null);
      assert.ok(blackCall && blackCall.auth === 'Bearer secret-colab-key-1234');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('migrates an 8-provider database (with fallback columns) to 9 providers cleanly', () => {
    const tmpPath = `/tmp/rookarena-migrate-8to9-${Date.now()}.db`;
    const prev = new Database(tmpPath);
    const now = new Date().toISOString();
    const eightCheck = `'gemini','groq','openrouter','cerebras','openai','anthropic','xai','deepseek'`;
    prev.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
      CREATE TABLE ai_connections (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL CHECK(provider IN (${eightCheck})), label TEXT NOT NULL, encrypted_key TEXT NOT NULL, iv TEXT NOT NULL, auth_tag TEXT NOT NULL, key_hint TEXT NOT NULL, last_tested_at TEXT, last_test_status TEXT NOT NULL DEFAULT 'untested', last_test_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE matches (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, is_public INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'waiting', white_connection_id TEXT, white_provider TEXT NOT NULL CHECK(white_provider IN (${eightCheck})), white_model TEXT NOT NULL, white_label TEXT NOT NULL, white_fallback_connection_id TEXT, white_fallback_provider TEXT, white_fallback_model TEXT, white_fallback_label TEXT, black_connection_id TEXT, black_provider TEXT NOT NULL CHECK(black_provider IN (${eightCheck})), black_model TEXT NOT NULL, black_label TEXT NOT NULL, black_fallback_connection_id TEXT, black_fallback_provider TEXT, black_fallback_model TEXT, black_fallback_label TEXT, move_delay_ms INTEGER NOT NULL DEFAULT 1200, max_plies INTEGER NOT NULL DEFAULT 160, current_fen TEXT NOT NULL, pgn TEXT NOT NULL DEFAULT '', turn TEXT NOT NULL DEFAULT 'w', move_count INTEGER NOT NULL DEFAULT 0, result TEXT, result_reason TEXT, error_message TEXT, error_meta_json TEXT, started_at TEXT, completed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE moves (id TEXT PRIMARY KEY, match_id TEXT NOT NULL, ply INTEGER NOT NULL, color TEXT NOT NULL, san TEXT NOT NULL, uci TEXT NOT NULL, from_sq TEXT NOT NULL, to_sq TEXT NOT NULL, promotion TEXT, fen_after TEXT NOT NULL, provider TEXT NOT NULL CHECK(provider IN (${eightCheck})), model TEXT NOT NULL, latency_ms INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 1, rationale TEXT, created_at TEXT NOT NULL);
    `);
    prev.prepare(`INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)`).run('u8', 'eight@example.com', 'Eight User', 'scrypt:1', now, now);
    prev.prepare(`INSERT INTO ai_connections VALUES (?, ?, 'groq', 'Old Groq', 'enc', 'iv', 'tag', '••••1111', NULL, 'ok', NULL, ?, ?)`).run('c8', 'u8', now, now);
    prev.close();

    const migrated = getDb(tmpPath);
    const preserved = migrated.prepare(`SELECT label FROM ai_connections WHERE id = 'c8'`).get() as { label: string };
    assert.equal(preserved.label, 'Old Groq');

    migrated.prepare(
      `INSERT INTO ai_connections (id, user_id, provider, label, base_url, default_model, encrypted_key, iv, auth_tag, key_hint, created_at, updated_at)
       VALUES ('c-custom', 'u8', 'custom', 'Kaggle Gemma', 'https://93.184.216.34/v1', 'gemma2:9b', '', '', '', 'No key', ?, ?)`,
    ).run(now, now);
    const customRow = findConnectionByIdForUser(migrated, 'c-custom', 'u8');
    assert.equal(customRow?.provider, 'custom');
    assert.equal(customRow?.base_url, 'https://93.184.216.34/v1');
    migrated.close();
  });
});
