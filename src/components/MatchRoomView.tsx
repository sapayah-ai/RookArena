import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Eye,
  Globe,
  Lock,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  INITIAL_FEN,
  type AIProvider,
  type MatchDTO,
  type MoveDTO,
  type ServerWsEvent,
  type ThinkingState,
} from '../../shared/types.ts';
import { api, getMatchWebSocketUrl } from '../lib/api.ts';
import {
  formatLatency,
  parseFen,
  playChessSound,
  providerDisplayName,
  statusDisplayLabel,
} from '../lib/chessUtils.ts';
import { ChessBoard } from './ChessBoard.tsx';
import { CapturedPieceIcon } from './ChessPieces.tsx';
import { SwitchModelModal } from './SwitchModelModal.tsx';

interface MatchRoomViewProps {
  matchId: string;
  onBack: () => void;
}

export function MatchRoomView({ matchId, onBack }: MatchRoomViewProps) {
  const [match, setMatch] = useState<MatchDTO | null>(null);
  const [moves, setMoves] = useState<MoveDTO[]>([]);
  const [thinking, setThinking] = useState<ThinkingState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  // Replay & display state
  const [viewPly, setViewPly] = useState<number>(0); // 0 = initial board, N = after moves[N-1]
  const [followLive, setFollowLive] = useState(true);
  const [autoReplay, setAutoReplay] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedFen, setCopiedFen] = useState(false);
  const [confirmAbort, setConfirmAbort] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busyControl, setBusyControl] = useState(false);
  const [switchModalSide, setSwitchModalSide] = useState<'w' | 'b' | null>(null);
  const [showSwitchModal, setShowSwitchModal] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<{
    color: 'w' | 'b';
    fromProvider: AIProvider;
    fromModel: string;
    toProvider: AIProvider;
    toModel: string;
    reason: string;
  } | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const followLiveRef = useRef(followLive);
  followLiveRef.current = followLive;
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const moveListEndRef = useRef<HTMLDivElement | null>(null);

  const mergeMoveIdempotent = useCallback((existing: MoveDTO[], incoming: MoveDTO): MoveDTO[] => {
    if (existing.some((m) => m.ply === incoming.ply)) {
      return existing;
    }
    return [...existing, incoming].sort((a, b) => a.ply - b.ply);
  }, []);

  // Initial fetch
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setMatch(null);
    setMoves([]);
    setThinking(null);
    setViewPly(0);
    setFollowLive(true);
    setAutoReplay(false);

    api
      .getMatch(matchId)
      .then((res) => {
        if (!active) return;
        setMatch(res.match);
        setMoves(res.moves);
        setThinking(res.thinking);
        setViewPly(res.moves.length);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load this match.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [matchId]);

  // WebSocket live connection with automatic reconnect & ping keepalive
  useEffect(() => {
    if (error) return;
    let closedByEffect = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (closedByEffect) return;
      try {
        socket = new WebSocket(getMatchWebSocketUrl(matchId));
      } catch {
        setWsConnected(false);
        return;
      }

      socket.onopen = () => {
        if (closedByEffect) return;
        attempt = 0;
        setWsConnected(true);
        pingTimer = window.setInterval(() => {
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25_000);
      };

      socket.onmessage = (ev) => {
        if (closedByEffect) return;
        try {
          const event = JSON.parse(String(ev.data)) as ServerWsEvent;
          if (event.type === 'match:state') {
            setMatch((prev) => ({
              ...event.match,
              isOwner: event.match.isOwner ?? prev?.isOwner ?? false,
            }));
            setMoves(event.moves);
            setThinking(event.thinking);
            if (followLiveRef.current) {
              setViewPly(event.moves.length);
            }
          } else if (event.type === 'match:move') {
            setMatch((prev) => ({
              ...event.match,
              isOwner: prev?.isOwner ?? event.match.isOwner,
            }));
            setMoves((prev) => mergeMoveIdempotent(prev, event.move));
            if (event.match.status === 'completed' || event.match.status === 'aborted') {
              setThinking(null);
            }
            if (followLiveRef.current) {
              setViewPly(event.move.ply);
            }
            if (soundEnabledRef.current) {
              if (event.move.san.includes('#')) {
                playChessSound('end');
              } else if (event.move.san.includes('+')) {
                playChessSound('check');
              } else if (event.move.san.includes('x')) {
                playChessSound('capture');
              } else {
                playChessSound('move');
              }
            }
          } else if (event.type === 'match:thinking') {
            setThinking(event.thinking);
          } else if (event.type === 'match:status') {
            setMatch((prev) => ({
              ...event.match,
              isOwner: prev?.isOwner ?? event.match.isOwner,
            }));
            if (event.match.status !== 'running') {
              setThinking(null);
            }
            if (event.match.status === 'completed' && soundEnabledRef.current) {
              playChessSound('end');
            }
          } else if (event.type === 'match:error') {
            setMatch((prev) => ({
              ...event.match,
              isOwner: prev?.isOwner ?? event.match.isOwner,
            }));
            setThinking(null);
          } else if (event.type === 'match:fallback') {
            setMatch((prev) => ({
              ...event.match,
              isOwner: prev?.isOwner ?? event.match.isOwner,
            }));
            setFallbackNotice({
              color: event.color,
              fromProvider: event.fromProvider,
              fromModel: event.fromModel,
              toProvider: event.toProvider,
              toModel: event.toModel,
              reason: event.reason,
            });
          } else if (event.type === 'match:spectators') {
            setMatch((prev) => (prev ? { ...prev, spectatorCount: event.count } : prev));
          }
        } catch {
          // Ignore malformed WS messages
        }
      };

      socket.onclose = () => {
        if (pingTimer) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        setWsConnected(false);
        if (!closedByEffect) {
          const delay = Math.min(8000, 1000 * Math.pow(1.5, attempt));
          attempt += 1;
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };

      socket.onerror = () => {
        setWsConnected(false);
      };
    };

    connect();

    return () => {
      closedByEffect = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      if (socket) {
        socket.close();
      }
    };
  }, [matchId, error, mergeMoveIdempotent]);

  // Auto-replay timer
  useEffect(() => {
    if (!autoReplay) return;
    if (viewPly >= moves.length) {
      setAutoReplay(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setViewPly((prev) => {
        const next = Math.min(moves.length, prev + 1);
        if (next >= moves.length) {
          setAutoReplay(false);
        }
        return next;
      });
    }, 900);
    return () => window.clearTimeout(timer);
  }, [autoReplay, viewPly, moves.length]);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setAutoReplay(false);
        setFollowLive(false);
        setViewPly((p) => Math.max(0, p - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setAutoReplay(false);
        setViewPly((p) => {
          const next = Math.min(moves.length, p + 1);
          if (next === moves.length) setFollowLive(true);
          return next;
        });
      } else if (e.key === 'Home') {
        e.preventDefault();
        setAutoReplay(false);
        setFollowLive(false);
        setViewPly(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setAutoReplay(false);
        setFollowLive(true);
        setViewPly(moves.length);
      } else if (e.key.toLowerCase() === 'f') {
        setFlipped((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [moves.length]);

  // Keep latest move visible in the scrollable move sheet when following live
  useEffect(() => {
    if (followLive && moveListEndRef.current) {
      moveListEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [moves.length, followLive]);

  // Live retry countdown timer when a rate-limit retryAt timestamp is active
  const retryAtIso = match?.errorMeta?.retryAt ?? null;
  useEffect(() => {
    if (!retryAtIso) return;
    const targetMs = Date.parse(retryAtIso);
    if (Number.isNaN(targetMs) || targetMs <= Date.now()) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNowTick(current);
      if (current >= targetMs) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAtIso]);

  const currentMove = viewPly > 0 ? moves[viewPly - 1] ?? null : null;
  const displayedFen = currentMove ? currentMove.fenAfter : INITIAL_FEN;
  const lastMoveHighlight = currentMove
    ? { from: currentMove.fromSq, to: currentMove.toSq }
    : null;
  const boardState = useMemo(() => {
    try {
      const c = new Chess(displayedFen);
      return {
        isCheck: c.inCheck(),
        isCheckmate: c.isCheckmate(),
        isStalemate: c.isStalemate(),
        isDraw: c.isDraw(),
      };
    } catch {
      return {
        isCheck: Boolean(currentMove && /[+#]/.test(currentMove.san)),
        isCheckmate: Boolean(currentMove && /#/.test(currentMove.san)),
        isStalemate: false,
        isDraw: false,
      };
    }
  }, [displayedFen, currentMove]);
  const isCheck = boardState.isCheck;
  const boardInfo = useMemo(() => parseFen(displayedFen), [displayedFen]);

  // Group moves into full move rows: [1, whiteMove, blackMove]
  const moveRows = useMemo(() => {
    const grouped: Array<{ num: number; white?: MoveDTO; black?: MoveDTO }> = [];
    for (let i = 0; i < moves.length; i += 2) {
      grouped.push({
        num: Math.floor(i / 2) + 1,
        white: moves[i],
        black: moves[i + 1],
      });
    }
    return grouped;
  }, [moves]);

  const shareUrl = `${window.location.origin}/match/${matchId}`;

  const handleCopyShareUrl = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      setActionError(`Copy this URL manually: ${shareUrl}`);
    }
  };

  const handleCopyFen = async () => {
    try {
      await navigator.clipboard.writeText(displayedFen);
      setCopiedFen(true);
      setTimeout(() => setCopiedFen(false), 2000);
    } catch {
      setActionError('Unable to copy FEN to clipboard.');
    }
  };

  const handleDownloadPgn = () => {
    if (!match) return;
    const headers = [
      `[Event "RookArena AI Chess"]`,
      `[Site "${shareUrl}"]`,
      `[Date "${match.createdAt.slice(0, 10).replace(/-/g, '.')}"]`,
      `[White "${match.whiteModel} (${providerDisplayName(match.whiteProvider)})"]`,
      `[Black "${match.blackModel} (${providerDisplayName(match.blackProvider)})"]`,
      `[Result "${match.result ?? '*'}"]`,
    ].join('\n');
    const body = match.pgn || moves.map((m, i) => (i % 2 === 0 ? `${Math.floor(i / 2) + 1}. ${m.san}` : m.san)).join(' ');
    const pgnContent = `${headers}\n\n${body} ${match.result ?? '*'}\n`;
    const blob = new Blob([pgnContent], { type: 'application/x-chess-pgn' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rookarena-${match.id.slice(0, 8)}.pgn`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleOwnerAction = async (action: 'start' | 'pause' | 'abort' | 'visibility' | 'delete') => {
    if (!match) return;
    setBusyControl(true);
    setActionError(null);
    try {
      if (action === 'start') {
        const res = await api.startMatch(match.id);
        setMatch(res.match);
      } else if (action === 'pause') {
        const res = await api.pauseMatch(match.id);
        setMatch(res.match);
      } else if (action === 'abort') {
        const res = await api.abortMatch(match.id);
        setMatch(res.match);
        setConfirmAbort(false);
      } else if (action === 'visibility') {
        const res = await api.setMatchVisibility(match.id, !match.isPublic);
        setMatch(res.match);
      } else if (action === 'delete') {
        await api.deleteMatch(match.id);
        onBack();
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyControl(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="h-[520px] rounded-xl border border-[#1E2E52] bg-[#0A1224] animate-pulse" />
      </div>
    );
  }

  if (error || !match) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20 text-center space-y-4">
        <h1 className="font-display text-2xl font-semibold text-white">Match Unavailable</h1>
        <p className="text-sm text-slate-400">{error || 'This match could not be found.'}</p>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-lg bg-[#2E7CF6] px-4 py-2 text-sm font-medium text-white hover:bg-[#4C94FF] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Arena
        </button>
      </div>
    );
  }

  const whitePlayer = {
    side: 'White' as const,
    color: 'w' as const,
    model: match.whiteModel,
    provider: match.whiteProvider,
    label: match.whiteLabel,
    fallbackModel: match.whiteFallbackModel ?? null,
    fallbackProvider: match.whiteFallbackProvider ?? null,
    captured: boardInfo.capturedByWhite,
    advantage: boardInfo.materialDiff > 0 ? boardInfo.materialDiff : 0,
  };
  const blackPlayer = {
    side: 'Black' as const,
    color: 'b' as const,
    model: match.blackModel,
    provider: match.blackProvider,
    label: match.blackLabel,
    fallbackModel: match.blackFallbackModel ?? null,
    fallbackProvider: match.blackFallbackProvider ?? null,
    captured: boardInfo.capturedByBlack,
    advantage: boardInfo.materialDiff < 0 ? Math.abs(boardInfo.materialDiff) : 0,
  };

  const topPlayer = flipped ? whitePlayer : blackPlayer;
  const bottomPlayer = flipped ? blackPlayer : whitePlayer;

  const isInspectingEarlier = viewPly < moves.length;
  const isInterruptedRunner = match.status === 'running' && match.runnerActive === false;
  const canStartOrResume = ['waiting', 'paused', 'error'].includes(match.status) || isInterruptedRunner;
  const canPause = match.status === 'running' && !isInterruptedRunner;
  const canAbort = ['waiting', 'running', 'paused', 'error'].includes(match.status);

  const renderPlayerBar = (p: typeof topPlayer) => {
    const isThinkingHere = thinking?.color === p.color;
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-[#1E2E52] bg-[#0A1224] px-3.5 py-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <span
            aria-hidden="true"
            className={`h-3.5 w-3.5 rounded-sm shrink-0 border ${
              p.color === 'w'
                ? 'bg-[#F3F6FB] border-slate-500'
                : 'bg-[#0B1325] border-[#8FA6C4]'
            }`}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-display text-sm font-semibold text-white truncate">
                {p.model}
              </span>
              <span className="text-xs text-slate-400 shrink-0 hidden sm:inline">
                {providerDisplayName(p.provider)}
              </span>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5 min-h-[16px]">
              {p.captured.map((pieceType, idx) => (
                <CapturedPieceIcon
                  key={`${pieceType}-${idx}`}
                  type={pieceType}
                  capturedColor={p.color === 'w' ? 'b' : 'w'}
                />
              ))}
              {p.advantage > 0 && (
                <span className="ml-1 font-mono text-[11px] font-medium text-slate-300 tabular-nums">
                  +{p.advantage}
                </span>
              )}
              {p.fallbackModel && (
                <span
                  className="text-[10px] text-slate-500 truncate ml-1"
                  title={`Automatic quota fallback: ${p.fallbackModel}${p.fallbackProvider ? ` (${providerDisplayName(p.fallbackProvider)})` : ''}`}
                >
                  {p.captured.length > 0 || p.advantage > 0 ? '· ' : ''}Fallback: {p.fallbackModel}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="text-right shrink-0">
          {isThinkingHere ? (
            <span className="text-xs font-medium text-[#4C94FF]">
              Thinking{thinking.attempt > 1 ? ` (retry ${thinking.attempt}/3)` : '...'}
            </span>
          ) : (
            <span className="text-xs text-slate-500">{p.side}</span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 space-y-6 pb-16">
      {/* Top Match Header Bar */}
      <div className="flex flex-col gap-4 border-b border-[#1E2E52] pb-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {match.isOwner ? 'Back to Dashboard' : 'Back to Arena'}
          </button>

          <h1 className="font-display text-2xl font-semibold text-white truncate sm:text-3xl">
            {match.title}
          </h1>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400">
            <span
              className={
                match.status === 'running'
                  ? 'text-[#4C94FF] font-medium'
                  : match.status === 'completed'
                    ? 'text-emerald-400 font-medium'
                    : match.status === 'error'
                      ? 'text-red-400 font-medium'
                      : 'text-slate-300'
              }
            >
              {statusDisplayLabel(match.status)}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className="inline-flex items-center gap-1">
              {match.isPublic ? (
                <>
                  <Globe className="w-3.5 h-3.5 text-slate-400" />
                  Public
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5 text-slate-400" />
                  Private
                </>
              )}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
              <Eye className="w-3.5 h-3.5 text-slate-400" />
              {match.spectatorCount ?? 1}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className="inline-flex items-center gap-1">
              {wsConnected ? (
                <>
                  <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                  Stream connected
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5 text-amber-400" />
                  Reconnecting
                </>
              )}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>Host: {match.ownerName}</span>
            {!match.isOwner && (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>Read-only view</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopyShareUrl}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A3F66] bg-[#0A1224] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-[#4C94FF] hover:text-white cursor-pointer whitespace-nowrap"
          >
            {copiedUrl ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                Link Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy Share URL
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadPgn}
            disabled={moves.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A3F66] bg-[#0A1224] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-[#4C94FF] hover:text-white disabled:opacity-40 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            PGN
          </button>

          {match.isOwner && canPause && (
            <button
              type="button"
              disabled={busyControl}
              onClick={() => handleOwnerAction('pause')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2E7CF6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#4C94FF] cursor-pointer whitespace-nowrap"
            >
              <Pause className="w-3.5 h-3.5" />
              Pause
            </button>
          )}

          {match.isOwner && canStartOrResume && (
            <button
              type="button"
              disabled={busyControl}
              onClick={() => handleOwnerAction('start')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2E7CF6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#4C94FF] cursor-pointer whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              {match.status === 'waiting' ? 'Start Match' : 'Resume Match'}
            </button>
          )}
        </div>
      </div>

      {/* Server Restart Recovery Notice */}
      {isInterruptedRunner && match.isOwner && (
        <div
          role="status"
          className="rounded-xl border border-amber-500/40 bg-amber-950/25 px-4 py-3 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-3"
        >
          <span>
            This match was paused because the server restarted. All {moves.length} move
            {moves.length === 1 ? '' : 's'} are safely stored in Cloud Firestore — click{' '}
            <strong>Resume Match</strong> to continue from the exact position.
          </span>
          <button
            type="button"
            disabled={busyControl}
            onClick={() => handleOwnerAction('start')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2E7CF6] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#4C94FF] cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            Resume Match
          </button>
        </div>
      )}

      {/* Match Result / Error Banners */}
      {match.result && match.resultReason && (
        <div className="rounded-xl border border-[#2E7CF6]/40 bg-[#0E1B36] px-4 py-3 text-sm text-white flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong className="font-mono mr-2">{match.result}</strong>
            {match.resultReason}
          </span>
          <button
            type="button"
            onClick={() => {
              setFollowLive(false);
              setViewPly(0);
              setAutoReplay(true);
            }}
            className="text-xs font-medium text-[#4C94FF] hover:text-white cursor-pointer"
          >
            Replay from Start
          </button>
        </div>
      )}

      {fallbackNotice && (
        <div className="rounded-xl border border-[#2E7CF6]/45 bg-[#0E1B36] px-4 py-3 text-xs text-slate-200 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <ArrowRightLeft className="w-4 h-4 text-[#4C94FF] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-medium text-white">
                {fallbackNotice.color === 'w' ? 'White' : 'Black'} switched automatically to{' '}
                <span className="font-mono">{fallbackNotice.toModel}</span> ({providerDisplayName(fallbackNotice.toProvider)})
              </p>
              <p className="text-slate-400">
                Replaced <span className="font-mono">{fallbackNotice.fromModel}</span> ({providerDisplayName(fallbackNotice.fromProvider)}) · {fallbackNotice.reason}. Board position preserved.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Dismiss fallback notice"
            onClick={() => setFallbackNotice(null)}
            className="text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {(match.errorMeta || match.errorMessage) && (() => {
        const meta = match.errorMeta;
        const isQuotaOrLimit =
          meta?.kind === 'quota_exhausted' || meta?.kind === 'rate_limit';
        const retryTargetMs = meta?.retryAt ? Date.parse(meta.retryAt) : NaN;
        const remainingSec =
          !Number.isNaN(retryTargetMs) && retryTargetMs > nowTick
            ? Math.ceil((retryTargetMs - nowTick) / 1000)
            : 0;
        const formattedCountdown = (() => {
          if (remainingSec <= 0) return null;
          if (remainingSec < 60) return `${remainingSec}s`;
          const mins = Math.floor(remainingSec / 60);
          const secs = remainingSec % 60;
          if (mins < 60) return `${mins}m ${secs}s`;
          const hrs = Math.floor(mins / 60);
          return `${hrs}h ${mins % 60}m`;
        })();
        const retryLocalTime =
          !Number.isNaN(retryTargetMs)
            ? new Date(retryTargetMs).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              })
            : null;
        const borderClass = isQuotaOrLimit
          ? 'border-amber-500/45 bg-amber-950/30 text-amber-50'
          : 'border-red-500/40 bg-red-950/35 text-red-100';

        return (
          <div role="alert" className={`rounded-xl border px-4 py-3.5 ${borderClass}`}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle
                  className={`w-4 h-4 shrink-0 mt-0.5 ${isQuotaOrLimit ? 'text-amber-400' : 'text-red-400'}`}
                />
                <div className="space-y-1.5 min-w-0">
                  <p className="text-sm font-semibold text-white">
                    {isQuotaOrLimit
                      ? meta?.isDailyQuota
                        ? 'Daily Quota Exhausted'
                        : 'Rate Limit Reached (HTTP 429)'
                      : 'Match Paused on Provider Error'}
                  </p>
                  {meta ? (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300">
                      <span>{meta.color === 'w' ? 'White' : 'Black'}</span>
                      <span aria-hidden="true" className="text-slate-500">·</span>
                      <span>{providerDisplayName(meta.provider)}</span>
                      <span aria-hidden="true" className="text-slate-500">·</span>
                      <span className="font-mono text-white">{meta.model}</span>
                      {meta.quotaLimit && (
                        <>
                          <span aria-hidden="true" className="text-slate-500">·</span>
                          <span>{meta.quotaLimit}</span>
                        </>
                      )}
                    </div>
                  ) : null}
                  {match.errorMessage && (
                    <p className="text-xs leading-relaxed text-slate-200/90 break-words">
                      {match.errorMessage}
                    </p>
                  )}
                  {meta?.retryAt && (
                    <p className="inline-flex items-center gap-1.5 text-xs font-mono tabular-nums text-amber-200">
                      <Clock className="w-3.5 h-3.5" />
                      {remainingSec > 0
                        ? `Retry available in ${formattedCountdown} (${retryLocalTime})`
                        : `Retry window reached (${retryLocalTime})`}
                    </p>
                  )}
                  {meta?.fallbackAttempted && meta.fallbackModel && (
                    <p className="text-[11px] text-slate-300">
                      Automatic fallback <span className="font-mono">{meta.fallbackModel}</span> was also tried and stopped without altering the board.
                    </p>
                  )}
                </div>
              </div>

              {match.isOwner && !['completed', 'aborted'].includes(match.status) && (
                <button
                  type="button"
                  onClick={() => {
                    setSwitchModalSide(meta?.color ?? match.turn);
                    setShowSwitchModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2E7CF6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#4C94FF] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  Switch Model
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {actionError && (
        <div role="alert" className="rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-100">
          {actionError}
        </div>
      )}

      {/* Main Arena Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        {/* Chessboard Column */}
        <div className="lg:col-span-7 xl:col-span-7 space-y-3 mx-auto w-full max-w-[640px]">
          {renderPlayerBar(topPlayer)}

          <ChessBoard
            fen={displayedFen}
            lastMove={lastMoveHighlight}
            flipped={flipped}
            isCheck={isCheck}
          />

          {renderPlayerBar(bottomPlayer)}

          {/* Replay & Board Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1E2E52] bg-[#0A1224] px-3 py-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Go to starting position"
                disabled={viewPly === 0}
                onClick={() => {
                  setAutoReplay(false);
                  setFollowLive(false);
                  setViewPly(0);
                }}
                className="rounded-md p-2 text-slate-300 hover:bg-[#13203C] hover:text-white disabled:opacity-35 cursor-pointer"
              >
                <SkipBack className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label="Previous move"
                disabled={viewPly === 0}
                onClick={() => {
                  setAutoReplay(false);
                  setFollowLive(false);
                  setViewPly((p) => Math.max(0, p - 1));
                }}
                className="rounded-md p-2 text-slate-300 hover:bg-[#13203C] hover:text-white disabled:opacity-35 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label={autoReplay ? 'Pause replay' : 'Auto-play replay'}
                disabled={moves.length === 0}
                onClick={() => {
                  if (!autoReplay && viewPly >= moves.length) {
                    setFollowLive(false);
                    setViewPly(0);
                    setAutoReplay(true);
                  } else {
                    setFollowLive(false);
                    setAutoReplay((prev) => !prev);
                  }
                }}
                className="rounded-md p-2 text-slate-200 hover:bg-[#13203C] hover:text-white disabled:opacity-35 cursor-pointer"
              >
                {autoReplay ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>
              <button
                type="button"
                aria-label="Next move"
                disabled={viewPly >= moves.length}
                onClick={() => {
                  setAutoReplay(false);
                  setViewPly((p) => {
                    const next = Math.min(moves.length, p + 1);
                    if (next === moves.length) setFollowLive(true);
                    return next;
                  });
                }}
                className="rounded-md p-2 text-slate-300 hover:bg-[#13203C] hover:text-white disabled:opacity-35 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label="Jump to latest move"
                disabled={viewPly >= moves.length}
                onClick={() => {
                  setAutoReplay(false);
                  setFollowLive(true);
                  setViewPly(moves.length);
                }}
                className="rounded-md p-2 text-slate-300 hover:bg-[#13203C] hover:text-white disabled:opacity-35 cursor-pointer"
              >
                <SkipForward className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              {isInspectingEarlier && match.status === 'running' && (
                <button
                  type="button"
                  onClick={() => {
                    setAutoReplay(false);
                    setFollowLive(true);
                    setViewPly(moves.length);
                  }}
                  className="rounded-md bg-[#2E7CF6]/20 border border-[#2E7CF6]/50 px-2.5 py-1 text-xs font-medium text-[#4C94FF] hover:bg-[#2E7CF6] hover:text-white cursor-pointer"
                >
                  Jump to Live
                </button>
              )}

              {boardState.isCheckmate ? (
                <span className="text-xs font-medium text-red-400 px-1">Checkmate</span>
              ) : boardState.isStalemate ? (
                <span className="text-xs font-medium text-amber-300 px-1">Stalemate</span>
              ) : boardState.isCheck ? (
                <span className="text-xs font-medium text-amber-300 px-1">In check</span>
              ) : null}

              <span className="text-xs font-mono tabular-nums text-slate-400 px-1">
                {viewPly}/{moves.length}
              </span>

              <button
                type="button"
                aria-label="Flip board"
                onClick={() => setFlipped((prev) => !prev)}
                className="rounded-md p-2 text-slate-300 hover:bg-[#13203C] hover:text-white cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <button
                type="button"
                aria-label={soundEnabled ? 'Mute sounds' : 'Unmute sounds'}
                onClick={() => setSoundEnabled((prev) => !prev)}
                className="rounded-md p-2 text-slate-300 hover:bg-[#13203C] hover:text-white cursor-pointer"
              >
                {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>

        {/* Right Side Panel: Move Sheet, Rationale, Controls & FEN */}
        <div className="lg:col-span-5 xl:col-span-5 space-y-4">
          {/* Move History */}
          <div className="rounded-xl border border-[#1E2E52] bg-[#0A1224] flex flex-col max-h-[380px]">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#1E2E52]">
              <h2 className="font-display text-sm font-semibold text-white">Move List</h2>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                Limit {match.maxPlies} plies
              </span>
            </div>

            <div className="overflow-y-auto p-2 flex-1">
              {moveRows.length === 0 ? (
                <div className="py-12 px-4 text-center text-xs text-slate-400">
                  {match.status === 'running'
                    ? 'Waiting for White to play the opening move...'
                    : 'No moves have been played yet.'}
                </div>
              ) : (
                <div className="space-y-0.5 font-mono text-xs tabular-nums">
                  {moveRows.map((row) => (
                    <div
                      key={row.num}
                      className="grid grid-cols-[2.25rem_1fr_1fr] items-center gap-1 rounded px-1.5 py-0.5"
                    >
                      <span className="text-slate-500">{row.num}.</span>
                      {row.white ? (
                        <button
                          type="button"
                          onClick={() => {
                            setAutoReplay(false);
                            setFollowLive(row.white!.ply === moves.length);
                            setViewPly(row.white!.ply);
                          }}
                          className={`rounded px-2 py-1 text-left cursor-pointer transition-colors ${
                            viewPly === row.white.ply
                              ? 'bg-[#2E7CF6] text-white font-semibold'
                              : 'text-slate-200 hover:bg-[#13203C]'
                          }`}
                        >
                          {row.white.san}
                        </button>
                      ) : (
                        <span />
                      )}
                      {row.black ? (
                        <button
                          type="button"
                          onClick={() => {
                            setAutoReplay(false);
                            setFollowLive(row.black!.ply === moves.length);
                            setViewPly(row.black!.ply);
                          }}
                          className={`rounded px-2 py-1 text-left cursor-pointer transition-colors ${
                            viewPly === row.black.ply
                              ? 'bg-[#2E7CF6] text-white font-semibold'
                              : 'text-slate-200 hover:bg-[#13203C]'
                          }`}
                        >
                          {row.black.san}
                        </button>
                      ) : (
                        <span />
                      )}
                    </div>
                  ))}
                  <div ref={moveListEndRef} />
                </div>
              )}
            </div>
          </div>

          {/* Selected Move Rationale */}
          <div className="rounded-xl border border-[#1E2E52] bg-[#0A1224] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold text-white">
                {currentMove ? `Move ${Math.ceil(currentMove.ply / 2)}: ${currentMove.san}` : 'Starting Position'}
              </h2>
              {currentMove && (
                <span className="text-[11px] font-mono tabular-nums text-slate-400">
                  {formatLatency(currentMove.latencyMs)}
                  {currentMove.attempts > 1 ? ` · ${currentMove.attempts} tries` : ''}
                </span>
              )}
            </div>

            {currentMove ? (
              <>
                <p className="text-xs text-slate-400">
                  {currentMove.color === 'w' ? 'White' : 'Black'} · {currentMove.model} ({providerDisplayName(currentMove.provider)})
                </p>
                <p className="text-sm leading-relaxed text-slate-200">
                  {currentMove.rationale || 'No rationale provided by the model for this move.'}
                </p>
              </>
            ) : (
              <p className="text-xs leading-relaxed text-slate-400">
                Select any move in the list or use the arrow keys to inspect the board position and
                the AI model&apos;s reasoning.
              </p>
            )}
          </div>

          {/* FEN Copy */}
          <div className="rounded-xl border border-[#1E2E52] bg-[#0A1224] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-300">Current FEN</span>
              <button
                type="button"
                onClick={handleCopyFen}
                className="inline-flex items-center gap-1 text-xs text-[#4C94FF] hover:text-white cursor-pointer"
              >
                {copiedFen ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedFen ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="font-mono text-[11px] text-slate-400 break-all leading-relaxed">
              {displayedFen}
            </p>
          </div>

          {/* Owner Controls */}
          {match.isOwner && (
            <div className="rounded-xl border border-[#1E2E52] bg-[#0A1224] p-4 space-y-3">
              <h2 className="font-display text-sm font-semibold text-white">Host Controls</h2>
              <div className="flex flex-wrap items-center gap-2">
                {!['completed', 'aborted'].includes(match.status) && (
                  <button
                    type="button"
                    disabled={busyControl}
                    onClick={() => {
                      setSwitchModalSide(match.errorMeta?.color ?? match.turn);
                      setShowSwitchModal(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A3F66] bg-[#060B18] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-[#4C94FF] cursor-pointer"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                    Switch Model
                  </button>
                )}

                <button
                  type="button"
                  disabled={busyControl}
                  onClick={() => handleOwnerAction('visibility')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A3F66] bg-[#060B18] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-[#4C94FF] cursor-pointer"
                >
                  {match.isPublic ? <Lock className="w-3.5 h-3.5" /> : <Globe className="w-3.5 h-3.5" />}
                  {match.isPublic ? 'Make Private' : 'Make Public'}
                </button>

                {canAbort &&
                  (confirmAbort ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyControl}
                        onClick={() => handleOwnerAction('abort')}
                        className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-500 cursor-pointer"
                      >
                        Confirm End
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAbort(false)}
                        className="px-2 py-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmAbort(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A3F66] bg-[#060B18] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-500/60 hover:text-amber-200 cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5" />
                      End Match
                    </button>
                  ))}

                {confirmDelete ? (
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busyControl}
                      onClick={() => handleOwnerAction('delete')}
                      className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 cursor-pointer"
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="px-2 py-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#2A3F66] bg-[#060B18] px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-red-500/60 hover:text-red-300 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {showSwitchModal && match.isOwner && (
        <SwitchModelModal
          match={match}
          initialSide={switchModalSide ?? undefined}
          onClose={() => setShowSwitchModal(false)}
          onUpdated={(updatedMatch) => {
            setMatch(updatedMatch);
            setFallbackNotice(null);
          }}
        />
      )}
    </div>
  );
}
