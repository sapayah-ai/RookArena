export const AI_PROVIDERS = [
  'gemini',
  'groq',
  'openrouter',
  'cerebras',
  'openai',
  'anthropic',
  'xai',
  'deepseek',
  'custom',
] as const;

export type AIProvider = (typeof AI_PROVIDERS)[number];

export type ProviderApiStyle = 'gemini' | 'anthropic' | 'openai_compatible';

export type ModelPricingTier = 'free' | 'limited_free' | 'paid' | 'unknown';

export interface ProviderMeta {
  id: AIProvider;
  name: string;
  shortName: string;
  apiStyle: ProviderApiStyle;
  description: string;
  keyPlaceholder: string;
  docsUrl: string;
  supportsPublicDiscovery: boolean;
  requiresApiKey?: boolean;
  requiresBaseUrl?: boolean;
  providerBillingClass: 'limited_free' | 'mixed' | 'paid';
  billingSummary: string;
}

export const PROVIDER_CATALOG: Record<AIProvider, ProviderMeta> = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    shortName: 'Gemini',
    apiStyle: 'gemini',
    description: 'Fast and reasoning Gemini models via Google AI.',
    keyPlaceholder: 'AIza...',
    docsUrl: 'https://aistudio.google.com/apikey',
    supportsPublicDiscovery: false,
    providerBillingClass: 'limited_free',
    billingSummary:
      'Rate-limited free tier available on eligible models; individual model pricing is not returned by the models API.',
  },
  groq: {
    id: 'groq',
    name: 'Groq',
    shortName: 'Groq',
    apiStyle: 'openai_compatible',
    description: 'Ultra-low-latency inference ideal for fast chess games.',
    keyPlaceholder: 'gsk_...',
    docsUrl: 'https://console.groq.com/keys',
    supportsPublicDiscovery: false,
    providerBillingClass: 'limited_free',
    billingSummary:
      'Offers a rate-limited free tier depending on model and account; per-model pricing is not returned by the models API.',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    shortName: 'OpenRouter',
    apiStyle: 'openai_compatible',
    description: 'Unified gateway to hundreds of free and paid models.',
    keyPlaceholder: 'sk-or-...',
    docsUrl: 'https://openrouter.ai/keys',
    supportsPublicDiscovery: true,
    providerBillingClass: 'mixed',
    billingSummary:
      'Per-model pricing is reported directly by OpenRouter. Free models ($0 prompt & completion) are rate-limited.',
  },
  cerebras: {
    id: 'cerebras',
    name: 'Cerebras',
    shortName: 'Cerebras',
    apiStyle: 'openai_compatible',
    description: 'High-speed wafer-scale inference for instant moves.',
    keyPlaceholder: 'csk-...',
    docsUrl: 'https://cloud.cerebras.ai',
    supportsPublicDiscovery: false,
    providerBillingClass: 'limited_free',
    billingSummary:
      'Offers rate-limited free tier access on eligible accounts; per-model pricing is not returned by the models API.',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    shortName: 'OpenAI',
    apiStyle: 'openai_compatible',
    description: 'GPT chat and o-series reasoning models.',
    keyPlaceholder: 'sk-...',
    docsUrl: 'https://platform.openai.com/api-keys',
    supportsPublicDiscovery: false,
    providerBillingClass: 'paid',
    billingSummary: 'Usage-billed paid API. Per-model pricing is not returned by the models API.',
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic Claude',
    shortName: 'Claude',
    apiStyle: 'anthropic',
    description: 'Claude models via the official Anthropic Messages API.',
    keyPlaceholder: 'sk-ant-...',
    docsUrl: 'https://console.anthropic.com/settings/keys',
    supportsPublicDiscovery: false,
    providerBillingClass: 'paid',
    billingSummary: 'Usage-billed paid API. Per-model pricing is not returned by the models API.',
  },
  xai: {
    id: 'xai',
    name: 'xAI Grok',
    shortName: 'Grok',
    apiStyle: 'openai_compatible',
    description: 'Grok chat and reasoning models from xAI.',
    keyPlaceholder: 'xai-...',
    docsUrl: 'https://console.x.ai',
    supportsPublicDiscovery: false,
    providerBillingClass: 'paid',
    billingSummary: 'Usage-billed paid API. Per-model pricing is not returned by the models API.',
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    shortName: 'DeepSeek',
    apiStyle: 'openai_compatible',
    description: 'DeepSeek Chat and Reasoner models.',
    keyPlaceholder: 'sk-...',
    docsUrl: 'https://platform.deepseek.com/api_keys',
    supportsPublicDiscovery: false,
    providerBillingClass: 'paid',
    billingSummary: 'Usage-billed paid API. Per-model pricing is not returned by the models API.',
  },
  custom: {
    id: 'custom',
    name: 'Custom Provider',
    shortName: 'Custom',
    apiStyle: 'openai_compatible',
    description: 'Any OpenAI-compatible API server (Ollama on Kaggle/Colab, vLLM, LM Studio).',
    keyPlaceholder: 'Optional API key (leave blank if not required)',
    docsUrl: 'https://github.com/ollama/ollama/blob/main/docs/openai.md',
    supportsPublicDiscovery: false,
    requiresApiKey: false,
    requiresBaseUrl: true,
    providerBillingClass: 'mixed',
    billingSummary:
      'Connect your own external OpenAI-compatible /v1 endpoint (such as Kaggle or Google Colab Ollama tunnels). API key is optional.',
  },
};

export interface DiscoveredModelDTO {
  id: string;
  name: string;
  provider: AIProvider;
  available: boolean;
  pricingTier: ModelPricingTier;
  pricingNote?: string | null;
  promptPricePer1M?: number | null;
  completionPricePer1M?: number | null;
  contextLength?: number | null;
  supportsJson?: boolean | null;
  isReasoning?: boolean;
}

export interface ModelDiscoveryResponseDTO {
  provider: AIProvider;
  models: DiscoveredModelDTO[];
  source: 'live_api' | 'public_api';
  fetchedAt: string;
  cached: boolean;
  billingSummary: string;
  warning?: string | null;
}

export type MatchStatus =
  | 'waiting'
  | 'running'
  | 'paused'
  | 'completed'
  | 'aborted'
  | 'error';

export type MatchResult = '1-0' | '0-1' | '1/2-1/2' | null;

export const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export interface UserDTO {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string | null;
  createdAt: string;
  lastLoginAt?: string;
  updatedAt: string;
}

export interface AIConnectionDTO {
  id: string;
  provider: AIProvider;
  label: string;
  keyHint: string;
  hasApiKey?: boolean;
  baseUrl?: string | null;
  defaultModel?: string | null;
  lastTestedAt: string | null;
  lastTestStatus: 'ok' | 'error' | 'untested';
  lastTestError: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ProviderErrorKind =
  | 'rate_limit'
  | 'quota_exhausted'
  | 'auth'
  | 'not_found'
  | 'bad_request'
  | 'network'
  | 'invalid_response'
  | 'unknown';

export interface MatchErrorMeta {
  kind: ProviderErrorKind;
  color: 'w' | 'b';
  provider: AIProvider;
  model: string;
  quotaLimit: string | null;
  retryAfterMs: number | null;
  retryAt: string | null;
  isDailyQuota: boolean;
  fallbackAttempted?: boolean;
  fallbackProvider?: AIProvider | null;
  fallbackModel?: string | null;
}

export interface MatchDTO {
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
  whiteFallbackConnectionId?: string | null;
  whiteFallbackProvider?: AIProvider | null;
  whiteFallbackModel?: string | null;
  whiteFallbackLabel?: string | null;
  blackConnectionId: string | null;
  blackProvider: AIProvider;
  blackModel: string;
  blackLabel: string;
  blackFallbackConnectionId?: string | null;
  blackFallbackProvider?: AIProvider | null;
  blackFallbackModel?: string | null;
  blackFallbackLabel?: string | null;
  moveDelayMs: number;
  maxPlies: number;
  currentFen: string;
  pgn: string;
  turn: 'w' | 'b';
  moveCount: number;
  result: MatchResult;
  resultReason: string | null;
  errorMessage: string | null;
  errorMeta?: MatchErrorMeta | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  spectatorCount?: number;
  isOwner?: boolean;
  runnerActive?: boolean;
}

export interface MoveDTO {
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

export interface MatchDetailDTO {
  match: MatchDTO;
  moves: MoveDTO[];
}

export interface ThinkingState {
  color: 'w' | 'b';
  provider: AIProvider;
  model: string;
  label: string;
  attempt: number;
  startedAt: string;
}

export type ServerWsEvent =
  | { type: 'match:state'; match: MatchDTO; moves: MoveDTO[]; thinking: ThinkingState | null }
  | { type: 'match:move'; move: MoveDTO; match: MatchDTO }
  | { type: 'match:thinking'; thinking: ThinkingState | null }
  | { type: 'match:status'; match: MatchDTO }
  | { type: 'match:error'; message: string; errorMeta?: MatchErrorMeta | null; match: MatchDTO }
  | {
      type: 'match:fallback';
      color: 'w' | 'b';
      fromProvider: AIProvider;
      fromModel: string;
      toProvider: AIProvider;
      toModel: string;
      reason: string;
      match: MatchDTO;
    }
  | { type: 'match:spectators'; count: number }
  | { type: 'pong' };
