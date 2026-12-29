import type {
  AIConnectionDTO,
  AIProvider,
  MatchDTO,
  MatchDetailDTO,
  ModelDiscoveryResponseDTO,
  ProviderMeta,
  ThinkingState,
  UserDTO,
} from '../../shared/types.ts';

// Hold optional Bearer token strictly in memory (never localStorage/sessionStorage).
// Primary browser session persistence uses the server's HttpOnly cookie.
let inMemoryToken: string | null = null;

export function setSessionToken(token: string | null): void {
  inMemoryToken = token;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'RookArena');
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const message =
      typeof data.error === 'string' && data.error
        ? data.error
        : `Request failed with status ${res.status}`;
    throw new ApiError(message, res.status);
  }
  return data as T;
}

export const api = {
  // Auth
  async me(): Promise<{ user: UserDTO | null; encryptionKeyConfigured: boolean }> {
    return request('/api/auth/me');
  },
  async register(payload: {
    email: string;
    displayName: string;
    password: string;
  }): Promise<{ user: UserDTO; token: string }> {
    const res = await request<{ user: UserDTO; token: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setSessionToken(res.token);
    return res;
  },
  async login(payload: {
    email: string;
    password: string;
  }): Promise<{ user: UserDTO; token: string }> {
    const res = await request<{ user: UserDTO; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setSessionToken(res.token);
    return res;
  },
  async logout(): Promise<void> {
    await request('/api/auth/logout', { method: 'POST' });
    setSessionToken(null);
  },

  // Account
  async updateProfile(displayName: string): Promise<{ user: UserDTO }> {
    return request('/api/account/profile', {
      method: 'PATCH',
      body: JSON.stringify({ displayName }),
    });
  },
  async changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
    return request('/api/account/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },
  async deleteAccount(): Promise<{ ok: boolean }> {
    const res = await request<{ ok: boolean }>('/api/account', { method: 'DELETE' });
    setSessionToken(null);
    return res;
  },

  // BYOK Connections
  async listConnections(): Promise<{
    connections: AIConnectionDTO[];
    encryptionKeyConfigured: boolean;
  }> {
    return request('/api/connections');
  },
  async createConnection(payload: {
    provider: AIProvider;
    label: string;
    apiKey?: string;
    baseUrl?: string | null;
    defaultModel?: string | null;
  }): Promise<{ connection: AIConnectionDTO }> {
    return request('/api/connections', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateConnection(
    id: string,
    payload: {
      label?: string;
      apiKey?: string;
      clearApiKey?: boolean;
      baseUrl?: string | null;
      defaultModel?: string | null;
    },
  ): Promise<{ connection: AIConnectionDTO }> {
    return request(`/api/connections/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  // Providers & Live Model Discovery
  async listProviders(): Promise<{ providers: ProviderMeta[] }> {
    return request('/api/providers');
  },
  async listPublicProviderModels(
    provider: AIProvider,
    refresh = false,
  ): Promise<ModelDiscoveryResponseDTO> {
    const q = refresh ? '?refresh=1' : '';
    return request(`/api/providers/${encodeURIComponent(provider)}/models${q}`);
  },
  async listConnectionModels(
    id: string,
    refresh = false,
  ): Promise<ModelDiscoveryResponseDTO> {
    const q = refresh ? '?refresh=1' : '';
    return request(`/api/connections/${encodeURIComponent(id)}/models${q}`);
  },
  async testConnection(id: string): Promise<{
    ok: boolean;
    modelTested?: string;
    modelCount?: number;
    latencyMs?: number;
    error?: string;
    connection: AIConnectionDTO;
  }> {
    return request(`/api/connections/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    });
  },
  async deleteConnection(id: string): Promise<{ ok: boolean }> {
    return request(`/api/connections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // Public & Private Matches
  async listPublicMatches(status?: 'live' | 'completed'): Promise<{ matches: MatchDTO[] }> {
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    return request(`/api/public/matches${q}`);
  },
  async listMyMatches(): Promise<{ matches: MatchDTO[] }> {
    return request('/api/matches');
  },
  async createMatch(payload: {
    title?: string;
    whiteConnectionId: string;
    whiteModel: string;
    whiteFallbackConnectionId?: string | null;
    whiteFallbackModel?: string | null;
    blackConnectionId: string;
    blackModel: string;
    blackFallbackConnectionId?: string | null;
    blackFallbackModel?: string | null;
    isPublic: boolean;
    moveDelayMs: number;
    maxPlies: number;
    autoStart: boolean;
  }): Promise<MatchDetailDTO> {
    return request('/api/matches', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateMatchPlayers(
    id: string,
    payload: {
      whiteConnectionId?: string;
      whiteModel?: string;
      whiteFallbackConnectionId?: string | null;
      whiteFallbackModel?: string | null;
      blackConnectionId?: string;
      blackModel?: string;
      blackFallbackConnectionId?: string | null;
      blackFallbackModel?: string | null;
      resume?: boolean;
    },
  ): Promise<{ match: MatchDTO }> {
    return request(`/api/matches/${encodeURIComponent(id)}/players`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async getMatch(id: string): Promise<MatchDetailDTO & { thinking: ThinkingState | null }> {
    return request(`/api/matches/${encodeURIComponent(id)}`);
  },
  async startMatch(id: string): Promise<{ match: MatchDTO }> {
    return request(`/api/matches/${encodeURIComponent(id)}/start`, { method: 'POST' });
  },
  async pauseMatch(id: string): Promise<{ match: MatchDTO }> {
    return request(`/api/matches/${encodeURIComponent(id)}/pause`, { method: 'POST' });
  },
  async abortMatch(id: string): Promise<{ match: MatchDTO }> {
    return request(`/api/matches/${encodeURIComponent(id)}/abort`, { method: 'POST' });
  },
  async setMatchVisibility(id: string, isPublic: boolean): Promise<{ match: MatchDTO }> {
    return request(`/api/matches/${encodeURIComponent(id)}/visibility`, {
      method: 'PATCH',
      body: JSON.stringify({ isPublic }),
    });
  },
  async deleteMatch(id: string): Promise<{ ok: boolean }> {
    return request(`/api/matches/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
};

export function getMatchWebSocketUrl(matchId: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}`;
}
