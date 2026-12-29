import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  AI_PROVIDERS,
  PROVIDER_CATALOG,
  type AIConnectionDTO,
  type AIProvider,
  type ModelDiscoveryResponseDTO,
  type ModelPricingTier,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import {
  formatContextLength,
  formatLatency,
  formatRelativeTime,
  pricingTierLabel,
  providerBillingBadge,
  providerDisplayName,
} from '../lib/chessUtils.ts';

interface ProvidersViewProps {
  onConnectionsChanged?: (connections: AIConnectionDTO[]) => void;
}

interface ModelListPanelProps {
  data?: ModelDiscoveryResponseDTO;
  isLoading: boolean;
  panelError?: string;
  modelSearch: string;
  onModelSearchChange: (val: string) => void;
  pricingFilter: 'all' | ModelPricingTier;
  onPricingFilterChange: (val: 'all' | ModelPricingTier) => void;
  onRefresh: () => void;
}

function ModelListPanel({
  data,
  isLoading,
  panelError,
  modelSearch,
  onModelSearchChange,
  pricingFilter,
  onPricingFilterChange,
  onRefresh,
}: ModelListPanelProps) {
  const filteredModels = useMemo(() => {
    if (!data) return [];
    const q = modelSearch.trim().toLowerCase();
    return data.models.filter((m) => {
      if (pricingFilter !== 'all' && m.pricingTier !== pricingFilter) return false;
      if (!q) return true;
      return m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q);
    });
  }, [data, modelSearch, pricingFilter]);

  const freeCount = data?.models.filter((m) => m.pricingTier === 'free').length ?? 0;
  const paidCount = data?.models.filter((m) => m.pricingTier === 'paid').length ?? 0;
  const unknownCount = data?.models.filter((m) => m.pricingTier === 'unknown').length ?? 0;

  return (
    <div className="pt-4 border-t border-[#1E2E52] space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="text-xs text-slate-400">
          {data ? (
            <span>
              <span className="font-mono text-slate-200">{data.models.length}</span> live models
              {freeCount > 0 && ` · ${freeCount} free`}
              {paidCount > 0 && ` · ${paidCount} paid`}
              {unknownCount > 0 && ` · ${unknownCount} pricing unlisted`}
              {data.cached ? ' · cached' : ''}
            </span>
          ) : (
            <span>Discovering live models from provider API...</span>
          )}
        </div>
        <button
          type="button"
          disabled={isLoading}
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 text-xs text-[#4C94FF] hover:text-white cursor-pointer disabled:opacity-60 self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh Models
        </button>
      </div>

      {data?.billingSummary && (
        <p className="text-xs text-slate-400 leading-relaxed">{data.billingSummary}</p>
      )}

      {panelError && (
        <div className="rounded-lg border border-red-500/35 bg-red-950/35 px-3 py-2 text-xs text-red-200">
          {panelError}
        </div>
      )}

      {data && (
        <>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" />
              <input
                type="text"
                value={modelSearch}
                onChange={(e) => onModelSearchChange(e.target.value)}
                placeholder="Filter models by name or ID..."
                className="w-full rounded-lg border border-[#24375A] bg-[#060B18] pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none"
              />
            </div>

            {(freeCount > 0 || paidCount > 0) && (
              <div className="inline-flex items-center gap-1 rounded-lg bg-[#060B18] p-1 border border-[#1E2E52] self-start">
                {(
                  [
                    { id: 'all', label: 'All' },
                    ...(freeCount > 0 ? [{ id: 'free', label: 'Free' }] : []),
                    ...(paidCount > 0 ? [{ id: 'paid', label: 'Paid' }] : []),
                    ...(unknownCount > 0 ? [{ id: 'unknown', label: 'Unlisted' }] : []),
                  ] as Array<{ id: 'all' | ModelPricingTier; label: string }>
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => onPricingFilterChange(f.id)}
                    className={`rounded px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-colors ${
                      pricingFilter === f.id
                        ? 'bg-[#2E7CF6] text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="max-h-72 overflow-y-auto rounded-lg border border-[#1E2E52] bg-[#060B18] divide-y divide-[#1E2E52]/70">
            {filteredModels.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-slate-400">
                No models match your search filter.
              </p>
            ) : (
              filteredModels.slice(0, 120).map((m) => (
                <div
                  key={m.id}
                  className="flex flex-col gap-1 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-slate-100 truncate">{m.name}</p>
                    <p className="font-mono text-[11px] text-slate-400 truncate">{m.id}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] shrink-0">
                    <span
                      className={
                        m.pricingTier === 'free'
                          ? 'text-emerald-400 font-medium'
                          : m.pricingTier === 'paid'
                            ? 'text-slate-300'
                            : 'text-slate-400'
                      }
                    >
                      {pricingTierLabel(m.pricingTier)}
                    </span>
                    {m.contextLength ? (
                      <>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span className="font-mono tabular-nums text-slate-400">
                          {formatContextLength(m.contextLength)}
                        </span>
                      </>
                    ) : null}
                    {m.pricingNote && (
                      <>
                        <span aria-hidden="true" className="text-slate-600 hidden md:inline">·</span>
                        <span className="text-slate-500 hidden md:inline">{m.pricingNote}</span>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
            {filteredModels.length > 120 && (
              <p className="px-3.5 py-2 text-center text-[11px] text-slate-500">
                Showing first 120 of {filteredModels.length} models. Refine search to narrow results.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function ProvidersView({ onConnectionsChanged }: ProvidersViewProps) {
  const [connections, setConnections] = useState<AIConnectionDTO[]>([]);
  const [encryptionConfigured, setEncryptionConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add form state
  const [provider, setProvider] = useState<AIProvider>('gemini');
  const [label, setLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [defaultModel, setDefaultModel] = useState('');
  const [saving, setSaving] = useState(false);

  // Per-row action states
  const [testingId, setTestingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editKey, setEditKey] = useState('');
  const [editBaseUrl, setEditBaseUrl] = useState('');
  const [editDefaultModel, setEditDefaultModel] = useState('');
  const [editClearKey, setEditClearKey] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  // Live model browser state keyed by connectionId or "public:openrouter"
  const [openModelsKey, setOpenModelsKey] = useState<string | null>(null);
  const [modelsByKey, setModelsByKey] = useState<Record<string, ModelDiscoveryResponseDTO>>({});
  const [modelsLoadingKey, setModelsLoadingKey] = useState<string | null>(null);
  const [modelsErrorByKey, setModelsErrorByKey] = useState<Record<string, string>>({});
  const [modelSearch, setModelSearch] = useState('');
  const [pricingFilter, setPricingFilter] = useState<'all' | ModelPricingTier>('all');

  const selectedMeta = PROVIDER_CATALOG[provider];
  const isCustomProvider = provider === 'custom';

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listConnections();
      setConnections(res.connections);
      setEncryptionConfigured(res.encryptionKeyConfigured);
      onConnectionsChanged?.(res.connections);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load connections.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const fetchModelsForConnection = async (connId: string, refresh = false) => {
    setModelsLoadingKey(connId);
    setModelsErrorByKey((prev) => {
      const next = { ...prev };
      delete next[connId];
      return next;
    });
    try {
      const res = await api.listConnectionModels(connId, refresh);
      setModelsByKey((prev) => ({ ...prev, [connId]: res }));
    } catch (err) {
      setModelsErrorByKey((prev) => ({
        ...prev,
        [connId]: err instanceof Error ? err.message : 'Could not load models.',
      }));
    } finally {
      setModelsLoadingKey(null);
    }
  };

  const fetchPublicModels = async (prov: AIProvider, refresh = false) => {
    const key = `public:${prov}`;
    setModelsLoadingKey(key);
    setModelsErrorByKey((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const res = await api.listPublicProviderModels(prov, refresh);
      setModelsByKey((prev) => ({ ...prev, [key]: res }));
    } catch (err) {
      setModelsErrorByKey((prev) => ({
        ...prev,
        [key]: err instanceof Error ? err.message : 'Could not load public model catalog.',
      }));
    } finally {
      setModelsLoadingKey(null);
    }
  };

  const toggleConnectionModels = (connId: string) => {
    if (openModelsKey === connId) {
      setOpenModelsKey(null);
      return;
    }
    setModelSearch('');
    setPricingFilter('all');
    setOpenModelsKey(connId);
    if (!modelsByKey[connId]) {
      fetchModelsForConnection(connId, false);
    }
  };

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.createConnection(
        provider === 'custom'
          ? {
              provider,
              label: label.trim(),
              baseUrl: baseUrl.trim(),
              defaultModel: defaultModel.trim() || null,
              apiKey: apiKey.trim() || undefined,
            }
          : {
              provider,
              label: label.trim(),
              apiKey: apiKey.trim(),
            },
      );
      const next = [res.connection, ...connections];
      setConnections(next);
      onConnectionsChanged?.(next);
      setLabel('');
      setApiKey('');
      setBaseUrl('');
      setDefaultModel('');
      setNotice(
        provider === 'custom'
          ? `Saved "${res.connection.label}". Click Test Connection to verify the endpoint and model.`
          : `Saved "${res.connection.label}". Click Test Connection to verify the key and load available models.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save connection.');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (conn: AIConnectionDTO) => {
    setTestingId(conn.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.testConnection(conn.id);
      const next = connections.map((c) => (c.id === conn.id ? res.connection : c));
      setConnections(next);
      onConnectionsChanged?.(next);
      if (res.ok) {
        setNotice(
          `${conn.label} verified (${res.modelTested ?? providerDisplayName(conn.provider)}, ${formatLatency(
            res.latencyMs ?? 0,
          )}).`,
        );
        // Refresh cached models after a passing test
        setModelsByKey((prev) => {
          const updated = { ...prev };
          delete updated[conn.id];
          return updated;
        });
      } else {
        setError(`${conn.label} test failed: ${res.error ?? 'Unknown error.'}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setTestingId(null);
    }
  };

  const handleUpdate = async (conn: AIConnectionDTO) => {
    setError(null);
    setNotice(null);
    try {
      const payload: {
        label?: string;
        apiKey?: string;
        clearApiKey?: boolean;
        baseUrl?: string | null;
        defaultModel?: string | null;
      } = {};
      if (editLabel.trim()) payload.label = editLabel.trim();
      if (editKey.trim()) {
        payload.apiKey = editKey.trim();
      } else if (conn.provider === 'custom' && editClearKey) {
        payload.clearApiKey = true;
      }
      if (conn.provider === 'custom') {
        payload.baseUrl = editBaseUrl.trim();
        payload.defaultModel = editDefaultModel.trim() || null;
      }
      const res = await api.updateConnection(conn.id, payload);
      const next = connections.map((c) => (c.id === conn.id ? res.connection : c));
      setConnections(next);
      onConnectionsChanged?.(next);
      setModelsByKey((prev) => {
        const updated = { ...prev };
        delete updated[conn.id];
        return updated;
      });
      setEditingId(null);
      setEditKey('');
      setEditBaseUrl('');
      setEditDefaultModel('');
      setEditClearKey(false);
      setNotice(`Updated "${res.connection.label}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update connection.');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      await api.deleteConnection(id);
      const next = connections.filter((c) => c.id !== id);
      setConnections(next);
      onConnectionsChanged?.(next);
      if (openModelsKey === id) setOpenModelsKey(null);
      setConfirmDeleteId(null);
      setNotice('Connection deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete connection.');
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8 space-y-8">
      <div>
        <h1 className="font-display text-3xl font-semibold text-white">AI Provider Connections</h1>
        <p className="mt-2 max-w-2xl text-sm text-slate-400">
          Connect your own API keys from 8 cloud providers or link a Custom Provider endpoint
          (such as Ollama on Google Kaggle, Google Colab, vLLM, or LM Studio) using an
          OpenAI-compatible API. Every connection&apos;s credentials stay isolated to its own endpoint.
        </p>
      </div>

      <div className="flex items-start gap-3 rounded-xl border border-[#1E2E52] bg-[#0A1224] px-4 py-3.5 text-sm text-slate-300">
        <ShieldCheck className="w-5 h-5 text-[#4C94FF] shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          Keys are encrypted with AES-256-GCM before storage and decrypted strictly on the server
          during your own matches or model discovery calls. Keys are never sent to browsers,
          spectators, other users, or different providers.
        </p>
      </div>

      {!encryptionConfigured && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/35 bg-amber-950/25 px-4 py-3.5 text-sm text-amber-100">
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <p className="font-medium">Server notice: ENCRYPTION_KEY is not set</p>
            <p className="mt-0.5 text-amber-200/90 text-xs leading-relaxed">
              The server is using a temporary in-memory key for this process. Set a strong random
              <span className="font-mono mx-1">ENCRYPTION_KEY</span> in Settings &rarr; Secrets or
              your Cloud Run environment so saved provider keys persist across restarts.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/35 bg-red-950/35 px-4 py-3 text-sm text-red-200"
        >
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/25 px-4 py-3 text-sm text-emerald-200">
          {notice}
        </div>
      )}

      {/* Add Connection Form */}
      <form
        onSubmit={handleAdd}
        className="rounded-xl border border-[#1E2E52] bg-[#0A1224] p-6 space-y-5"
      >
        <div className="flex flex-col gap-1">
          <h2 className="font-display text-lg font-semibold text-white">
            {isCustomProvider ? 'Add Custom Provider' : 'Add Provider Key'}
          </h2>
          <p className="text-xs text-slate-400">
            {isCustomProvider
              ? 'Connect any public OpenAI-compatible endpoint (/v1/chat/completions). You can add multiple Custom Providers with different Base URLs.'
              : 'Select a provider below, enter a label and your API key, then test to discover live models.'}
          </p>
        </div>

        {/* 9-Provider Selector Grid */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          {AI_PROVIDERS.map((id) => {
            const meta = PROVIDER_CATALOG[id];
            const active = provider === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setProvider(id)}
                className={`rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-[#2E7CF6] bg-[#132548] text-white'
                    : 'border-[#1E2E52] bg-[#060B18] text-slate-300 hover:border-[#355080] hover:text-white'
                }`}
              >
                <p className="text-sm font-medium leading-tight truncate">{meta.name}</p>
                <p
                  className={`mt-1 text-[11px] truncate ${
                    active ? 'text-[#89B9FF]' : 'text-slate-500'
                  }`}
                >
                  {id === 'custom'
                    ? 'OpenAI-compatible URL'
                    : providerBillingBadge(meta.providerBillingClass)}
                </p>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between text-xs text-slate-400 border-y border-[#1E2E52]/80 py-3">
          <span>
            {isCustomProvider
              ? 'API Compatibility: OpenAI-compatible API (/v1/chat/completions). Supports Ollama tunnels, vLLM, LM Studio, and compatible servers.'
              : selectedMeta.billingSummary}
          </span>
          <a
            href={selectedMeta.docsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[#4C94FF] hover:text-white whitespace-nowrap shrink-0"
          >
            {isCustomProvider ? 'OpenAI-compatible docs' : `Get ${selectedMeta.shortName} key`}
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>

        {isCustomProvider ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="conn-label" className="block text-xs font-medium text-slate-300 mb-1.5">
                Provider Name
              </label>
              <input
                id="conn-label"
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g., Gemma Kaggle or GPT-OSS Colab"
                className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none focus:ring-1 focus:ring-[#2E7CF6]"
              />
            </div>

            <div>
              <label htmlFor="conn-base-url" className="block text-xs font-medium text-slate-300 mb-1.5">
                API Base URL
              </label>
              <input
                id="conn-base-url"
                type="url"
                required
                maxLength={400}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://alamat-server-kaggle/v1"
                className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm font-mono text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none focus:ring-1 focus:ring-[#2E7CF6]"
              />
            </div>

            <div>
              <label htmlFor="conn-default-model" className="block text-xs font-medium text-slate-300 mb-1.5">
                Model Name
              </label>
              <input
                id="conn-default-model"
                type="text"
                maxLength={160}
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                placeholder="e.g., gemma2:9b or gpt-oss:20b"
                className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm font-mono text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none focus:ring-1 focus:ring-[#2E7CF6]"
              />
            </div>

            <div>
              <label htmlFor="conn-key" className="block text-xs font-medium text-slate-300 mb-1.5">
                API Key <span className="text-slate-500 font-normal">(Optional)</span>
              </label>
              <input
                id="conn-key"
                type="password"
                autoComplete="off"
                maxLength={300}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Leave blank if server needs no key"
                className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm font-mono text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none focus:ring-1 focus:ring-[#2E7CF6]"
              />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="conn-label" className="block text-xs font-medium text-slate-300 mb-1.5">
                Connection Label
              </label>
              <input
                id="conn-label"
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={`My ${selectedMeta.shortName} Key`}
                className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none focus:ring-1 focus:ring-[#2E7CF6]"
              />
            </div>

            <div>
              <label htmlFor="conn-key" className="block text-xs font-medium text-slate-300 mb-1.5">
                {selectedMeta.name} API Key
              </label>
              <input
                id="conn-key"
                type="password"
                required
                minLength={10}
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={`Paste key (${selectedMeta.keyPlaceholder})`}
                className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm font-mono text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none focus:ring-1 focus:ring-[#2E7CF6]"
              />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-3 text-xs text-slate-400">
            <span>
              {isCustomProvider
                ? 'Optional API keys are encrypted for your account only. Base URL is never shown to spectators.'
                : 'Stored encrypted for your account only.'}
            </span>
            {selectedMeta.supportsPublicDiscovery && (
              <button
                type="button"
                onClick={() => {
                  const k = `public:${provider}`;
                  if (openModelsKey === k) {
                    setOpenModelsKey(null);
                  } else {
                    setModelSearch('');
                    setPricingFilter('all');
                    setOpenModelsKey(k);
                    if (!modelsByKey[k]) fetchPublicModels(provider, false);
                  }
                }}
                className="text-[#4C94FF] hover:text-white cursor-pointer whitespace-nowrap"
              >
                {openModelsKey === `public:${provider}`
                  ? 'Hide public model list'
                  : 'Preview OpenRouter models'}
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-[#2E7CF6] px-4 py-2 text-sm font-medium text-white hover:bg-[#4C94FF] disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {saving ? 'Encrypting...' : 'Save Connection'}
          </button>
        </div>

        {openModelsKey === `public:${provider}` && (
          <ModelListPanel
            data={modelsByKey[`public:${provider}`]}
            isLoading={modelsLoadingKey === `public:${provider}`}
            panelError={modelsErrorByKey[`public:${provider}`]}
            modelSearch={modelSearch}
            onModelSearchChange={setModelSearch}
            pricingFilter={pricingFilter}
            onPricingFilterChange={setPricingFilter}
            onRefresh={() => fetchPublicModels(provider, true)}
          />
        )}
      </form>

      {/* Saved Connections */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-white">
            Saved Connections ({connections.length})
          </h2>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="h-28 rounded-xl border border-[#1E2E52] bg-[#0A1224] animate-pulse" />
        ) : connections.length === 0 ? (
          <div className="rounded-xl border border-[#1E2E52] bg-[#0A1224] px-6 py-12 text-center">
            <KeyRound className="w-7 h-7 text-slate-500 mx-auto" />
            <p className="mt-3 text-sm font-medium text-slate-200">No AI providers connected yet</p>
            <p className="mt-1 text-xs text-slate-400">
              Add an API key from any cloud provider or configure a Custom Provider URL above to launch matches.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#1E2E52] rounded-xl border border-[#1E2E52] bg-[#0A1224]">
            {connections.map((conn) => {
              const isEditing = editingId === conn.id;
              const isConfirmDelete = confirmDeleteId === conn.id;
              const isModelsOpen = openModelsKey === conn.id;
              return (
                <div key={conn.id} className="p-5 space-y-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h3 className="font-display text-base font-semibold text-white truncate">
                          {conn.label}
                        </h3>
                        <span className="text-xs text-slate-400">
                          {providerDisplayName(conn.provider)}
                        </span>
                        <span aria-hidden="true" className="text-slate-600">·</span>
                        <span className="text-xs font-mono text-slate-400">{conn.keyHint}</span>
                        {conn.provider === 'custom' && (
                          <>
                            <span aria-hidden="true" className="text-slate-600">·</span>
                            <span className="text-xs text-slate-400">OpenAI-compatible</span>
                          </>
                        )}
                      </div>

                      {conn.provider === 'custom' && (conn.baseUrl || conn.defaultModel) && (
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-400">
                          {conn.baseUrl && <span className="break-all">{conn.baseUrl}</span>}
                          {conn.baseUrl && conn.defaultModel && (
                            <span aria-hidden="true" className="text-slate-600">·</span>
                          )}
                          {conn.defaultModel && (
                            <span className="text-slate-200">model: {conn.defaultModel}</span>
                          )}
                        </div>
                      )}

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                        {conn.lastTestStatus === 'ok' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Verified
                          </span>
                        ) : conn.lastTestStatus === 'error' ? (
                          <span className="inline-flex items-center gap-1 text-red-400">
                            <XCircle className="w-3.5 h-3.5" />
                            Test failed
                          </span>
                        ) : (
                          <span className="text-slate-400">Not tested yet</span>
                        )}
                        {conn.lastTestedAt && (
                          <span className="text-slate-500">
                            Last checked {formatRelativeTime(conn.lastTestedAt)}
                          </span>
                        )}
                      </div>
                      {conn.lastTestError && (
                        <p className="mt-1.5 text-xs text-red-300/90 break-words">
                          {conn.lastTestError}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => toggleConnectionModels(conn.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A3F66] bg-[#060B18] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-[#4C94FF] hover:text-white cursor-pointer whitespace-nowrap"
                      >
                        <Layers className="w-3.5 h-3.5" />
                        {isModelsOpen ? 'Hide Models' : 'Browse Models'}
                      </button>

                      <button
                        type="button"
                        disabled={testingId === conn.id}
                        onClick={() => handleTest(conn)}
                        className="rounded-lg border border-[#2A3F66] bg-[#060B18] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-[#4C94FF] hover:text-white disabled:opacity-60 cursor-pointer whitespace-nowrap"
                      >
                        {testingId === conn.id ? 'Testing...' : 'Test Connection'}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (isEditing) {
                            setEditingId(null);
                            setEditKey('');
                            setEditBaseUrl('');
                            setEditDefaultModel('');
                            setEditClearKey(false);
                          } else {
                            setEditingId(conn.id);
                            setEditLabel(conn.label);
                            setEditKey('');
                            setEditBaseUrl(conn.baseUrl ?? '');
                            setEditDefaultModel(conn.defaultModel ?? '');
                            setEditClearKey(false);
                          }
                        }}
                        className="rounded-lg border border-[#2A3F66] bg-[#060B18] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-[#4C94FF] hover:text-white cursor-pointer whitespace-nowrap"
                      >
                        {isEditing ? 'Cancel' : 'Edit'}
                      </button>

                      {isConfirmDelete ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleDelete(conn.id)}
                            className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 cursor-pointer whitespace-nowrap"
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="text-xs text-slate-400 hover:text-white px-2 py-1.5 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          aria-label={`Delete ${conn.label}`}
                          onClick={() => setConfirmDeleteId(conn.id)}
                          className="inline-flex items-center justify-center rounded-lg border border-[#2A3F66] bg-[#060B18] p-1.5 text-slate-400 hover:border-red-500/60 hover:text-red-300 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditing && (
                    <div className="pt-3 border-t border-[#1E2E52] space-y-3">
                      <div className={`grid grid-cols-1 gap-3 ${conn.provider === 'custom' ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
                        <input
                          type="text"
                          value={editLabel}
                          onChange={(e) => setEditLabel(e.target.value)}
                          placeholder={conn.provider === 'custom' ? 'Provider Name' : 'Label'}
                          className="rounded-lg border border-[#24375A] bg-[#060B18] px-3 py-2 text-xs text-white focus:border-[#2E7CF6] focus:outline-none"
                        />
                        {conn.provider === 'custom' && (
                          <input
                            type="url"
                            value={editBaseUrl}
                            onChange={(e) => setEditBaseUrl(e.target.value)}
                            placeholder="https://alamat-server/v1"
                            className="rounded-lg border border-[#24375A] bg-[#060B18] px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none"
                          />
                        )}
                        {conn.provider === 'custom' && (
                          <input
                            type="text"
                            value={editDefaultModel}
                            onChange={(e) => setEditDefaultModel(e.target.value)}
                            placeholder="Model name (e.g., gemma2:9b)"
                            className="rounded-lg border border-[#24375A] bg-[#060B18] px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none"
                          />
                        )}
                        <input
                          type="password"
                          value={editKey}
                          disabled={conn.provider === 'custom' && editClearKey}
                          onChange={(e) => setEditKey(e.target.value)}
                          placeholder={
                            conn.provider === 'custom'
                              ? 'New API key (optional, blank keeps current)'
                              : 'New API key (leave blank to keep)'
                          }
                          className="rounded-lg border border-[#24375A] bg-[#060B18] px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none disabled:opacity-50"
                        />
                        {conn.provider !== 'custom' && (
                          <button
                            type="button"
                            onClick={() => handleUpdate(conn)}
                            className="rounded-lg bg-[#2E7CF6] px-3 py-2 text-xs font-medium text-white hover:bg-[#4C94FF] cursor-pointer"
                          >
                            Save Changes
                          </button>
                        )}
                      </div>
                      {conn.provider === 'custom' && (
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          {conn.hasApiKey ? (
                            <label className="inline-flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={editClearKey}
                                onChange={(e) => setEditClearKey(e.target.checked)}
                                className="h-3.5 w-3.5 accent-[#2E7CF6]"
                              />
                              Remove stored API key
                            </label>
                          ) : (
                            <span className="text-xs text-slate-500">No API key stored</span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleUpdate(conn)}
                            className="rounded-lg bg-[#2E7CF6] px-4 py-2 text-xs font-medium text-white hover:bg-[#4C94FF] cursor-pointer"
                          >
                            Save Changes
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {isModelsOpen && (
                    <ModelListPanel
                      data={modelsByKey[conn.id]}
                      isLoading={modelsLoadingKey === conn.id}
                      panelError={modelsErrorByKey[conn.id]}
                      modelSearch={modelSearch}
                      onModelSearchChange={setModelSearch}
                      pricingFilter={pricingFilter}
                      onPricingFilterChange={setPricingFilter}
                      onRefresh={() => fetchModelsForConnection(conn.id, true)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Collapsible Setup Guide */}
      <section className="rounded-xl border border-[#1E2E52] bg-[#0A1224]">
        <button
          type="button"
          onClick={() => setGuideOpen((prev) => !prev)}
          className="flex w-full items-center justify-between px-5 py-4 text-left cursor-pointer"
        >
          <span className="font-display text-sm font-semibold text-white">
            Provider Discovery &amp; Cloud Run Notes
          </span>
          {guideOpen ? (
            <ChevronUp className="w-4 h-4 text-slate-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400" />
          )}
        </button>
        {guideOpen && (
          <div className="border-t border-[#1E2E52] px-5 py-4 text-xs leading-relaxed text-slate-300 space-y-2.5">
            <p>
              <strong className="text-white">Live model discovery:</strong> Cloud providers query
              their official <span className="font-mono">/models</span> endpoint directly using only
              that provider&apos;s API key. OpenRouter also exposes exact per-model token pricing so
              free ($0) and paid models are labeled accurately.
            </p>
            <p>
              <strong className="text-white">Custom Provider (Ollama di Kaggle / Colab):</strong>{' '}
              Expose your Ollama server through a public HTTPS tunnel (such as Cloudflare Tunnel or
              ngrok), then enter its OpenAI-compatible Base URL ending in{' '}
              <span className="font-mono">/v1</span> (e.g.,{' '}
              <span className="font-mono">https://nama-tunnel.trycloudflare.com/v1</span>). Leave
              API Key blank if your server does not require authentication, and set Model Name to
              your loaded Ollama tag (for example <span className="font-mono">gemma2:9b</span> or{' '}
              <span className="font-mono">gpt-oss:20b</span>). You can add two separate Custom
              Providers with different URLs to pit two external models against each other.
            </p>
            <p>
              <strong className="text-white">Fast chess providers:</strong> Groq, Cerebras, Gemini
              Flash/Helium, OpenAI mini models, and OpenRouter fast endpoints typically return moves
              in under 1–2 seconds. Reasoning and self-hosted models are given extra timeout and
              token headroom so replies are not truncated.
            </p>
            <p>
              <strong className="text-white">Production environment variables:</strong> Set{' '}
              <span className="font-mono">ENCRYPTION_KEY</span> (32+ random characters) in Secrets or
              Cloud Run env vars so saved keys survive restarts and deployments. All user profiles,
              provider connections, matches, and moves are persisted in Cloud Firestore.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
