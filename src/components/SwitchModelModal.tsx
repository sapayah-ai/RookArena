import { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, RefreshCw, ShieldAlert, X } from 'lucide-react';
import type {
  AIConnectionDTO,
  DiscoveredModelDTO,
  MatchDTO,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { pricingTierLabel, providerDisplayName } from '../lib/chessUtils.ts';

interface SwitchModelModalProps {
  match: MatchDTO;
  initialSide?: 'w' | 'b';
  onClose: () => void;
  onUpdated: (match: MatchDTO) => void;
}

interface DiscoveryState {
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

export function SwitchModelModal({
  match,
  initialSide,
  onClose,
  onUpdated,
}: SwitchModelModalProps) {
  const [connections, setConnections] = useState<AIConnectionDTO[]>([]);
  const [loadingConns, setLoadingConns] = useState(true);
  const [discoveryByConn, setDiscoveryByConn] = useState<Record<string, DiscoveryState>>({});

  // Primary selections
  const [whiteConnId, setWhiteConnId] = useState(match.whiteConnectionId || '');
  const [whiteModel, setWhiteModel] = useState(match.whiteModel);
  const [whiteCustom, setWhiteCustom] = useState(match.whiteModel);

  const [blackConnId, setBlackConnId] = useState(match.blackConnectionId || '');
  const [blackModel, setBlackModel] = useState(match.blackModel);
  const [blackCustom, setBlackCustom] = useState(match.blackModel);

  // Fallback selections
  const [whiteFbConnId, setWhiteFbConnId] = useState(match.whiteFallbackConnectionId || '');
  const [whiteFbModel, setWhiteFbModel] = useState(match.whiteFallbackModel || '');
  const [whiteFbCustom, setWhiteFbCustom] = useState(match.whiteFallbackModel || '');

  const [blackFbConnId, setBlackFbConnId] = useState(match.blackFallbackConnectionId || '');
  const [blackFbModel, setBlackFbModel] = useState(match.blackFallbackModel || '');
  const [blackFbCustom, setBlackFbCustom] = useState(match.blackFallbackModel || '');

  const [activeTab, setActiveTab] = useState<'w' | 'b'>(
    initialSide ?? (match.turn === 'b' ? 'b' : 'w'),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .listConnections()
      .then((res) => {
        if (!active) return;
        setConnections(res.connections);
        if (!whiteConnId && res.connections[0]) setWhiteConnId(res.connections[0].id);
        if (!blackConnId && res.connections[0]) setBlackConnId(res.connections[0].id);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load provider connections.');
      })
      .finally(() => {
        if (active) setLoadingConns(false);
      });
    return () => {
      active = false;
    };
  }, []);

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

  // Load discovery for any selected connection across primary + fallback
  useEffect(() => {
    const ids = [whiteConnId, blackConnId, whiteFbConnId, blackFbConnId].filter(Boolean);
    for (const id of ids) {
      if (!discoveryByConn[id]) {
        loadModels(id, false);
      }
    }
  }, [whiteConnId, blackConnId, whiteFbConnId, blackFbConnId, discoveryByConn, loadModels]);

  // Keep existing model value visible even if not in discovered list
  const resolveSelectedModel = (model: string, custom: string) =>
    model === '__custom__' ? custom.trim() : model.trim();

  const renderModelSelect = (opts: {
    idPrefix: string;
    label: string;
    connId: string;
    model: string;
    custom: string;
    onConnChange: (id: string) => void;
    onModelChange: (m: string) => void;
    onCustomChange: (c: string) => void;
    allowNone?: boolean;
  }) => {
    const state = opts.connId ? discoveryByConn[opts.connId] : undefined;
    const models = state?.models ?? [];
    const modelExists = opts.model && models.some((m) => m.id === opts.model);
    const selectValue =
      !opts.connId && opts.allowNone
        ? ''
        : opts.model === '__custom__' || (opts.model && !state?.loading && !modelExists)
          ? '__custom__'
          : opts.model || (models[0]?.id ?? '__custom__');

    return (
      <div className="space-y-3 rounded-lg border border-[#1E2E52] bg-[#060B18]/75 p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-white">{opts.label}</p>
          {opts.connId && (
            <button
              type="button"
              disabled={state?.loading}
              onClick={() => loadModels(opts.connId, true)}
              className="inline-flex items-center gap-1 text-[11px] text-[#4C94FF] hover:text-white disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${state?.loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
        </div>

        <div>
          <label htmlFor={`${opts.idPrefix}-conn`} className="block text-[11px] text-slate-400 mb-1">
            Provider Connection
          </label>
          <select
            id={`${opts.idPrefix}-conn`}
            value={opts.connId}
            onChange={(e) => {
              const nextId = e.target.value;
              opts.onConnChange(nextId);
              if (!nextId) {
                opts.onModelChange('');
                opts.onCustomChange('');
              } else {
                const nextConn = connections.find((c) => c.id === nextId);
                const preferred = nextConn?.defaultModel?.trim() || '';
                const nextModels = discoveryByConn[nextId]?.models ?? [];
                const matchedPreferred = preferred && nextModels.find((m) => m.id === preferred);
                const nextChoice = matchedPreferred
                  ? matchedPreferred.id
                  : nextModels[0]?.id ?? preferred;
                opts.onModelChange(nextChoice);
                opts.onCustomChange(nextChoice);
              }
            }}
            className="w-full rounded-lg border border-[#24375A] bg-[#0A1224] px-3 py-2 text-sm text-white focus:border-[#2E7CF6] focus:outline-none"
          >
            {opts.allowNone && <option value="">None (stop on quota limit)</option>}
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {formatConnOptionLabel(c)}
              </option>
            ))}
          </select>
        </div>

        {opts.connId && (
          <div>
            <label htmlFor={`${opts.idPrefix}-model`} className="block text-[11px] text-slate-400 mb-1">
              Model
            </label>
            {state?.loading ? (
              <div className="rounded-lg border border-[#24375A] bg-[#0A1224] px-3 py-2 text-xs text-slate-400">
                Loading live models from provider API...
              </div>
            ) : (
              <select
                id={`${opts.idPrefix}-model`}
                value={selectValue}
                onChange={(e) => {
                  const val = e.target.value;
                  opts.onModelChange(val);
                  if (val === '__custom__' && opts.model && opts.model !== '__custom__') {
                    opts.onCustomChange(opts.model);
                  }
                }}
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
            {selectValue === '__custom__' && (
              <input
                type="text"
                value={opts.custom}
                onChange={(e) => opts.onCustomChange(e.target.value)}
                placeholder="Exact model ID (e.g., from provider docs)"
                className="mt-2 w-full rounded-lg border border-[#24375A] bg-[#0A1224] px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none"
              />
            )}
            {state?.error && (
              <p className="mt-1.5 text-[11px] text-amber-300">
                Discovery error: {state.error} You can enter a model ID manually.
              </p>
            )}
          </div>
        )}
      </div>
    );
  };

  const handleSave = async (resume: boolean) => {
    setError(null);
    const nextWhiteModel = resolveSelectedModel(whiteModel, whiteCustom);
    const nextBlackModel = resolveSelectedModel(blackModel, blackCustom);
    if (!whiteConnId || !nextWhiteModel || !blackConnId || !nextBlackModel) {
      setError('Both White and Black must have a valid connection and model.');
      return;
    }

    const nextWhiteFbModel = whiteFbConnId ? resolveSelectedModel(whiteFbModel, whiteFbCustom) : null;
    if (whiteFbConnId && !nextWhiteFbModel) {
      setError('Select or enter a fallback model for White, or set fallback to None.');
      return;
    }

    const nextBlackFbModel = blackFbConnId ? resolveSelectedModel(blackFbModel, blackFbCustom) : null;
    if (blackFbConnId && !nextBlackFbModel) {
      setError('Select or enter a fallback model for Black, or set fallback to None.');
      return;
    }

    setSaving(true);
    try {
      const res = await api.updateMatchPlayers(match.id, {
        whiteConnectionId: whiteConnId,
        whiteModel: nextWhiteModel,
        whiteFallbackConnectionId: whiteFbConnId || null,
        whiteFallbackModel: whiteFbConnId ? nextWhiteFbModel : null,
        blackConnectionId: blackConnId,
        blackModel: nextBlackModel,
        blackFallbackConnectionId: blackFbConnId || null,
        blackFallbackModel: blackFbConnId ? nextBlackFbModel : null,
        resume,
      });
      onUpdated(res.match);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch models.');
    } finally {
      setSaving(false);
    }
  };

  const erroredColor = match.errorMeta?.color;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="switch-model-title"
    >
      <div className="w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-xl border border-[#24375A] bg-[#0A1224] p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#1E2E52]">
          <div>
            <h2
              id="switch-model-title"
              className="font-display text-xl font-semibold text-white inline-flex items-center gap-2"
            >
              <ArrowRightLeft className="w-5 h-5 text-[#4C94FF]" />
              Switch Provider or Model
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Current board position (ply {match.moveCount}) and full move history are preserved.
              The match resumes from the last valid position.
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

        {loadingConns ? (
          <p className="py-8 text-center text-sm text-slate-400">Loading your provider connections...</p>
        ) : connections.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-300">
            No AI provider connections found. Add an API key in Providers first.
          </p>
        ) : (
          <>
            <div className="flex gap-2 border-b border-[#1E2E52]">
              {(['w', 'b'] as const).map((side) => {
                const isSelected = activeTab === side;
                const isErrored = erroredColor === side && match.status === 'error';
                return (
                  <button
                    key={side}
                    type="button"
                    onClick={() => setActiveTab(side)}
                    className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                      isSelected
                        ? 'border-[#2E7CF6] text-white'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {side === 'w' ? 'White Player' : 'Black Player'}
                    {isErrored && (
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-400" aria-label="Quota issue" />
                    )}
                  </button>
                );
              })}
            </div>

            {activeTab === 'w' ? (
              <div className="space-y-4">
                {renderModelSelect({
                  idPrefix: 'sw-white',
                  label: 'Active White Model',
                  connId: whiteConnId,
                  model: whiteModel,
                  custom: whiteCustom,
                  onConnChange: setWhiteConnId,
                  onModelChange: setWhiteModel,
                  onCustomChange: setWhiteCustom,
                })}
                {renderModelSelect({
                  idPrefix: 'sw-white-fb',
                  label: 'Automatic Fallback (Optional — triggers on 429 or quota exhaustion)',
                  connId: whiteFbConnId,
                  model: whiteFbModel,
                  custom: whiteFbCustom,
                  onConnChange: setWhiteFbConnId,
                  onModelChange: setWhiteFbModel,
                  onCustomChange: setWhiteFbCustom,
                  allowNone: true,
                })}
              </div>
            ) : (
              <div className="space-y-4">
                {renderModelSelect({
                  idPrefix: 'sw-black',
                  label: 'Active Black Model',
                  connId: blackConnId,
                  model: blackModel,
                  custom: blackCustom,
                  onConnChange: setBlackConnId,
                  onModelChange: setBlackModel,
                  onCustomChange: setBlackCustom,
                })}
                {renderModelSelect({
                  idPrefix: 'sw-black-fb',
                  label: 'Automatic Fallback (Optional — triggers on 429 or quota exhaustion)',
                  connId: blackFbConnId,
                  model: blackFbModel,
                  custom: blackFbCustom,
                  onConnChange: setBlackFbConnId,
                  onModelChange: setBlackFbModel,
                  onCustomChange: setBlackFbCustom,
                  allowNone: true,
                })}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/35 bg-red-950/35 px-3.5 py-2.5 text-xs text-red-200"
              >
                {error}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-[#1E2E52]">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="rounded-lg border border-[#2A3F66] px-4 py-2 text-sm font-medium text-slate-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSave(false)}
                className="rounded-lg border border-[#2E7CF6]/60 bg-[#0E1B36] px-4 py-2 text-sm font-medium text-[#7BB2FF] hover:text-white disabled:opacity-60 cursor-pointer"
              >
                Save Changes
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSave(true)}
                className="rounded-lg bg-[#2E7CF6] px-5 py-2 text-sm font-medium text-white hover:bg-[#4C94FF] disabled:opacity-60 cursor-pointer"
              >
                {saving ? 'Saving...' : 'Save & Resume'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
