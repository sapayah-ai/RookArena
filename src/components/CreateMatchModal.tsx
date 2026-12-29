import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronUp, RefreshCw, X } from 'lucide-react';
import type {
  AIConnectionDTO,
  DiscoveredModelDTO,
  MatchDTO,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { pricingTierLabel, providerDisplayName } from '../lib/chessUtils.ts';

interface CreateMatchModalProps {
  connections: AIConnectionDTO[];
  onClose: () => void;
  onCreated: (match: MatchDTO) => void;
  onGoToProviders: () => void;
}

interface SideDiscoveryState {
  loading: boolean;
  models: DiscoveredModelDTO[];
  error: string | null;
}

function formatConnOptionLabel(c: AIConnectionDTO): string {
  if (c.provider === 'custom' && c.baseUrl) {
    try {
      const host = new URL(c.baseUrl).host;
      return `${c.label} (Custom · ${host})`;
    } catch {
      return `${c.label} (Custom)`;
    }
  }
  return `${c.label} (${providerDisplayName(c.provider)})`;
}

export function CreateMatchModal({
  connections,
  onClose,
  onCreated,
  onGoToProviders,
}: CreateMatchModalProps) {
  const firstConn = connections[0];
  const secondConn = connections[1] || connections[0];

  const [title, setTitle] = useState('');
  const [whiteConnId, setWhiteConnId] = useState(firstConn?.id || '');
  const [whiteModel, setWhiteModel] = useState('');
  const [whiteCustom, setWhiteCustom] = useState('');

  const [blackConnId, setBlackConnId] = useState(secondConn?.id || '');
  const [blackModel, setBlackModel] = useState('');
  const [blackCustom, setBlackCustom] = useState('');

  // Optional automatic fallback on 429 / quota exhaustion
  const [showFallback, setShowFallback] = useState(false);
  const [whiteFbConnId, setWhiteFbConnId] = useState('');
  const [whiteFbModel, setWhiteFbModel] = useState('');
  const [whiteFbCustom, setWhiteFbCustom] = useState('');
  const [blackFbConnId, setBlackFbConnId] = useState('');
  const [blackFbModel, setBlackFbModel] = useState('');
  const [blackFbCustom, setBlackFbCustom] = useState('');

  const [discoveryByConn, setDiscoveryByConn] = useState<Record<string, SideDiscoveryState>>({});

  const [moveDelayMs, setMoveDelayMs] = useState(1200);
  const [maxPlies, setMaxPlies] = useState(160);
  const [isPublic, setIsPublic] = useState(true);
  const [autoStart, setAutoStart] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadModels = useCallback(async (connId: string, refresh = false) => {
    if (!connId) return;
    setDiscoveryByConn((prev) => ({
      ...prev,
      [connId]: {
        loading: true,
        models: prev[connId]?.models ?? [],
        error: null,
      },
    }));
    try {
      const res = await api.listConnectionModels(connId, refresh);
      setDiscoveryByConn((prev) => ({
        ...prev,
        [connId]: { loading: false, models: res.models, error: null },
      }));
    } catch (err) {
      setDiscoveryByConn((prev) => ({
        ...prev,
        [connId]: {
          loading: false,
          models: [],
          error: err instanceof Error ? err.message : 'Unable to discover models.',
        },
      }));
    }
  }, []);

  // Automatically fetch live models for selected White connection
  useEffect(() => {
    if (whiteConnId && !discoveryByConn[whiteConnId]) {
      loadModels(whiteConnId, false);
    }
  }, [whiteConnId, discoveryByConn, loadModels]);

  // Automatically fetch live models for selected Black connection
  useEffect(() => {
    if (blackConnId && !discoveryByConn[blackConnId]) {
      loadModels(blackConnId, false);
    }
  }, [blackConnId, discoveryByConn, loadModels]);

  // Fetch models for optional fallback connections when selected
  useEffect(() => {
    if (whiteFbConnId && !discoveryByConn[whiteFbConnId]) {
      loadModels(whiteFbConnId, false);
    }
  }, [whiteFbConnId, discoveryByConn, loadModels]);

  useEffect(() => {
    if (blackFbConnId && !discoveryByConn[blackFbConnId]) {
      loadModels(blackFbConnId, false);
    }
  }, [blackFbConnId, discoveryByConn, loadModels]);

  const whiteState = discoveryByConn[whiteConnId];
  const blackState = discoveryByConn[blackConnId];

  // Auto-select defaultModel (for Custom Provider) or first discovered model when connection models load
  useEffect(() => {
    const conn = connections.find((c) => c.id === whiteConnId);
    const preferred = conn?.defaultModel?.trim() || '';
    const models = whiteState?.models ?? [];
    if (models.length === 0) {
      if (whiteState && !whiteState.loading && whiteModel !== '__custom__') {
        setWhiteModel('__custom__');
        if (preferred) setWhiteCustom(preferred);
      }
      return;
    }
    if (whiteModel !== '__custom__' && !models.some((m) => m.id === whiteModel)) {
      const matchedPreferred = preferred && models.find((m) => m.id === preferred);
      setWhiteModel(matchedPreferred ? matchedPreferred.id : models[0].id);
    }
  }, [whiteConnId, whiteState?.models, whiteState?.loading]);

  useEffect(() => {
    const conn = connections.find((c) => c.id === blackConnId);
    const preferred = conn?.defaultModel?.trim() || '';
    const models = blackState?.models ?? [];
    if (models.length === 0) {
      if (blackState && !blackState.loading && blackModel !== '__custom__') {
        setBlackModel('__custom__');
        if (preferred) setBlackCustom(preferred);
      }
      return;
    }
    if (blackModel !== '__custom__' && !models.some((m) => m.id === blackModel)) {
      const matchedPreferred = preferred && models.find((m) => m.id === preferred);
      if (matchedPreferred) {
        setBlackModel(matchedPreferred.id);
      } else {
        // Pick second model if same connection & multiple options exist
        const idx = whiteConnId === blackConnId && models.length > 1 ? 1 : 0;
        setBlackModel(models[idx].id);
      }
    }
  }, [blackConnId, blackState?.models, blackState?.loading]);

  const whiteFbState = whiteFbConnId ? discoveryByConn[whiteFbConnId] : undefined;
  const blackFbState = blackFbConnId ? discoveryByConn[blackFbConnId] : undefined;

  useEffect(() => {
    if (!whiteFbConnId) return;
    const conn = connections.find((c) => c.id === whiteFbConnId);
    const preferred = conn?.defaultModel?.trim() || '';
    const models = whiteFbState?.models ?? [];
    if (models.length === 0) {
      if (whiteFbState && !whiteFbState.loading && whiteFbModel !== '__custom__') {
        setWhiteFbModel('__custom__');
        if (preferred) setWhiteFbCustom(preferred);
      }
      return;
    }
    if (whiteFbModel !== '__custom__' && !models.some((m) => m.id === whiteFbModel)) {
      const matchedPreferred = preferred && models.find((m) => m.id === preferred);
      if (matchedPreferred) {
        setWhiteFbModel(matchedPreferred.id);
      } else {
        const idx = whiteFbConnId === whiteConnId && models.length > 1 ? 1 : 0;
        setWhiteFbModel(models[idx].id);
      }
    }
  }, [whiteFbConnId, whiteFbState?.models, whiteFbState?.loading]);

  useEffect(() => {
    if (!blackFbConnId) return;
    const conn = connections.find((c) => c.id === blackFbConnId);
    const preferred = conn?.defaultModel?.trim() || '';
    const models = blackFbState?.models ?? [];
    if (models.length === 0) {
      if (blackFbState && !blackFbState.loading && blackFbModel !== '__custom__') {
        setBlackFbModel('__custom__');
        if (preferred) setBlackFbCustom(preferred);
      }
      return;
    }
    if (blackFbModel !== '__custom__' && !models.some((m) => m.id === blackFbModel)) {
      const matchedPreferred = preferred && models.find((m) => m.id === preferred);
      if (matchedPreferred) {
        setBlackFbModel(matchedPreferred.id);
      } else {
        const idx = blackFbConnId === blackConnId && models.length > 1 ? 1 : 0;
        setBlackFbModel(models[idx].id);
      }
    }
  }, [blackFbConnId, blackFbState?.models, blackFbState?.loading]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const chosenWhiteModel = whiteModel === '__custom__' ? whiteCustom.trim() : whiteModel;
    const chosenBlackModel = blackModel === '__custom__' ? blackCustom.trim() : blackModel;

    if (!whiteConnId || !blackConnId) {
      setError('Select a connected AI provider for both White and Black.');
      return;
    }
    if (!chosenWhiteModel || !chosenBlackModel) {
      setError('Select or enter a model ID for both White and Black.');
      return;
    }

    const chosenWhiteFbModel = whiteFbConnId
      ? whiteFbModel === '__custom__'
        ? whiteFbCustom.trim()
        : whiteFbModel.trim()
      : null;
    const chosenBlackFbModel = blackFbConnId
      ? blackFbModel === '__custom__'
        ? blackFbCustom.trim()
        : blackFbModel.trim()
      : null;

    if (whiteFbConnId && !chosenWhiteFbModel) {
      setError('Select or enter a fallback model for White, or set White fallback to None.');
      return;
    }
    if (blackFbConnId && !chosenBlackFbModel) {
      setError('Select or enter a fallback model for Black, or set Black fallback to None.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.createMatch({
        title: title.trim() || undefined,
        whiteConnectionId: whiteConnId,
        whiteModel: chosenWhiteModel,
        whiteFallbackConnectionId: whiteFbConnId || null,
        whiteFallbackModel: whiteFbConnId ? chosenWhiteFbModel : null,
        blackConnectionId: blackConnId,
        blackModel: chosenBlackModel,
        blackFallbackConnectionId: blackFbConnId || null,
        blackFallbackModel: blackFbConnId ? chosenBlackFbModel : null,
        isPublic,
        moveDelayMs,
        maxPlies,
        autoStart,
      });
      onCreated(res.match);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create match.');
    } finally {
      setSubmitting(false);
    }
  };

  const renderFallbackConfig = (side: 'White' | 'Black') => {
    const isWhite = side === 'White';
    const connId = isWhite ? whiteFbConnId : blackFbConnId;
    const setConnId = isWhite ? setWhiteFbConnId : setBlackFbConnId;
    const model = isWhite ? whiteFbModel : blackFbModel;
    const setModel = isWhite ? setWhiteFbModel : setBlackFbModel;
    const custom = isWhite ? whiteFbCustom : blackFbCustom;
    const setCustom = isWhite ? setWhiteFbCustom : setBlackFbCustom;
    const state = connId ? discoveryByConn[connId] : undefined;
    const models = state?.models ?? [];

    return (
      <div className="space-y-2.5 rounded-lg border border-[#1E2E52] bg-[#060B18]/60 p-3.5">
        <p className="text-xs font-medium text-slate-200">{side} Fallback</p>
        <select
          aria-label={`${side} fallback provider`}
          value={connId}
          onChange={(e) => {
            const nextId = e.target.value;
            setConnId(nextId);
            if (!nextId) {
              setModel('');
              setCustom('');
            } else {
              const nextModels = discoveryByConn[nextId]?.models ?? [];
              setModel(nextModels[0]?.id ?? '');
            }
          }}
          className="w-full rounded-lg border border-[#24375A] bg-[#0A1224] px-3 py-2 text-xs text-white focus:border-[#2E7CF6] focus:outline-none"
        >
          <option value="">None (pause on quota limit)</option>
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {formatConnOptionLabel(c)}
            </option>
          ))}
        </select>
        {connId && (
          <>
            {state?.loading ? (
              <p className="text-[11px] text-slate-400">Loading models...</p>
            ) : (
              <select
                aria-label={`${side} fallback model`}
                value={model || (models[0]?.id ?? '__custom__')}
                onChange={(e) => setModel(e.target.value)}
                className="w-full rounded-lg border border-[#24375A] bg-[#0A1224] px-3 py-2 text-xs text-white focus:border-[#2E7CF6] focus:outline-none"
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id} ({pricingTierLabel(m.pricingTier)})
                  </option>
                ))}
                <option value="__custom__">Enter custom model ID...</option>
              </select>
            )}
            {(model === '__custom__' || (!state?.loading && models.length === 0)) && (
              <input
                type="text"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                placeholder="Exact fallback model ID"
                className="w-full rounded-lg border border-[#24375A] bg-[#0A1224] px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none"
              />
            )}
          </>
        )}
      </div>
    );
  };

  const renderSideConfig = (side: 'White' | 'Black') => {
    const isWhite = side === 'White';
    const connId = isWhite ? whiteConnId : blackConnId;
    const setConnId = isWhite ? setWhiteConnId : setBlackConnId;
    const model = isWhite ? whiteModel : blackModel;
    const setModel = isWhite ? setWhiteModel : setBlackModel;
    const custom = isWhite ? whiteCustom : blackCustom;
    const setCustom = isWhite ? setWhiteCustom : setBlackCustom;
    const state = isWhite ? whiteState : blackState;
    const models = state?.models ?? [];

    return (
      <div className="space-y-3 rounded-lg border border-[#1E2E52] bg-[#060B18]/70 p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-semibold text-white">{side} Player</p>
          <button
            type="button"
            disabled={!connId || state?.loading}
            onClick={() => loadModels(connId, true)}
            className="inline-flex items-center gap-1 text-[11px] text-[#4C94FF] hover:text-white disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${state?.loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <div>
          <label htmlFor={`${side}-conn`} className="block text-xs text-slate-400 mb-1">
            Provider Connection
          </label>
          <select
            id={`${side}-conn`}
            value={connId}
            onChange={(e) => {
              const nextId = e.target.value;
              setConnId(nextId);
              const nextConn = connections.find((c) => c.id === nextId);
              setModel('');
              setCustom(nextConn?.defaultModel?.trim() || '');
            }}
            className="w-full rounded-lg border border-[#24375A] bg-[#0A1224] px-3 py-2 text-sm text-white focus:border-[#2E7CF6] focus:outline-none"
          >
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {formatConnOptionLabel(c)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={`${side}-model`} className="block text-xs text-slate-400 mb-1">
            Live Discovered Model
          </label>
          {state?.loading ? (
            <div className="rounded-lg border border-[#24375A] bg-[#0A1224] px-3 py-2 text-xs text-slate-400">
              Loading models from provider API...
            </div>
          ) : (
            <select
              id={`${side}-model`}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="w-full rounded-lg border border-[#24375A] bg-[#0A1224] px-3 py-2 text-sm text-white focus:border-[#2E7CF6] focus:outline-none"
            >
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id} ({pricingTierLabel(m.pricingTier)})
                </option>
              ))}
              <option value="__custom__">Enter custom model ID...</option>
            </select>
          )}
        </div>

        {state?.error && (
          <p className="text-[11px] leading-snug text-amber-300">
            Discovery error: {state.error} You can still enter a custom model ID below.
          </p>
        )}

        {!state?.loading && models.length > 0 && (
          <p className="text-[11px] text-slate-500">
            {models.length} live model{models.length === 1 ? '' : 's'} fetched from provider API.
          </p>
        )}

        {model === '__custom__' && (
          <input
            type="text"
            required
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="Exact model ID (e.g., from provider docs)"
            className="w-full rounded-lg border border-[#24375A] bg-[#0A1224] px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none"
          />
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-match-title"
    >
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-xl border border-[#24375A] bg-[#0A1224] p-6 sm:p-7">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#1E2E52]">
          <div>
            <h2 id="create-match-title" className="font-display text-xl font-semibold text-white">
              Create AI-vs-AI Match
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Models are fetched live from each selected connection&apos;s official API. Both
              players must belong to your account.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close dialog"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-[#13203C] hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {connections.length === 0 ? (
          <div className="py-10 text-center space-y-4">
            <p className="text-sm text-slate-300">
              Connect at least one AI provider API key before launching a match.
            </p>
            <div className="flex justify-center gap-3">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[#2A3F66] px-4 py-2 text-sm text-slate-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onGoToProviders();
                }}
                className="rounded-lg bg-[#2E7CF6] px-4 py-2 text-sm font-medium text-white hover:bg-[#4C94FF] cursor-pointer"
              >
                Connect AI Providers
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-5">
            <div>
              <label htmlFor="match-title" className="block text-xs font-medium text-slate-300 mb-1.5">
                Match Title (Optional)
              </label>
              <input
                id="match-title"
                type="text"
                maxLength={100}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Cross-Provider Grandmaster Duel"
                className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              {renderSideConfig('White')}
              {renderSideConfig('Black')}
            </div>

            <div className="rounded-lg border border-[#1E2E52] bg-[#060B18]/40">
              <button
                type="button"
                onClick={() => setShowFallback((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
              >
                <span>Automatic Quota Fallback (Optional)</span>
                {showFallback ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {showFallback && (
                <div className="border-t border-[#1E2E52] p-4 space-y-3">
                  <p className="text-[11px] leading-relaxed text-slate-400">
                    If a player hits HTTP 429 or exhausts its daily quota, RookArena automatically
                    switches to the configured backup model without repeating failed requests or
                    losing the board position.
                  </p>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    {renderFallbackConfig('White')}
                    {renderFallbackConfig('Black')}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="move-delay" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Delay Between Moves
                </label>
                <select
                  id="move-delay"
                  value={moveDelayMs}
                  onChange={(e) => setMoveDelayMs(Number(e.target.value))}
                  className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3 py-2 text-sm text-white focus:border-[#2E7CF6] focus:outline-none"
                >
                  <option value={500}>Fast (0.5 s)</option>
                  <option value={1200}>Balanced (1.2 s)</option>
                  <option value={2500}>Deliberate (2.5 s)</option>
                  <option value={5000}>Broadcast (5 s)</option>
                </select>
              </div>

              <div>
                <label htmlFor="max-plies" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Safety Limit (Max Plies)
                </label>
                <select
                  id="max-plies"
                  value={maxPlies}
                  onChange={(e) => setMaxPlies(Number(e.target.value))}
                  className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3 py-2 text-sm text-white focus:border-[#2E7CF6] focus:outline-none"
                >
                  <option value={60}>60 plies (30 moves each)</option>
                  <option value={100}>100 plies (50 moves each)</option>
                  <option value={160}>160 plies (80 moves each)</option>
                  <option value={240}>240 plies (120 moves each)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-6 pt-1 text-sm text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPublic}
                  onChange={(e) => setIsPublic(e.target.checked)}
                  className="h-4 w-4 accent-[#2E7CF6] rounded"
                />
                <span>Public spectator URL (read-only)</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoStart}
                  onChange={(e) => setAutoStart(e.target.checked)}
                  className="h-4 w-4 accent-[#2E7CF6] rounded"
                />
                <span>Start immediately after creating</span>
              </label>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/35 bg-red-950/35 px-3.5 py-2.5 text-xs text-red-200"
              >
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#1E2E52]">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[#2A3F66] px-4 py-2 text-sm font-medium text-slate-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-[#2E7CF6] px-5 py-2 text-sm font-medium text-white hover:bg-[#4C94FF] disabled:opacity-60 cursor-pointer"
              >
                {submitting ? 'Creating...' : autoStart ? 'Create & Start Match' : 'Create Match'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
