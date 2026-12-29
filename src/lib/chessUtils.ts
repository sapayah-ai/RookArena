import {
  PROVIDER_CATALOG,
  type AIProvider,
  type MatchStatus,
  type ModelPricingTier,
} from '../../shared/types.ts';

export type PieceChar = 'P' | 'N' | 'B' | 'R' | 'Q' | 'K' | 'p' | 'n' | 'b' | 'r' | 'q' | 'k';

export interface ParsedBoard {
  grid: Array<Array<PieceChar | null>>; // [row 0 = rank 8][col 0 = file a]
  turn: 'w' | 'b';
  capturedByWhite: Array<'p' | 'n' | 'b' | 'r' | 'q'>;
  capturedByBlack: Array<'p' | 'n' | 'b' | 'r' | 'q'>;
  materialDiff: number; // positive => White leads, negative => Black leads
}

const PIECE_VALUES: Record<string, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

const START_COUNTS: Record<'p' | 'n' | 'b' | 'r' | 'q', number> = {
  p: 8,
  n: 2,
  b: 2,
  r: 2,
  q: 1,
};

export function parseFen(fen: string): ParsedBoard {
  const parts = (fen || '').split(' ');
  const placement = parts[0] || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
  const turn = parts[1] === 'b' ? 'b' : 'w';

  const ranks = placement.split('/');
  const grid: Array<Array<PieceChar | null>> = [];
  const whiteCounts: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };
  const blackCounts: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };

  for (let r = 0; r < 8; r++) {
    const rankStr = ranks[r] || '8';
    const row: Array<PieceChar | null> = [];
    for (const ch of rankStr) {
      const digit = Number(ch);
      if (Number.isInteger(digit) && digit >= 1 && digit <= 8) {
        for (let i = 0; i < digit; i++) row.push(null);
      } else {
        const piece = ch as PieceChar;
        row.push(piece);
        const lower = ch.toLowerCase();
        if (ch === ch.toUpperCase()) {
          whiteCounts[lower] = (whiteCounts[lower] || 0) + 1;
        } else {
          blackCounts[lower] = (blackCounts[lower] || 0) + 1;
        }
      }
    }
    while (row.length < 8) row.push(null);
    grid.push(row.slice(0, 8));
  }

  const order: Array<'q' | 'r' | 'b' | 'n' | 'p'> = ['q', 'r', 'b', 'n', 'p'];
  const capturedByWhite: Array<'p' | 'n' | 'b' | 'r' | 'q'> = [];
  const capturedByBlack: Array<'p' | 'n' | 'b' | 'r' | 'q'> = [];

  for (const p of order) {
    const missingBlack = Math.max(0, START_COUNTS[p] - (blackCounts[p] || 0));
    for (let i = 0; i < missingBlack; i++) capturedByWhite.push(p);
    const missingWhite = Math.max(0, START_COUNTS[p] - (whiteCounts[p] || 0));
    for (let i = 0; i < missingWhite; i++) capturedByBlack.push(p);
  }

  let whiteMaterial = 0;
  let blackMaterial = 0;
  for (const p of order) {
    whiteMaterial += (whiteCounts[p] || 0) * PIECE_VALUES[p];
    blackMaterial += (blackCounts[p] || 0) * PIECE_VALUES[p];
  }

  return {
    grid,
    turn,
    capturedByWhite,
    capturedByBlack,
    materialDiff: whiteMaterial - blackMaterial,
  };
}

export function findKingSquare(grid: Array<Array<PieceChar | null>>, color: 'w' | 'b'): string | null {
  const target: PieceChar = color === 'w' ? 'K' : 'k';
  const files = 'abcdefgh';
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (grid[r][c] === target) {
        return `${files[c]}${8 - r}`;
      }
    }
  }
  return null;
}

export function providerDisplayName(provider: AIProvider): string {
  return PROVIDER_CATALOG[provider]?.name ?? provider;
}

export function pricingTierLabel(tier: ModelPricingTier): string {
  switch (tier) {
    case 'free':
      return 'Free';
    case 'limited_free':
      return 'Limited Free Tier';
    case 'paid':
      return 'Paid';
    default:
      return 'Pricing unlisted';
  }
}

export function providerBillingBadge(
  billingClass: 'limited_free' | 'mixed' | 'paid',
): string {
  switch (billingClass) {
    case 'limited_free':
      return 'Limited free tier';
    case 'mixed':
      return 'Free & paid models';
    case 'paid':
      return 'Paid API';
  }
}

export function formatContextLength(tokens: number | null | undefined): string {
  if (!tokens || tokens <= 0) return '—';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M ctx`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k ctx`;
  return `${tokens} ctx`;
}

export function statusDisplayLabel(status: MatchStatus): string {
  switch (status) {
    case 'running':
      return 'Live';
    case 'waiting':
      return 'Ready';
    case 'paused':
      return 'Paused';
    case 'completed':
      return 'Completed';
    case 'aborted':
      return 'Ended';
    case 'error':
      return 'Needs Attention';
  }
}

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return '—';
  const diffSec = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function formatLatency(ms: number): string {
  if (!ms || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

// Gentle Web Audio API tactile sounds for moves, captures, checks, and game over
let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      audioCtx = new Ctx();
    }
  }
  return audioCtx;
}

export function playChessSound(kind: 'move' | 'capture' | 'check' | 'end'): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  const now = ctx.currentTime;

  const tone = (freq: number, endFreq: number, dur: number, gainPeak: number, delay = 0) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === 'capture' ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(freq, now + delay);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + delay + dur);
    gain.gain.setValueAtTime(0.001, now + delay);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + delay + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + delay);
    osc.stop(now + delay + dur + 0.02);
  };

  if (kind === 'move') {
    tone(290, 140, 0.08, 0.07);
  } else if (kind === 'capture') {
    tone(210, 85, 0.12, 0.11);
    tone(420, 180, 0.06, 0.05, 0.015);
  } else if (kind === 'check') {
    tone(520, 440, 0.11, 0.08);
    tone(660, 580, 0.12, 0.06, 0.09);
  } else {
    tone(392, 392, 0.18, 0.07, 0);
    tone(523.25, 523.25, 0.25, 0.07, 0.14);
  }
}
