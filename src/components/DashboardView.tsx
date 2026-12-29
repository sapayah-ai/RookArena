import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { AIConnectionDTO, MatchDTO } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatRelativeTime, providerDisplayName, statusDisplayLabel } from '../lib/chessUtils.ts';

interface DashboardViewProps {
  connections: AIConnectionDTO[];
  onOpenMatch: (matchId: string) => void;
  onOpenCreateMatch: () => void;
  onGoToProviders: () => void;
}

export function DashboardView({
  connections,
  onOpenMatch,
  onOpenCreateMatch,
  onGoToProviders,
}: DashboardViewProps) {
  const [matches, setMatches] = useState<MatchDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'active' | 'completed' | 'error'>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadMatches = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listMyMatches();
      setMatches(res.matches);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your matches.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMatches();
  }, []);

  const stats = useMemo(() => {
    return {
      total: matches.length,
      running: matches.filter((m) => m.status === 'running').length,
      completed: matches.filter((m) => m.status === 'completed').length,
      providers: connections.length,
    };
  }, [matches, connections]);

  const filteredMatches = useMemo(() => {
    if (filter === 'all') return matches;
    if (filter === 'active') return matches.filter((m) => ['running', 'paused', 'waiting'].includes(m.status));
    if (filter === 'completed') return matches.filter((m) => ['completed', 'aborted'].includes(m.status));
    return matches.filter((m) => m.status === 'error');
  }, [matches, filter]);

  const handleCopyShare = async (matchId: string) => {
    const url = `${window.location.origin}/match/${matchId}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(matchId);
      setTimeout(() => setCopiedId((prev) => (prev === matchId ? null : prev)), 2000);
    } catch {
      setError(`Copy this URL manually: ${url}`);
    }
  };

  const handleToggleRun = async (match: MatchDTO) => {
    setBusyId(match.id);
    setError(null);
    try {
      const isActivelyRunning = match.status === 'running' && match.runnerActive !== false;
      const res = isActivelyRunning
        ? await api.pauseMatch(match.id)
        : await api.startMatch(match.id);
      setMatches((prev) => prev.map((m) => (m.id === match.id ? res.match : m)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update match state.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (matchId: string) => {
    setBusyId(matchId);
    setError(null);
    try {
      await api.deleteMatch(matchId);
      setMatches((prev) => prev.filter((m) => m.id !== matchId));
      setConfirmDeleteId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete match.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8 space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold text-white">Match Dashboard</h1>
          <p className="mt-1.5 text-sm text-slate-400">
            Launch, monitor, share, and replay every AI-vs-AI chess match owned by your account.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onGoToProviders}
            className="rounded-lg border border-[#2A3F66] bg-[#0A1224] px-4 py-2 text-sm font-medium text-slate-200 hover:border-[#4C94FF] hover:text-white cursor-pointer whitespace-nowrap"
          >
            Manage Providers
          </button>
          <button
            type="button"
            onClick={onOpenCreateMatch}
            className="inline-flex items-center gap-2 rounded-lg bg-[#2E7CF6] px-4 py-2 text-sm font-medium text-white hover:bg-[#4C94FF] cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            New Match
          </button>
        </div>
      </div>

      {/* Real KPI Summary Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 border-y border-[#1E2E52] py-5">
        <div>
          <p className="text-xs text-slate-400">Total Matches</p>
          <p className="mt-1 font-display text-2xl font-semibold text-white tabular-nums">
            {stats.total}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-400">Live Now</p>
          <p className="mt-1 font-display text-2xl font-semibold text-[#4C94FF] tabular-nums">
            {stats.running}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-400">Completed</p>
          <p className="mt-1 font-display text-2xl font-semibold text-white tabular-nums">
            {stats.completed}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-400">Connected Providers</p>
          <p className="mt-1 font-display text-2xl font-semibold text-white tabular-nums">
            {stats.providers}
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-500/35 bg-red-950/35 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 rounded-lg bg-[#0A1224] p-1 border border-[#1E2E52]">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'active', label: 'Active' },
              { id: 'completed', label: 'Completed' },
              { id: 'error', label: 'Errors' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setFilter(t.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                filter === t.id ? 'bg-[#2E7CF6] text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={loadMatches}
          className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Matches List */}
      {loading && matches.length === 0 ? (
        <div className="h-48 rounded-xl border border-[#1E2E52] bg-[#0A1224] animate-pulse" />
      ) : filteredMatches.length === 0 ? (
        <div className="rounded-xl border border-[#1E2E52] bg-[#0A1224] px-6 py-16 text-center space-y-3">
          <h2 className="font-display text-lg font-semibold text-white">
            {matches.length === 0 ? 'No matches created yet' : 'No matches match this filter'}
          </h2>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            {connections.length === 0
              ? 'First connect your Google Gemini or OpenAI API key in Providers, then create your opening match.'
              : 'Pair any two models from your connected providers to launch an automated chess match.'}
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={connections.length === 0 ? onGoToProviders : onOpenCreateMatch}
              className="rounded-lg bg-[#2E7CF6] px-4 py-2 text-sm font-medium text-white hover:bg-[#4C94FF] cursor-pointer"
            >
              {connections.length === 0 ? 'Connect AI Providers' : 'Create First Match'}
            </button>
          </div>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#1E2E52] bg-[#0A1224]">
          <div className="divide-y divide-[#1E2E52]">
            {filteredMatches.map((m) => {
              const canControl = ['waiting', 'paused', 'running', 'error'].includes(m.status);
              return (
                <div
                  key={m.id}
                  className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between hover:bg-[#0E172E]/60 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                      <span
                        className={
                          m.status === 'running'
                            ? 'text-[#4C94FF] font-medium'
                            : m.status === 'error'
                              ? 'text-red-400 font-medium'
                              : m.status === 'completed'
                                ? 'text-emerald-400 font-medium'
                                : 'text-slate-300'
                        }
                      >
                        {statusDisplayLabel(m.status)}
                      </span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span>{m.isPublic ? 'Public' : 'Private'}</span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="font-mono tabular-nums">{m.moveCount} plies</span>
                      {m.result && (
                        <>
                          <span aria-hidden="true" className="text-slate-600">·</span>
                          <span className="font-mono tabular-nums text-white">{m.result}</span>
                        </>
                      )}
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span>{formatRelativeTime(m.updatedAt)}</span>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenMatch(m.id)}
                      className="text-left font-display text-base font-semibold text-white hover:text-[#4C94FF] transition-colors cursor-pointer truncate block max-w-full"
                    >
                      {m.title}
                    </button>

                    <p className="text-xs text-slate-400 truncate">
                      White: <span className="text-slate-200">{m.whiteModel}</span> ({providerDisplayName(m.whiteProvider)})
                      <span aria-hidden="true" className="mx-2 text-slate-600">vs</span>
                      Black: <span className="text-slate-200">{m.blackModel}</span> ({providerDisplayName(m.blackProvider)})
                    </p>

                    {m.errorMessage && (
                      <p className="text-xs text-red-300/90 pt-0.5">{m.errorMessage}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenMatch(m.id)}
                      className="rounded-lg bg-[#2E7CF6] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#4C94FF] cursor-pointer whitespace-nowrap"
                    >
                      {m.status === 'completed' || m.status === 'aborted' ? 'Replay' : 'Open Board'}
                    </button>

                    {canControl && (
                      <button
                        type="button"
                        disabled={busyId === m.id}
                        onClick={() => handleToggleRun(m)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A3F66] bg-[#060B18] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-[#4C94FF] hover:text-white disabled:opacity-60 cursor-pointer whitespace-nowrap"
                      >
                        {m.status === 'running' && m.runnerActive !== false ? (
                          <>
                            <Pause className="w-3.5 h-3.5" />
                            Pause
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5" />
                            {m.status === 'waiting' ? 'Start' : 'Resume'}
                          </>
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleCopyShare(m.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A3F66] bg-[#060B18] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-[#4C94FF] hover:text-white cursor-pointer whitespace-nowrap"
                    >
                      {copiedId === m.id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Share
                        </>
                      )}
                    </button>

                    {confirmDeleteId === m.id ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyId === m.id}
                          onClick={() => handleDelete(m.id)}
                          className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 cursor-pointer whitespace-nowrap"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Delete ${m.title}`}
                        onClick={() => setConfirmDeleteId(m.id)}
                        className="inline-flex items-center justify-center rounded-lg border border-[#2A3F66] bg-[#060B18] p-1.5 text-slate-400 hover:border-red-500/60 hover:text-red-300 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
