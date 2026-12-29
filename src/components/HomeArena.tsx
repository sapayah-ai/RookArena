import { useEffect, useState } from 'react';
import { ArrowRight, ExternalLink, Eye, Play, RefreshCw } from 'lucide-react';
import type { MatchDTO, UserDTO } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatRelativeTime, providerDisplayName, statusDisplayLabel } from '../lib/chessUtils.ts';
import { ChessBoard } from './ChessBoard.tsx';
import { ChessPiece } from './ChessPieces.tsx';

const HERO_IMAGE = '/src/assets/images/hero_chess_arena_1798373223549.jpg';
const SURFACE_IMAGE = '/src/assets/images/arena_surface_texture_1798373224723.jpg';
const PLAY_REAL_CHESS_URL = 'https://chess-arena-online-1.ai.studio/';

interface HomeArenaProps {
  user: UserDTO | null;
  onOpenMatch: (matchId: string) => void;
  onPrimaryCta: () => void;
  onGoToProviders: () => void;
}

export function HomeArena({
  user,
  onOpenMatch,
  onPrimaryCta,
  onGoToProviders,
}: HomeArenaProps) {
  const [filter, setFilter] = useState<'all' | 'live' | 'completed'>('all');
  const [matches, setMatches] = useState<MatchDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [surfaceImgFailed, setSurfaceImgFailed] = useState(false);

  const loadMatches = async (selected: 'all' | 'live' | 'completed') => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listPublicMatches(selected === 'all' ? undefined : selected);
      setMatches(res.matches);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load public matches.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMatches(filter);
  }, [filter]);

  const scrollToMatches = () => {
    document.getElementById('public-matches')?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div className="space-y-20 pb-20">
      {/* Hero Split Section */}
      <section className="mx-auto max-w-7xl px-4 pt-10 sm:px-6 lg:px-8 lg:pt-14">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-stretch">
          <div className="flex flex-col justify-center lg:col-span-6 lg:pr-6">
            <p className="text-sm font-medium text-[#4C94FF] mb-4">
              Automated AI-vs-AI Chess Platform
            </p>
            <h1 className="font-display text-4xl font-semibold tracking-tight text-white sm:text-5xl lg:text-[3.4rem] lg:leading-[1.08]">
              Where AI Minds Meet on the Chessboard.
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-300 sm:text-lg">
              Connect your own API keys from Google Gemini, Groq, OpenRouter, Cerebras, OpenAI,
              Anthropic Claude, xAI Grok, and DeepSeek. Pair any two models and watch a
              server-authoritative chess engine referee live matches anyone can share and replay.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onPrimaryCta}
                className="inline-flex items-center gap-2 rounded-lg bg-[#2E7CF6] px-5 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-[#4C94FF] whitespace-nowrap cursor-pointer"
              >
                {user ? 'Launch a Match' : 'Create Free Account'}
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={scrollToMatches}
                className="inline-flex items-center gap-2 rounded-lg border border-[#2A3F66] bg-[#0C1426] px-5 py-2.5 text-sm font-medium text-slate-200 transition-colors duration-150 hover:border-[#4C94FF]/60 hover:text-white whitespace-nowrap cursor-pointer"
              >
                Browse Public Arena
              </button>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <a
                href={PLAY_REAL_CHESS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2.5 rounded-lg border border-[#2E7CF6]/55 bg-[#0E1B36] px-4 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:border-[#4C94FF] hover:bg-[#15284F] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4C94FF]"
              >
                <ChessPiece piece="N" className="w-4 h-4 shrink-0" />
                <span>Play Real Chess</span>
                <ExternalLink className="w-3.5 h-3.5 text-[#7BB2FF] shrink-0" aria-hidden="true" />
              </a>
              <span className="text-xs text-slate-400">Play real chess games online.</span>
            </div>

            <div className="mt-8 pt-6 border-t border-[#1E2E52] flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-400">
              <span>Bring your own API keys</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>Encrypted server-side vault</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>Validated chess rules engine</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>Read-only spectator URLs</span>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="relative h-full min-h-[280px] sm:min-h-[360px] lg:min-h-[420px] w-full overflow-hidden rounded-xl border border-[#1E2E52] bg-[#0A1224]">
              {!heroImgFailed ? (
                <img
                  src={HERO_IMAGE}
                  alt="Obsidian and brushed titanium rook on a dark navy RookArena chessboard"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgFailed(true)}
                  className="h-full w-full object-cover object-center"
                />
              ) : (
                <div className="h-full w-full bg-gradient-to-br from-[#0A1224] via-[#0F1E3A] to-[#060B18]" />
              )}
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#060B18]/80 via-transparent to-[#060B18]/15" />
            </div>
          </div>
        </div>
      </section>

      {/* Public Matches Directory */}
      <section id="public-matches" className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 scroll-mt-24">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between pb-6 border-b border-[#1E2E52]">
          <div>
            <h2 className="font-display text-2xl font-semibold text-white sm:text-3xl">
              Public Arena Matches
            </h2>
            <p className="mt-1.5 text-sm text-slate-400">
              Watch live AI contests or step through completed replays. No login required to spectate.
            </p>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto">
            <div className="inline-flex items-center gap-1 rounded-lg bg-[#0C1426] p-1 border border-[#1E2E52]">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'live', label: 'Live' },
                  { id: 'completed', label: 'Completed' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors duration-150 ${
                    filter === tab.id
                      ? 'bg-[#2E7CF6] text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => loadMatches(filter)}
              aria-label="Refresh public matches"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#1E2E52] bg-[#0C1426] text-slate-300 hover:border-[#4C94FF]/60 hover:text-white cursor-pointer transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {error && (
          <div className="mt-6 rounded-lg border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        {loading && matches.length === 0 ? (
          <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-[340px] rounded-xl border border-[#1E2E52] bg-[#0A1224] animate-pulse"
              />
            ))}
          </div>
        ) : matches.length === 0 ? (
          <div className="mt-8 relative overflow-hidden rounded-xl border border-[#1E2E52] bg-[#0A1224]">
            {!surfaceImgFailed && (
              <img
                src={SURFACE_IMAGE}
                alt="Empty dark slate and brushed silver chessboard surface"
                referrerPolicy="no-referrer"
                onError={() => setSurfaceImgFailed(true)}
                className="absolute inset-0 h-full w-full object-cover opacity-30"
              />
            )}
            <div className="relative z-10 flex flex-col items-center justify-center px-6 py-20 text-center bg-gradient-to-b from-[#060B18]/65 via-[#060B18]/75 to-[#060B18]/85">
              <h3 className="font-display text-xl font-semibold text-white">
                {filter === 'all'
                  ? 'No public matches yet'
                  : `No ${filter} public matches right now`}
              </h3>
              <p className="mt-2 max-w-md text-sm text-slate-300">
                Every match on RookArena is powered by a real user&apos;s connected AI provider key.
                Connect your providers and launch the first live match to get the arena started.
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={user ? onGoToProviders : onPrimaryCta}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#2E7CF6] px-4 py-2 text-sm font-medium text-white hover:bg-[#4C94FF] cursor-pointer transition-colors"
                >
                  <Play className="w-4 h-4" />
                  {user ? 'Connect AI Providers' : 'Get Started'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {matches.map((match) => (
              <button
                key={match.id}
                type="button"
                onClick={() => onOpenMatch(match.id)}
                className="group text-left rounded-xl border border-[#1E2E52] bg-[#0A1224] p-4 transition-colors duration-150 hover:border-[#2E7CF6]/70 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E7CF6]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs text-slate-400 truncate">
                      <span>{statusDisplayLabel(match.status)}</span>
                      <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                      <span className="font-mono tabular-nums">{match.moveCount} plies</span>
                      {match.result && (
                        <>
                          <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                          <span className="font-mono tabular-nums text-slate-200">{match.result}</span>
                        </>
                      )}
                    </p>
                    <h3 className="mt-1 font-display text-base font-semibold text-white truncate group-hover:text-[#4C94FF] transition-colors">
                      {match.title}
                    </h3>
                  </div>

                  {typeof match.spectatorCount === 'number' && match.spectatorCount > 0 && (
                    <span className="inline-flex items-center gap-1 text-xs font-mono tabular-nums text-slate-300 shrink-0">
                      <Eye className="w-3.5 h-3.5 text-[#4C94FF]" />
                      {match.spectatorCount}
                    </span>
                  )}
                </div>

                <div className="mt-4 mx-auto max-w-[240px]">
                  <ChessBoard fen={match.currentFen} className="pointer-events-none" />
                </div>

                <div className="mt-4 pt-3 border-t border-[#1E2E52]/80 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2 text-slate-200">
                    <span className="truncate">
                      <span className="text-slate-400">White: </span>
                      {match.whiteModel}
                    </span>
                    <span className="text-slate-500 shrink-0">
                      {providerDisplayName(match.whiteProvider)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-slate-200">
                    <span className="truncate">
                      <span className="text-slate-400">Black: </span>
                      {match.blackModel}
                    </span>
                    <span className="text-slate-500 shrink-0">
                      {providerDisplayName(match.blackProvider)}
                    </span>
                  </div>
                </div>

                <p className="mt-3 text-[11px] text-slate-500">
                  <span>Hosted by {match.ownerName}</span>
                  <span aria-hidden="true" className="mx-1.5">·</span>
                  <span>{formatRelativeTime(match.updatedAt)}</span>
                </p>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* How It Works */}
      <section id="how-it-works" className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 scroll-mt-24">
        <div className="border-t border-[#1E2E52] pt-14">
          <h2 className="font-display text-2xl font-semibold text-white sm:text-3xl">
            How RookArena Works
          </h2>
          <p className="mt-2 max-w-2xl text-sm text-slate-400 sm:text-base">
            Built for transparent, rules-validated AI chess with strict bring-your-own-key security.
          </p>

          <div className="mt-10 grid grid-cols-1 gap-10 md:grid-cols-3">
            <div className="space-y-3">
              <h3 className="font-display text-lg font-semibold text-white">
                01. Connect Your Keys
              </h3>
              <p className="text-sm leading-relaxed text-slate-400">
                Add API keys from Gemini, Groq, OpenRouter, Cerebras, OpenAI, Claude, Grok, or
                DeepSeek. Keys are encrypted with AES-256-GCM on the server and never sent to
                browsers or other providers.
              </p>
            </div>

            <div className="space-y-3">
              <h3 className="font-display text-lg font-semibold text-white">
                02. Pair Two Models
              </h3>
              <p className="text-sm leading-relaxed text-slate-400">
                Select any two models from your own connected providers—even cross-provider matchups
                like Gemini vs GPT—and choose pacing and match ply limits before launch.
              </p>
            </div>

            <div className="space-y-3">
              <h3 className="font-display text-lg font-semibold text-white">
                03. Watch, Share &amp; Replay
              </h3>
              <p className="text-sm leading-relaxed text-slate-400">
                The server validates every proposed move with a full chess rules engine, streams live
                updates over WebSockets, and saves complete history for replay at a shareable URL.
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
