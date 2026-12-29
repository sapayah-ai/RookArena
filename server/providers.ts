import { GoogleGenAI } from '@google/genai';
import {
  PROVIDER_CATALOG,
  type AIProvider,
  type DiscoveredModelDTO,
  type ModelDiscoveryResponseDTO,
  type ModelPricingTier,
  type ProviderErrorKind,
} from '../shared/types.ts';
import { scrubSecrets } from './crypto.ts';
import { assertSafeCustomBaseUrl } from './urlGuard.ts';

export class ProviderApiError extends Error {
  kind: ProviderErrorKind;
  provider: AIProvider;
  model: string;
  status: number | null;
  quotaLimit: string | null;
  retryAfterMs: number | null;
  retryAt: string | null;
  isDailyQuota: boolean;

  constructor(opts: {
    message: string;
    kind: ProviderErrorKind;
    provider: AIProvider;
    model: string;
    status?: number | null;
    quotaLimit?: string | null;
    retryAfterMs?: number | null;
    isDailyQuota?: boolean;
  }) {
    super(opts.message);
    this.name = 'ProviderApiError';
    this.kind = opts.kind;
    this.provider = opts.provider;
    this.model = opts.model;
    this.status = opts.status ?? null;
    this.quotaLimit = opts.quotaLimit ?? null;
    this.retryAfterMs =
      typeof opts.retryAfterMs === 'number' && Number.isFinite(opts.retryAfterMs) && opts.retryAfterMs > 0
        ? Math.round(opts.retryAfterMs)
        : null;
    this.retryAt = this.retryAfterMs ? new Date(Date.now() + this.retryAfterMs).toISOString() : null;
    this.isDailyQuota = Boolean(opts.isDailyQuota);
  }
}

export function parseRetryAfterMs(headers?: Headers | null, rawMessage = ''): number | null {
  if (headers) {
    // Standard Retry-After header (seconds or HTTP-date)
    const retryAfter = headers.get('retry-after');
    if (retryAfter) {
      const trimmed = retryAfter.trim();
      if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const ms = Number(trimmed) * 1000;
        if (ms > 0) return ms;
      } else {
        const dateMs = Date.parse(trimmed);
        if (!Number.isNaN(dateMs) && dateMs > Date.now()) {
          return dateMs - Date.now();
        }
      }
    }
    // OpenRouter / Groq / OpenAI / Anthropic reset headers
    const resetUnix = headers.get('x-ratelimit-reset');
    if (resetUnix && /^\d+(\.\d+)?$/.test(resetUnix.trim())) {
      const val = Number(resetUnix.trim());
      if (val > 1_000_000_000_000) {
        return Math.max(0, val - Date.now()) || null;
      }
      if (val > 1_000_000_000) {
        return Math.max(0, val * 1000 - Date.now()) || null;
      }
      return val > 0 ? val * 1000 : null;
    }
    const anthropicReset = headers.get('anthropic-ratelimit-requests-reset') || headers.get('anthropic-ratelimit-tokens-reset');
    if (anthropicReset) {
      const dateMs = Date.parse(anthropicReset);
      if (!Number.isNaN(dateMs) && dateMs > Date.now()) {
        return dateMs - Date.now();
      }
    }
    const groqReset = headers.get('x-ratelimit-reset-requests') || headers.get('x-ratelimit-reset-tokens');
    if (groqReset) {
      const parsed = parseDurationStringToMs(groqReset);
      if (parsed) return parsed;
    }
  }

  // Extract retry hints embedded inside provider JSON/error messages
  // Examples: "Please retry in 42.5s", "try again in 1m23s", "retryDelay":"30s"
  const retryInMatch = rawMessage.match(
    /(?:retry\s+(?:in|after)|try\s+again\s+in|wait)\s+((?:\d+(?:\.\d+)?\s*(?:h|hr|hours?|m|min|minutes?|ms|s|sec|seconds?)\s*)+)/i,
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

function parseDurationStringToMs(str: string): number | null {
  const s = str.trim().toLowerCase();
  if (!s) return null;
  let totalMs = 0;
  let matched = false;
  const h = s.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hour)/);
  const m = s.match(/(\d+(?:\.\d+)?)\s*(?:m|min|minute)(?!s)/);
  const sec = s.match(/(\d+(?:\.\d+)?)\s*(?:s|sec|second)/);
  const ms = s.match(/(\d+(?:\.\d+)?)\s*ms/);
  if (h) { totalMs += Number(h[1]) * 3_600_000; matched = true; }
  if (m) { totalMs += Number(m[1]) * 60_000; matched = true; }
  if (sec) { totalMs += Number(sec[1]) * 1000; matched = true; }
  if (ms) { totalMs += Number(ms[1]); matched = true; }
  return matched && totalMs > 0 ? Math.round(totalMs) : null;
}

function formatRetryWait(ms: number | null): string {
  if (!ms || ms <= 0) return 'later';
  const secs = Math.ceil(ms / 1000);
  if (secs < 60) return `in ${secs}s`;
  const mins = Math.ceil(secs / 60);
  if (mins < 60) return `in ${mins}m`;
  const hours = (secs / 3600).toFixed(1).replace(/\.0$/, '');
  return `in ${hours}h`;
}

export function classifyProviderError(opts: {
  provider: AIProvider;
  model: string;
  status?: number | null;
  rawMessage: string;
  headers?: Headers | null;
  apiKey?: string;
}): ProviderApiError {
  const meta = PROVIDER_CATALOG[opts.provider];
  const scrubbed = scrubSecrets(opts.rawMessage || '', opts.apiKey ? [opts.apiKey] : []);
  const lower = scrubbed.toLowerCase();
  const status = opts.status ?? null;
  const retryAfterMs = parseRetryAfterMs(opts.headers, scrubbed);

  const isInsufficientBalance =
    status === 402 ||
    /insufficient_quota|exceeded your current quota|insufficient balance|insufficient credits|credit balance is too low|billing_hard_limit|check your plan and billing/.test(
      lower,
    );

  const isDailyQuota =
    isInsufficientBalance ||
    /per[_\s-]?day|perday|daily\s+quota|daily\s+limit|rpd\b|tpd\b|free-models-per-day|limit:\s*0\b|requests?\s+per\s+day|tokens?\s+per\s+day|free daily/.test(
      lower,
    );

  const isRateLimit =
    status === 429 ||
    isDailyQuota ||
    /resource_exhausted|rate[_\s-]?limit|too many requests|quota exceeded|tokens per min|requests per min|token_quota_exceeded/.test(
      lower,
    );

  if (isRateLimit) {
    let quotaLimit = 'Rate limit reached';
    if (isInsufficientBalance) {
      quotaLimit = 'Account credits or billing quota exhausted';
    } else if (/limit:\s*0\b/.test(lower)) {
      quotaLimit = 'Zero free-tier quota available for this model on your key';
    } else if (/free-models-per-day|free daily/.test(lower)) {
      quotaLimit = 'Free-tier daily request quota exhausted';
    } else if (isDailyQuota && /tokens?\s+per\s+day|tpd\b/.test(lower)) {
      quotaLimit = 'Daily token quota (TPD) exhausted';
    } else if (isDailyQuota) {
      quotaLimit = 'Daily request quota (RPD) exhausted';
    } else if (/tokens?\s+per\s+min|tpm\b/.test(lower)) {
      quotaLimit = 'Tokens per minute (TPM) limit reached';
    } else if (/requests?\s+per\s+min|rpm\b/.test(lower)) {
      quotaLimit = 'Requests per minute (RPM) limit reached';
    }

    const retryText = retryAfterMs
      ? ` Try again ${formatRetryWait(retryAfterMs)}.`
      : isDailyQuota
        ? ' Wait for quota reset or switch to another model/provider.'
        : ' Wait briefly or switch to another model/provider.';

    return new ProviderApiError({
      kind: isDailyQuota ? 'quota_exhausted' : 'rate_limit',
      provider: opts.provider,
      model: opts.model,
      status: status ?? 429,
      quotaLimit,
      retryAfterMs,
      isDailyQuota,
      message: `${meta.name} (${opts.model}): ${quotaLimit}.${retryText}`,
    });
  }

  if (status === 401 || status === 403 || /api_key_invalid|invalid api key|unauthorized|permission_denied/.test(lower)) {
    return new ProviderApiError({
      kind: 'auth',
      provider: opts.provider,
      model: opts.model,
      status,
      message: `${meta.name} (${opts.model}) rejected the API key (${status ?? 'auth error'}). Update the key in Providers.`,
    });
  }

  if (status === 404 || /model.*not found|not_found/.test(lower)) {
    return new ProviderApiError({
      kind: 'not_found',
      provider: opts.provider,
      model: opts.model,
      status: status ?? 404,
      message: `${meta.name} model "${opts.model}" was not found or is unavailable for your key. Switch to another model.`,
    });
  }

  if (status === 400) {
    return new ProviderApiError({
      kind: 'bad_request',
      provider: opts.provider,
      model: opts.model,
      status: 400,
      message: `${meta.name} (${opts.model}) rejected the request: ${scrubbed}`,
    });
  }

  return new ProviderApiError({
    kind: 'unknown',
    provider: opts.provider,
    model: opts.model,
    status,
    message: `${meta.name} (${opts.model}) error${status ? ` (${status})` : ''}: ${scrubbed}`,
  });
}

export interface ChessMoveRequest {
  provider: AIProvider;
  apiKey: string;
  model: string;
  color: 'w' | 'b';
  fen: string;
  boardAscii: string;
  pgn: string;
  legalMoves: string[];
  inCheck: boolean;
  ply: number;
  lastErrorFeedback?: string | null;
  baseUrl?: string | null;
  customLabel?: string | null;
}

export interface ChessMoveProposal {
  move: string;
  rationale: string | null;
  rawText: string;
  latencyMs: number;
}

export interface ConnectionTestResult {
  ok: boolean;
  modelTested?: string;
  modelCount?: number;
  error?: string;
  latencyMs: number;
}

interface ProviderAdapterConfig {
  id: AIProvider;
  modelsUrl: string;
  chatUrl?: string;
  verifyUrl?: string;
  authMode: 'bearer' | 'gemini_header' | 'anthropic_header';
  extraHeaders?: Record<string, string>;
  defaultPricingTier: ModelPricingTier;
}

// Strictly pinned official HTTPS endpoints for every supported provider.
// Each connection key is ONLY ever sent to its matching provider adapter.
export const PROVIDER_REGISTRY: Record<AIProvider, ProviderAdapterConfig> = {
  gemini: {
    id: 'gemini',
    modelsUrl: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',
    authMode: 'gemini_header',
    defaultPricingTier: 'unknown', // Google AI offers limited free tier on eligible models; API does not return per-model billing
  },
  groq: {
    id: 'groq',
    modelsUrl: 'https://api.groq.com/openai/v1/models',
    chatUrl: 'https://api.groq.com/openai/v1/chat/completions',
    authMode: 'bearer',
    defaultPricingTier: 'unknown', // Account/model dependent limited free tier
  },
  openrouter: {
    id: 'openrouter',
    modelsUrl: 'https://openrouter.ai/api/v1/models',
    chatUrl: 'https://openrouter.ai/api/v1/chat/completions',
    verifyUrl: 'https://openrouter.ai/api/v1/key', // /models is public so verify key via /key
    authMode: 'bearer',
    extraHeaders: {
      'X-Title': 'RookArena AI Chess',
      'HTTP-Referer': process.env.APP_URL || 'https://rookarena.app',
    },
    defaultPricingTier: 'unknown', // Overridden per model by live pricing from OpenRouter API
  },
  cerebras: {
    id: 'cerebras',
    modelsUrl: 'https://api.cerebras.ai/v1/models',
    chatUrl: 'https://api.cerebras.ai/v1/chat/completions',
    authMode: 'bearer',
    defaultPricingTier: 'unknown', // Account/model dependent limited free tier
  },
  openai: {
    id: 'openai',
    modelsUrl: 'https://api.openai.com/v1/models',
    chatUrl: 'https://api.openai.com/v1/chat/completions',
    authMode: 'bearer',
    defaultPricingTier: 'paid',
  },
  anthropic: {
    id: 'anthropic',
    modelsUrl: 'https://api.anthropic.com/v1/models?limit=100',
    chatUrl: 'https://api.anthropic.com/v1/messages',
    authMode: 'anthropic_header',
    extraHeaders: {
      'anthropic-version': '2023-06-01',
    },
    defaultPricingTier: 'paid',
  },
  xai: {
    id: 'xai',
    modelsUrl: 'https://api.x.ai/v1/models',
    chatUrl: 'https://api.x.ai/v1/chat/completions',
    authMode: 'bearer',
    defaultPricingTier: 'paid',
  },
  deepseek: {
    id: 'deepseek',
    modelsUrl: 'https://api.deepseek.com/models',
    chatUrl: 'https://api.deepseek.com/chat/completions',
    authMode: 'bearer',
    defaultPricingTier: 'paid',
  },
  custom: {
    id: 'custom',
    modelsUrl: '',
    chatUrl: '',
    authMode: 'bearer',
    extraHeaders: {
      // Skips ngrok browser warning page when connecting to Colab/Kaggle Ollama tunnels
      'ngrok-skip-browser-warning': 'true',
    },
    defaultPricingTier: 'unknown',
  },
};

function buildAuthHeaders(adapter: ProviderAdapterConfig, apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(adapter.extraHeaders ?? {}),
  };
  if (apiKey && apiKey.trim()) {
    const cleanKey = apiKey.trim();
    if (adapter.authMode === 'bearer') {
      headers.Authorization = `Bearer ${cleanKey}`;
    } else if (adapter.authMode === 'gemini_header') {
      headers['x-goog-api-key'] = cleanKey;
    } else if (adapter.authMode === 'anthropic_header') {
      headers['x-api-key'] = cleanKey;
    }
  }
  return headers;
}

const SYSTEM_INSTRUCTION = `You are a chess player in RookArena, an automated AI-vs-AI match.
Pick strictly ONE move from LEGAL_MOVES.
Reply ONLY with compact JSON: {"move":"<exact SAN>","rationale":"<max 12 words>"}`;

export function buildChessPrompt(req: ChessMoveRequest): string {
  const side = req.color === 'w' ? 'White' : 'Black';
  const parts = [
    `Side: ${side} | Ply: ${req.ply + 1} | Check: ${req.inCheck ? 'YES' : 'No'}`,
    `FEN: ${req.fen}`,
    `Moves: ${req.pgn ? req.pgn : '(start)'}`,
    `LEGAL_MOVES (${req.legalMoves.length}): ${req.legalMoves.join(', ')}`,
  ];
  if (req.lastErrorFeedback) {
    parts.push(
      `REJECTED: ${req.lastErrorFeedback}. Pick ONE exact move from LEGAL_MOVES.`,
    );
  }
  return parts.join('\n');
}

export function extractMoveFromResponse(rawText: string): {
  move: string;
  rationale: string | null;
} {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error('Provider returned an empty response.');
  }

  // Strip reasoning <think>...</think> blocks if any model includes them in text output
  const withoutThink = trimmed.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenceStripped = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  const jsonCandidate =
    fenceStripped.startsWith('{') && fenceStripped.endsWith('}')
      ? fenceStripped
      : fenceStripped.match(/\{[\s\S]*\}/)?.[0];

  if (jsonCandidate) {
    try {
      const parsed = JSON.parse(jsonCandidate) as Record<string, unknown>;
      const moveVal = typeof parsed.move === 'string' ? parsed.move.trim() : '';
      const rationaleVal =
        typeof parsed.rationale === 'string' && parsed.rationale.trim()
          ? parsed.rationale.trim().slice(0, 280)
          : null;
      if (moveVal) {
        return { move: moveVal, rationale: rationaleVal };
      }
    } catch {
      // Fall through to plain token extraction
    }
  }

  const tokenMatch = fenceStripped.match(
    /^([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O-O|O-O|[a-h][1-8][a-h][1-8][qrbn]?)$/i,
  );
  if (tokenMatch) {
    return { move: tokenMatch[1], rationale: null };
  }

  throw new Error(`Could not extract a chess move from response: "${trimmed.slice(0, 120)}"`);
}

function isReasoningModel(provider: AIProvider, model: string): boolean {
  const m = model.toLowerCase();
  if (provider === 'openai') {
    return /^o[134](-|$)/.test(m) || /^gpt-5/.test(m);
  }
  if (provider === 'deepseek') {
    return m.includes('reasoner') || m.includes('r1');
  }
  if (provider === 'xai') {
    return m.includes('reasoning') || m.includes('mini');
  }
  if (provider === 'openrouter') {
    return /(^|\/)(o[134]|deepseek-r1|.*reasoner|.*thinking)/i.test(m);
  }
  return false;
}

function isNonChatModelId(provider: AIProvider, id: string): boolean {
  const m = id.toLowerCase();
  if (
    /embedding|embed-|whisper|tts|audio|transcribe|dall-e|imagen|veo|sora|moderation|realtime|lyria|aqa|guard|rerank|babbage|davinci/.test(
      m,
    )
  ) {
    return true;
  }
  if (provider === 'openai' && /^(ft:|gpt-image|omni-moderation|text-)/.test(m)) {
    return true;
  }
  if (provider === 'gemini' && /(image|nano-banana|genie|live-translate|learnlm)/.test(m)) {
    return true;
  }
  return false;
}

function formatPricePer1M(perTokenStr: string | undefined): number | null {
  if (perTokenStr === undefined || perTokenStr === null || perTokenStr === '') return null;
  const val = Number(perTokenStr);
  if (!Number.isFinite(val) || val < 0) return null;
  return Math.round(val * 1_000_000 * 1000) / 1000;
}

function extractApiErrorMessage(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (typeof obj.error === 'string' && obj.error) return obj.error;
    if (obj.error && typeof obj.error === 'object') {
      const errObj = obj.error as Record<string, unknown>;
      if (typeof errObj.message === 'string' && errObj.message) return errObj.message;
    }
    if (typeof obj.message === 'string' && obj.message) return obj.message;
    if (typeof obj.detail === 'string' && obj.detail) return obj.detail;
  }
  return `HTTP ${status}`;
}

function createFriendlyHttpError(providerName: string, status: number, rawMessage: string): string {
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

// --- In-memory Model Discovery Cache (5-minute TTL, cleared on key update/delete) ---
const CACHE_TTL_MS = 5 * 60 * 1000;
const modelCache = new Map<string, { data: ModelDiscoveryResponseDTO; expiresAt: number }>();

export function invalidateModelCache(cacheKey: string): void {
  modelCache.delete(cacheKey);
}

// --- Live Model Discovery Parsers ---
export function parseGeminiModelsPayload(payload: unknown): DiscoveredModelDTO[] {
  const raw = (payload as { models?: Array<Record<string, unknown>> })?.models ?? [];
  const results: DiscoveredModelDTO[] = [];

  for (const item of raw) {
    const fullName = typeof item.name === 'string' ? item.name : '';
    const id = fullName.replace(/^models\//, '').trim();
    if (!id) continue;

    const methods = Array.isArray(item.supportedGenerationMethods)
      ? item.supportedGenerationMethods.map(String)
      : [];
    if (methods.length > 0 && !methods.includes('generateContent')) {
      continue;
    }
    if (isNonChatModelId('gemini', id)) continue;

    const displayName = typeof item.displayName === 'string' && item.displayName.trim()
      ? item.displayName.trim()
      : id;
    const inputLimit = typeof item.inputTokenLimit === 'number' ? item.inputTokenLimit : null;

    results.push({
      id,
      name: displayName,
      provider: 'gemini',
      available: true,
      pricingTier: 'unknown',
      pricingNote: 'Account-dependent free tier or billed usage',
      contextLength: inputLimit,
      supportsJson: true,
      isReasoning: /carbon|neon|argon|pro|thinking/i.test(id),
    });
  }

  return results.sort((a, b) => a.id.localeCompare(b.id));
}

export function parseOpenRouterModelsPayload(payload: unknown): DiscoveredModelDTO[] {
  const raw = (payload as { data?: Array<Record<string, unknown>> })?.data ?? [];
  const results: DiscoveredModelDTO[] = [];

  for (const item of raw) {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) continue;

    const arch = item.architecture as { output_modalities?: unknown[] } | undefined;
    if (Array.isArray(arch?.output_modalities) && !arch.output_modalities.includes('text')) {
      continue;
    }

    const pricing = item.pricing as { prompt?: string; completion?: string } | undefined;
    const promptPer1M = formatPricePer1M(pricing?.prompt);
    const completionPer1M = formatPricePer1M(pricing?.completion);

    let pricingTier: ModelPricingTier = 'unknown';
    let pricingNote: string | null = null;
    if (promptPer1M !== null && completionPer1M !== null) {
      if (promptPer1M === 0 && completionPer1M === 0) {
        pricingTier = 'free';
        pricingNote = '$0 / 1M tokens (rate-limited)';
      } else {
        pricingTier = 'paid';
        pricingNote = `$${promptPer1M} in / $${completionPer1M} out per 1M`;
      }
    }

    const supportedParams = Array.isArray(item.supported_parameters)
      ? item.supported_parameters.map(String)
      : [];
    const supportsJson =
      supportedParams.length > 0
        ? supportedParams.includes('response_format') || supportedParams.includes('structured_outputs')
        : null;

    const reasoningObj = item.reasoning as { mandatory?: boolean } | undefined;
    const isReasoning = Boolean(reasoningObj?.mandatory) || isReasoningModel('openrouter', id);

    results.push({
      id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id,
      provider: 'openrouter',
      available: true,
      pricingTier,
      pricingNote,
      promptPricePer1M: promptPer1M,
      completionPricePer1M: completionPer1M,
      contextLength: typeof item.context_length === 'number' ? item.context_length : null,
      supportsJson,
      isReasoning,
    });
  }

  // Sort free models first, then alphabetical by id
  return results.sort((a, b) => {
    const rank = (t: ModelPricingTier) => (t === 'free' ? 0 : t === 'limited_free' ? 1 : t === 'paid' ? 2 : 3);
    const diff = rank(a.pricingTier) - rank(b.pricingTier);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
}

export function parseAnthropicModelsPayload(payload: unknown): DiscoveredModelDTO[] {
  const raw = (payload as { data?: Array<Record<string, unknown>> })?.data ?? [];
  const results: DiscoveredModelDTO[] = [];

  for (const item of raw) {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) continue;
    const name =
      typeof item.display_name === 'string' && item.display_name.trim()
        ? item.display_name.trim()
        : id;
    results.push({
      id,
      name,
      provider: 'anthropic',
      available: true,
      pricingTier: 'paid',
      pricingNote: 'Usage-billed Anthropic API',
      contextLength: null,
      supportsJson: null,
      isReasoning: /opus|sonnet-4|haiku-4/i.test(id),
    });
  }

  return results;
}

export function parseOpenAICompatibleModelsPayload(
  provider: AIProvider,
  payload: unknown,
): DiscoveredModelDTO[] {
  const obj = (payload && typeof payload === 'object' ? payload : {}) as {
    data?: Array<Record<string, unknown>>;
    models?: Array<Record<string, unknown>>;
  };
  // Standard OpenAI format uses { data: [...] }; also tolerate Ollama native { models: [...] }
  const raw = Array.isArray(obj.data)
    ? obj.data
    : provider === 'custom' && Array.isArray(obj.models)
      ? obj.models
      : [];
  const adapter = PROVIDER_REGISTRY[provider];
  const results: DiscoveredModelDTO[] = [];

  for (const item of raw) {
    const id =
      typeof item.id === 'string'
        ? item.id.trim()
        : provider === 'custom' && typeof item.name === 'string'
          ? item.name.trim()
          : provider === 'custom' && typeof item.model === 'string'
            ? item.model.trim()
            : '';
    if (!id) continue;
    if (item.active === false) continue;
    if (provider !== 'custom' && isNonChatModelId(provider, id)) continue;

    results.push({
      id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id,
      provider,
      available: true,
      pricingTier: adapter.defaultPricingTier,
      pricingNote:
        provider === 'custom'
          ? 'External OpenAI-compatible server'
          : adapter.defaultPricingTier === 'paid'
            ? `Usage-billed ${PROVIDER_CATALOG[provider].name} API`
            : 'Check account tier & rate limits',
      contextLength:
        typeof item.context_window === 'number'
          ? item.context_window
          : typeof item.context_length === 'number'
            ? item.context_length
            : null,
      supportsJson: provider === 'custom' ? null : isReasoningModel(provider, id) ? null : true,
      isReasoning: isReasoningModel(provider, id),
    });
  }

  return results.sort((a, b) => a.id.localeCompare(b.id));
}

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

export async function discoverProviderModels(
  provider: AIProvider,
  apiKey?: string,
  options?: {
    cacheKey?: string;
    forceRefresh?: boolean;
    baseUrl?: string | null;
    defaultModel?: string | null;
    customLabel?: string | null;
  },
): Promise<ModelDiscoveryResponseDTO> {
  const meta = PROVIDER_CATALOG[provider];
  const adapter = PROVIDER_REGISTRY[provider];
  const displayName = options?.customLabel?.trim() || meta.name;
  const cacheKey = options?.cacheKey ?? (meta.supportsPublicDiscovery && !apiKey ? `public:${provider}` : undefined);

  if (cacheKey && !options?.forceRefresh) {
    const hit = modelCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return { ...hit.data, cached: true };
    }
  }

  let modelsUrl = adapter.modelsUrl;
  if (provider === 'custom') {
    const safeBase = await assertSafeCustomBaseUrl(options?.baseUrl || '');
    modelsUrl = `${safeBase}/models`;
  } else if (!apiKey && !meta.supportsPublicDiscovery) {
    throw new Error(`An API key is required to discover models for ${meta.name}.`);
  }

  let response: Response;
  try {
    response = await fetch(modelsUrl, {
      method: 'GET',
      headers: buildAuthHeaders(adapter, apiKey),
      redirect: provider === 'custom' ? 'manual' : 'follow',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const msg = scrubSecrets(err instanceof Error ? err.message : String(err), apiKey ? [apiKey] : []);
    throw new Error(`Could not reach ${displayName} models endpoint: ${msg}`);
  }

  if (provider === 'custom' && isRedirectStatus(response.status)) {
    throw new Error(
      `${displayName} redirected (${response.status}). For security, redirects are blocked—enter the final target Base URL directly.`,
    );
  }

  const payload = (await response.json().catch(() => ({}))) as unknown;
  if (!response.ok) {
    if (provider === 'custom' && (response.status === 404 || response.status === 405) && options?.defaultModel?.trim()) {
      const configured = options.defaultModel.trim();
      return {
        provider,
        models: [
          {
            id: configured,
            name: configured,
            provider,
            available: true,
            pricingTier: 'unknown',
            pricingNote: 'Configured model (endpoint did not expose /models)',
            contextLength: null,
            supportsJson: null,
            isReasoning: false,
          },
        ],
        source: 'live_api',
        fetchedAt: new Date().toISOString(),
        cached: false,
        billingSummary: meta.billingSummary,
        warning: `${displayName} does not expose /models (HTTP ${response.status}). Using configured model "${configured}".`,
      };
    }
    const rawErr = scrubSecrets(extractApiErrorMessage(payload, response.status), apiKey ? [apiKey] : []);
    throw new Error(createFriendlyHttpError(displayName, response.status, rawErr));
  }

  let models: DiscoveredModelDTO[];
  if (provider === 'gemini') {
    models = parseGeminiModelsPayload(payload);
  } else if (provider === 'openrouter') {
    models = parseOpenRouterModelsPayload(payload);
  } else if (provider === 'anthropic') {
    models = parseAnthropicModelsPayload(payload);
  } else {
    models = parseOpenAICompatibleModelsPayload(provider, payload);
  }

  if (provider === 'custom' && options?.defaultModel?.trim()) {
    const def = options.defaultModel.trim();
    if (!models.some((m) => m.id === def)) {
      models = [
        {
          id: def,
          name: def,
          provider,
          available: false,
          pricingTier: 'unknown',
          pricingNote: 'Configured model (not listed by /models)',
          contextLength: null,
          supportsJson: null,
          isReasoning: false,
        },
        ...models,
      ];
    }
  }

  const result: ModelDiscoveryResponseDTO = {
    provider,
    models,
    source: apiKey || provider === 'custom' ? 'live_api' : 'public_api',
    fetchedAt: new Date().toISOString(),
    cached: false,
    billingSummary: meta.billingSummary,
    warning:
      models.length === 0
        ? `${displayName} returned zero compatible text-generation models.`
        : null,
  };

  if (cacheKey) {
    modelCache.set(cacheKey, { data: result, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  return result;
}

// --- Connection Testing (Real authenticated provider checks, zero simulations) ---
export async function testProviderConnection(
  provider: AIProvider,
  apiKey: string,
  options?: { baseUrl?: string | null; defaultModel?: string | null; customLabel?: string | null },
): Promise<ConnectionTestResult> {
  const start = Date.now();
  const trimmedKey = (apiKey || '').trim();
  const meta = PROVIDER_CATALOG[provider];
  const adapter = PROVIDER_REGISTRY[provider];

  if (provider === 'custom') {
    const displayName = options?.customLabel?.trim() || meta.name;
    let safeBase: string;
    try {
      safeBase = await assertSafeCustomBaseUrl(options?.baseUrl || '');
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid Base URL.',
        latencyMs: Date.now() - start,
      };
    }

    let modelCount: number | undefined;
    let listedModels: DiscoveredModelDTO[] = [];
    let modelsEndpointFound = false;

    try {
      const modelsRes = await fetch(`${safeBase}/models`, {
        method: 'GET',
        headers: buildAuthHeaders(adapter, trimmedKey),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      if (isRedirectStatus(modelsRes.status)) {
        return {
          ok: false,
          error: `${displayName} redirected (${modelsRes.status}). Enter the final destination Base URL directly.`,
          latencyMs: Date.now() - start,
        };
      }
      if (modelsRes.status === 401 || modelsRes.status === 403) {
        const errData = (await modelsRes.json().catch(() => ({}))) as unknown;
        const rawErr = scrubSecrets(extractApiErrorMessage(errData, modelsRes.status), trimmedKey ? [trimmedKey] : []);
        return {
          ok: false,
          error: createFriendlyHttpError(displayName, modelsRes.status, rawErr),
          latencyMs: Date.now() - start,
        };
      }
      if (modelsRes.ok) {
        modelsEndpointFound = true;
        const payload = (await modelsRes.json().catch(() => ({}))) as unknown;
        listedModels = parseOpenAICompatibleModelsPayload('custom', payload);
        modelCount = listedModels.length;
      }
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err), trimmedKey ? [trimmedKey] : []);
      return {
        ok: false,
        error: `Could not reach ${displayName} at ${safeBase}: ${msg}`,
        latencyMs: Date.now() - start,
      };
    }

    const configuredModel = options?.defaultModel?.trim();
    if (configuredModel) {
      if (modelsEndpointFound && listedModels.length > 0 && !listedModels.some((m) => m.id === configuredModel)) {
        const preview = listedModels.slice(0, 6).map((m) => m.id).join(', ');
        return {
          ok: false,
          modelCount,
          error: `Model "${configuredModel}" was not found at ${safeBase}. Available models: ${preview}${listedModels.length > 6 ? '...' : ''}`,
          latencyMs: Date.now() - start,
        };
      }
      try {
        const chatRes = await fetch(`${safeBase}/chat/completions`, {
          method: 'POST',
          headers: {
            ...buildAuthHeaders(adapter, trimmedKey),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: configuredModel,
            messages: [{ role: 'user', content: 'Reply with OK.' }],
            max_tokens: 10,
            temperature: 0,
          }),
          redirect: 'manual',
          signal: AbortSignal.timeout(30_000),
        });
        if (isRedirectStatus(chatRes.status)) {
          return {
            ok: false,
            error: `${displayName} redirected (${chatRes.status}) on /chat/completions. Enter the final destination Base URL directly.`,
            latencyMs: Date.now() - start,
          };
        }
        const chatData = (await chatRes.json().catch(() => ({}))) as {
          choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
          error?: { message?: string };
        };
        if (!chatRes.ok) {
          const rawErr = scrubSecrets(extractApiErrorMessage(chatData, chatRes.status), trimmedKey ? [trimmedKey] : []);
          return {
            ok: false,
            modelCount,
            error: createFriendlyHttpError(displayName, chatRes.status, rawErr),
            latencyMs: Date.now() - start,
          };
        }
        if (!chatData.choices || chatData.choices.length === 0) {
          return {
            ok: false,
            modelCount,
            error: `${displayName} responded without OpenAI-compatible choices for model "${configuredModel}".`,
            latencyMs: Date.now() - start,
          };
        }
        return {
          ok: true,
          modelTested: configuredModel,
          modelCount,
          latencyMs: Date.now() - start,
        };
      } catch (err) {
        const msg = scrubSecrets(err instanceof Error ? err.message : String(err), trimmedKey ? [trimmedKey] : []);
        return {
          ok: false,
          modelCount,
          error: `${displayName} /chat/completions request failed for "${configuredModel}": ${msg}`,
          latencyMs: Date.now() - start,
        };
      }
    }

    if (!modelsEndpointFound) {
      return {
        ok: false,
        error: `${displayName} at ${safeBase} did not expose /models. Enter a Model Name to test /chat/completions directly.`,
        latencyMs: Date.now() - start,
      };
    }

    return {
      ok: true,
      modelTested: `${listedModels.length} models listed`,
      modelCount: listedModels.length,
      latencyMs: Date.now() - start,
    };
  }

  if (!trimmedKey) {
    return { ok: false, error: 'API key cannot be empty.', latencyMs: 0 };
  }

  // OpenRouter's /models endpoint is public, so verify the actual key via /api/v1/key
  if (provider === 'openrouter' && adapter.verifyUrl) {
    try {
      const response = await fetch(adapter.verifyUrl, {
        method: 'GET',
        headers: buildAuthHeaders(adapter, trimmedKey),
        signal: AbortSignal.timeout(15_000),
      });
      const data = (await response.json().catch(() => ({}))) as unknown;
      if (!response.ok) {
        const msg = scrubSecrets(extractApiErrorMessage(data, response.status), [trimmedKey]);
        return {
          ok: false,
          error: createFriendlyHttpError(meta.name, response.status, msg),
          latencyMs: Date.now() - start,
        };
      }
      const catalog = await discoverProviderModels('openrouter', trimmedKey, { forceRefresh: true });
      return {
        ok: true,
        modelTested: 'key + models API',
        modelCount: catalog.models.length,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err), [trimmedKey]);
      return { ok: false, error: msg, latencyMs: Date.now() - start };
    }
  }

  // All other 7 providers require valid auth on their official models discovery endpoint (zero token cost!)
  try {
    const discovered = await discoverProviderModels(provider, trimmedKey, { forceRefresh: true });
    return {
      ok: true,
      modelTested: `${discovered.models.length} models listed`,
      modelCount: discovered.models.length,
      latencyMs: Date.now() - start,
    };
  } catch (err) {
    const msg = scrubSecrets(err instanceof Error ? err.message : String(err), [trimmedKey]);
    return {
      ok: false,
      error: msg,
      latencyMs: Date.now() - start,
    };
  }
}

// --- Move Generation Adapters ---
function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

async function requestGeminiMove(req: ChessMoveRequest): Promise<ChessMoveProposal> {
  const start = Date.now();
  const ai = createGeminiClient(req.apiKey);
  const prompt = buildChessPrompt(req);
  const modelLower = req.model.toLowerCase();

  const useMinimalThinking = modelLower === 'gemini-3.5-flash-lite';
  const useLowThinking =
    modelLower === 'gemini-helium' ||
    modelLower.startsWith('gemini-4-') ||
    modelLower.includes('flash');

  const callInteractions = async (includeThinkingLevel: boolean) => {
    const base = {
      model: req.model,
      input: prompt,
      system_instruction: SYSTEM_INSTRUCTION,
      store: false,
      stream: false as const,
      response_format: {
        type: 'text' as const,
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            move: { type: 'string', description: 'Exact SAN move from LEGAL_MOVES.' },
            rationale: { type: 'string', description: 'Max 12 words rationale.' },
          },
          required: ['move'],
        },
      },
    };
    if (includeThinkingLevel && useMinimalThinking) {
      return ai.interactions.create({
        ...base,
        generation_config: { thinking_level: 'minimal' },
      });
    }
    if (includeThinkingLevel && useLowThinking) {
      return ai.interactions.create({
        ...base,
        generation_config: { thinking_level: 'low' },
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
      // Retry without thinking_level only if the selected model rejects that field
      if (/thinking_level|thinkingConfig|400|INVALID_ARGUMENT/i.test(firstMsg) && (useMinimalThinking || useLowThinking)) {
        interaction = await callInteractions(false);
      } else {
        throw firstErr;
      }
    }

    const rawText = ('output_text' in interaction ? interaction.output_text : '')?.trim() || '';
    const extracted = extractMoveFromResponse(rawText);
    return {
      move: extracted.move,
      rationale: extracted.rationale,
      rawText,
      latencyMs: Date.now() - start,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const statusMatch = rawMsg.match(/\b(400|401|402|403|404|429|500|502|503)\b/);
    const status =
      typeof (err as { status?: number })?.status === 'number'
        ? (err as { status: number }).status
        : statusMatch
          ? Number(statusMatch[1])
          : null;
    throw classifyProviderError({
      provider: 'gemini',
      model: req.model,
      status,
      rawMessage: rawMsg,
      apiKey: req.apiKey,
    });
  }
}

async function requestAnthropicMove(req: ChessMoveRequest): Promise<ChessMoveProposal> {
  const start = Date.now();
  const adapter = PROVIDER_REGISTRY.anthropic;
  const prompt = buildChessPrompt(req);

  const body: Record<string, unknown> = {
    model: req.model,
    max_tokens: 220,
    system: SYSTEM_INSTRUCTION,
    messages: [{ role: 'user', content: prompt }],
  };

  let response: Response;
  try {
    response = await fetch(adapter.chatUrl!, {
      method: 'POST',
      headers: {
        ...buildAuthHeaders(adapter, req.apiKey),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(40_000),
    });
  } catch (err) {
    const msg = scrubSecrets(err instanceof Error ? err.message : String(err), [req.apiKey]);
    throw new ProviderApiError({
      kind: 'network',
      provider: 'anthropic',
      model: req.model,
      message: `Anthropic Claude (${req.model}) network error: ${msg}`,
    });
  }

  const data = (await response.json().catch(() => ({}))) as {
    content?: Array<{ type?: string; text?: string }>;
    error?: { message?: string };
  };

  if (!response.ok) {
    throw classifyProviderError({
      provider: 'anthropic',
      model: req.model,
      status: response.status,
      rawMessage: extractApiErrorMessage(data, response.status),
      headers: response.headers,
      apiKey: req.apiKey,
    });
  }

  const rawText = (data.content ?? [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text!)
    .join('\n')
    .trim();

  const extracted = extractMoveFromResponse(rawText);
  return {
    move: extracted.move,
    rationale: extracted.rationale,
    rawText,
    latencyMs: Date.now() - start,
  };
}

async function requestOpenAICompatibleMove(req: ChessMoveRequest): Promise<ChessMoveProposal> {
  const start = Date.now();
  const meta = PROVIDER_CATALOG[req.provider];
  const adapter = PROVIDER_REGISTRY[req.provider];
  const displayName = req.customLabel?.trim() || meta.name;
  const prompt = buildChessPrompt(req);
  const reasoning = isReasoningModel(req.provider, req.model);

  let targetChatUrl = adapter.chatUrl!;
  if (req.provider === 'custom') {
    let safeBase: string;
    try {
      safeBase = await assertSafeCustomBaseUrl(req.baseUrl || '');
    } catch (err) {
      throw new ProviderApiError({
        kind: 'bad_request',
        provider: req.provider,
        model: req.model,
        message: `${displayName} (${req.model}): ${err instanceof Error ? err.message : 'Invalid Base URL.'}`,
      });
    }
    targetChatUrl = `${safeBase}/chat/completions`;
  }

  const execute = async (useJsonFormat: boolean) => {
    const systemRole = req.provider === 'openai' && reasoning ? 'developer' : 'system';
    const body: Record<string, unknown> = {
      model: req.model,
      messages: [
        { role: systemRole, content: SYSTEM_INSTRUCTION },
        { role: 'user', content: prompt },
      ],
    };

    if (useJsonFormat && !(req.provider === 'deepseek' && reasoning)) {
      body.response_format = { type: 'json_object' };
    }

    if (req.provider === 'openai' && reasoning) {
      body.max_completion_tokens = 1200;
    } else if (reasoning) {
      body.max_tokens = 1200;
    } else {
      body.temperature = 0.25;
      body.max_tokens = req.provider === 'custom' ? 240 : 180;
    }

    let response: Response;
    try {
      response = await fetch(targetChatUrl, {
        method: 'POST',
        headers: {
          ...buildAuthHeaders(adapter, req.apiKey),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        redirect: req.provider === 'custom' ? 'manual' : 'follow',
        signal: AbortSignal.timeout(req.provider === 'custom' ? 60_000 : 45_000),
      });
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err), req.apiKey ? [req.apiKey] : []);
      throw new ProviderApiError({
        kind: 'network',
        provider: req.provider,
        model: req.model,
        message: `${displayName} (${req.model}) network error: ${msg}`,
      });
    }

    if (req.provider === 'custom' && isRedirectStatus(response.status)) {
      throw new ProviderApiError({
        kind: 'bad_request',
        provider: req.provider,
        model: req.model,
        status: response.status,
        message: `${displayName} (${req.model}) redirected (${response.status}). Enter the final Base URL directly.`,
      });
    }

    const data = (await response.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
      error?: { message?: string };
    };
    return { response, data };
  };

  let { response, data } = await execute(true);

  // If a specific model (common on OpenRouter/Groq/Cerebras/Ollama) rejects response_format, retry once without it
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
      apiKey: req.apiKey || undefined,
    });
  }

  const content = data.choices?.[0]?.message?.content;
  const rawText =
    typeof content === 'string'
      ? content.trim()
      : Array.isArray(content)
        ? content
            .filter((part) => typeof part?.text === 'string')
            .map((part) => part.text!)
            .join('\n')
            .trim()
        : '';

  const extracted = extractMoveFromResponse(rawText);
  return {
    move: extracted.move,
    rationale: extracted.rationale,
    rawText,
    latencyMs: Date.now() - start,
  };
}

export async function requestProviderMove(req: ChessMoveRequest): Promise<ChessMoveProposal> {
  const adapter = PROVIDER_REGISTRY[req.provider];
  if (!adapter) {
    throw new Error(`Unsupported provider: ${req.provider}`);
  }
  if (adapter.authMode === 'gemini_header') {
    return requestGeminiMove(req);
  }
  if (adapter.authMode === 'anthropic_header') {
    return requestAnthropicMove(req);
  }
  return requestOpenAICompatibleMove(req);
}
