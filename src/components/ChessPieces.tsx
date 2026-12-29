import type { PieceChar } from '../lib/chessUtils.ts';

interface ChessPieceProps {
  piece: PieceChar;
  className?: string;
}

/**
 * Custom architectural Staunton-inspired SVG chess pieces crafted specifically
 * for high contrast on dark navy and frosted slate boards.
 */
export function ChessPiece({ piece, className = 'w-full h-full' }: ChessPieceProps) {
  const isWhite = piece === piece.toUpperCase();
  const type = piece.toLowerCase();

  const fill = isWhite ? '#F3F6FB' : '#0B1325';
  const accent = isWhite ? '#CBD5E1' : '#334B72';
  const stroke = isWhite ? '#0F1B33' : '#B8CBE4';
  const detailStroke = isWhite ? '#475569' : '#6F8AB4';

  const renderShape = () => {
    switch (type) {
      case 'p':
        return (
          <g>
            <circle cx="22.5" cy="13.5" r="4.6" fill={fill} stroke={stroke} strokeWidth="1.6" />
            <path
              d="M17 20.5c0-2.1 2.4-3.6 5.5-3.6s5.5 1.5 5.5 3.6c0 1.3-.9 2.4-2.3 3l2.2 7.8h-10.8l2.2-7.8c-1.4-.6-2.3-1.7-2.3-3z"
              fill={fill}
              stroke={stroke}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M13 35.5c0-2.8 3.9-4.5 9.5-4.5s9.5 1.7 9.5 4.5v1.5H13v-1.5z" fill={fill} stroke={stroke} strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M15 35.5h15" stroke={detailStroke} strokeWidth="1" strokeLinecap="round" opacity="0.7" />
          </g>
        );
      case 'r':
        return (
          <g>
            <path
              d="M12.5 9h4v3.2h4V9h4v3.2h4V9h4v6.2l-3.2 2.8v11.5l3 2.5v5H12.7v-5l3-2.5V18l-3.2-2.8V9z"
              fill={fill}
              stroke={stroke}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M15.7 18h13.6M15.7 29.5h13.6M12.7 33.5h19.6" stroke={detailStroke} strokeWidth="1.2" strokeLinecap="round" />
            <rect x="19.5" y="21.5" width="6" height="5" rx="1" fill={accent} opacity="0.55" />
          </g>
        );
      case 'n':
        return (
          <g>
            <path
              d="M14.5 36.5v-4.2l3.8-4c-1.7-1.4-2.8-3.8-2.4-6.4l-2.6 1.4-2.1-3.2 3.3-5.2c1.1-1.9 3.1-3.2 5.4-3.7l1.8-3.2 2.6 3.1c4.4.3 8.1 3.7 8.4 9.5.3 4.4-1.2 9.4-3.1 12.6l1.7 3.3H14.5z"
              fill={fill}
              stroke={stroke}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M23.5 11.4c3.4 1.3 6.2 4.6 6.4 9.2.2 3.5-1 7.6-2.8 10.6" fill="none" stroke={accent} strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
            <circle cx="19.2" cy="15.3" r="1.15" fill={stroke} />
            <path d="M13 36.5h19" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
          </g>
        );
      case 'b':
        return (
          <g>
            <circle cx="22.5" cy="8.8" r="2.2" fill={fill} stroke={stroke} strokeWidth="1.4" />
            <path
              d="M22.5 11c-4.2 3.6-6.2 7.5-5.3 11.4.4 1.9 1.6 3.4 3.2 4.3h4.2c1.6-.9 2.8-2.4 3.2-4.3.9-3.9-1.1-7.8-5.3-11.4z"
              fill={fill}
              stroke={stroke}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M20.2 18.8l4.6-4.1" stroke={detailStroke} strokeWidth="1.4" strokeLinecap="round" />
            <path d="M17.5 29.8l2-3.1h6l2 3.1-1.5 2.4h-7l-1.5-2.4z" fill={fill} stroke={stroke} strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M11.5 36.5c2.2-1.8 5.2-2.6 8-1.4 1.8.8 4.2.8 6 0 2.8-1.2 5.8-.4 8 1.4" fill="none" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
            <path d="M14.5 32.2h16" stroke={detailStroke} strokeWidth="1.1" strokeLinecap="round" />
          </g>
        );
      case 'q':
        return (
          <g>
            <circle cx="10.5" cy="13.5" r="2" fill={fill} stroke={stroke} strokeWidth="1.4" />
            <circle cx="16.5" cy="10" r="2" fill={fill} stroke={stroke} strokeWidth="1.4" />
            <circle cx="22.5" cy="8.5" r="2.2" fill={fill} stroke={stroke} strokeWidth="1.4" />
            <circle cx="28.5" cy="10" r="2" fill={fill} stroke={stroke} strokeWidth="1.4" />
            <circle cx="34.5" cy="13.5" r="2" fill={fill} stroke={stroke} strokeWidth="1.4" />
            <path
              d="M11 15.5l4.2 13.8h14.6L34 15.5l-5.7 7.6-1.8-11-4 9.9-4-9.9-1.8 11L11 15.5z"
              fill={fill}
              stroke={stroke}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M13.5 32.5c0-1.9 4-3.2 9-3.2s9 1.3 9 3.2v3.7h-18v-3.7z" fill={fill} stroke={stroke} strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M15.2 33.2h14.6" stroke={detailStroke} strokeWidth="1.2" strokeLinecap="round" />
            <circle cx="22.5" cy="24.2" r="1.5" fill={accent} opacity="0.7" />
          </g>
        );
      case 'k':
        return (
          <g>
            <path d="M22.5 5.5v6.2M19.5 8.5h6" stroke={stroke} strokeWidth="2.1" strokeLinecap="round" />
            <path
              d="M15.8 16.2c2.1-2.6 5.2-3 6.7-1.1 1.5-1.9 4.6-1.5 6.7 1.1 2.7 3.4 2.1 8.8-1.4 12.6H17.2c-3.5-3.8-4.1-9.2-1.4-12.6z"
              fill={fill}
              stroke={stroke}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M22.5 15.1v13.2" stroke={detailStroke} strokeWidth="1.2" strokeLinecap="round" opacity="0.75" />
            <path d="M13.5 32.4c0-2 4-3.6 9-3.6s9 1.6 9 3.6v3.8h-18v-3.8z" fill={fill} stroke={stroke} strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M15 33.3h15" stroke={detailStroke} strokeWidth="1.2" strokeLinecap="round" />
          </g>
        );
      default:
        return null;
    }
  };

  return (
    <svg
      viewBox="0 0 45 45"
      className={className}
      role="img"
      aria-label={`${isWhite ? 'White' : 'Black'} ${
        { p: 'pawn', r: 'rook', n: 'knight', b: 'bishop', q: 'queen', k: 'king' }[type] || 'piece'
      }`}
    >
      {renderShape()}
    </svg>
  );
}

export function CapturedPieceIcon({
  type,
  capturedColor,
}: {
  type: 'p' | 'n' | 'b' | 'r' | 'q';
  capturedColor: 'w' | 'b';
}) {
  const piece = (capturedColor === 'w' ? type.toUpperCase() : type) as PieceChar;
  return <ChessPiece piece={piece} className="w-4 h-4 shrink-0 opacity-90" />;
}
