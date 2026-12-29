import { useMemo } from 'react';
import { findKingSquare, parseFen } from '../lib/chessUtils.ts';
import { ChessPiece } from './ChessPieces.tsx';

interface ChessBoardProps {
  fen: string;
  lastMove?: { from: string; to: string } | null;
  flipped?: boolean;
  isCheck?: boolean;
  className?: string;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

export function ChessBoard({
  fen,
  lastMove = null,
  flipped = false,
  isCheck = false,
  className = '',
}: ChessBoardProps) {
  const parsed = useMemo(() => parseFen(fen), [fen]);
  const checkSquare = useMemo(
    () => (isCheck ? findKingSquare(parsed.grid, parsed.turn) : null),
    [isCheck, parsed.grid, parsed.turn],
  );

  const ranks = flipped ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
  const files = flipped ? [...FILES].reverse() : FILES;

  return (
    <div
      className={`relative select-none rounded-lg overflow-hidden border border-[#2A3F66] bg-[#0B1325] ${className}`}
      role="grid"
      aria-label="Chessboard"
    >
      <div className="grid grid-cols-8 aspect-square w-full">
        {ranks.map((rank, rIdx) =>
          files.map((file, fIdx) => {
            const square = `${file}${rank}`;
            const gridRow = 8 - rank;
            const gridCol = FILES.indexOf(file);
            const piece = parsed.grid[gridRow]?.[gridCol] ?? null;

            const isLight = (gridRow + gridCol) % 2 === 0;
            const isFrom = lastMove?.from === square;
            const isTo = lastMove?.to === square;
            const isKingCheck = checkSquare === square;

            let bgClass = isLight ? 'bg-[#8FA6C4]' : 'bg-[#1D2E4C]';
            if (isFrom || isTo) {
              bgClass = isLight ? 'bg-[#5B94EE]' : 'bg-[#2558B0]';
            }

            const coordColor = isLight ? 'text-[#1D2E4C]/80' : 'text-[#9FB6D6]/75';

            return (
              <div
                key={square}
                role="gridcell"
                aria-label={`${square}${piece ? ` occupied by ${piece}` : ''}`}
                className={`relative flex items-center justify-center transition-colors duration-150 ${bgClass}`}
              >
                {isKingCheck && (
                  <div
                    className="pointer-events-none absolute inset-0"
                    style={{
                      background:
                        'radial-gradient(circle, rgba(239,68,68,0.82) 0%, rgba(239,68,68,0.35) 55%, transparent 80%)',
                    }}
                  />
                )}

                {fIdx === 0 && (
                  <span
                    className={`pointer-events-none absolute left-1 top-0.5 text-[10px] sm:text-[11px] font-mono font-medium leading-none ${coordColor}`}
                  >
                    {rank}
                  </span>
                )}

                {rIdx === 7 && (
                  <span
                    className={`pointer-events-none absolute right-1 bottom-0.5 text-[10px] sm:text-[11px] font-mono font-medium leading-none ${coordColor}`}
                  >
                    {file}
                  </span>
                )}

                {piece && (
                  <div
                    className={`relative z-10 w-[86%] h-[86%] flex items-center justify-center drop-shadow-[0_2px_3px_rgba(2,6,23,0.45)] ${
                      isTo ? 'piece-enter' : ''
                    }`}
                  >
                    <ChessPiece piece={piece} className="w-full h-full" />
                  </div>
                )}
              </div>
            );
          }),
        )}
      </div>
    </div>
  );
}
