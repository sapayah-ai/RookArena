import { useState } from 'react';
import { ExternalLink, Menu, X } from 'lucide-react';
import type { UserDTO } from '../../shared/types.ts';
import { ChessPiece } from './ChessPieces.tsx';
import { RookLogo } from './Logo.tsx';

export type AppRoute = 'home' | 'dashboard' | 'providers' | 'account' | 'auth' | 'match';

const PLAY_REAL_CHESS_URL = 'https://chess-arena-online-1.ai.studio/';

interface HeaderProps {
  user: UserDTO | null;
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute, hash?: string) => void;
  onPrimaryAction: () => void;
}

export function Header({ user, activeRoute, onNavigate, onPrimaryAction }: HeaderProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems: Array<{ label: string; route: AppRoute; hash?: string }> = user
    ? [
        { label: 'Arena', route: 'home' },
        { label: 'Dashboard', route: 'dashboard' },
        { label: 'Providers', route: 'providers' },
        { label: 'Account', route: 'account' },
      ]
    : [
        { label: 'Arena', route: 'home' },
        { label: 'Live Matches', route: 'home', hash: '#public-matches' },
        { label: 'How It Works', route: 'home', hash: '#how-it-works' },
        { label: 'Sign In', route: 'auth' },
      ];

  const handleLinkClick = (route: AppRoute, hash?: string) => {
    setMobileOpen(false);
    onNavigate(route, hash);
  };

  return (
    <header className="sticky top-0 z-40 border-b border-[#1E2E52]/80 bg-[#060B18]/92 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 lg:gap-8 px-4 py-3.5 sm:px-6 lg:px-8">
        {/* Zone 1: Single brand mark + wordmark */}
        <button
          type="button"
          onClick={() => handleLinkClick('home')}
          className="flex items-center gap-2.5 text-lg font-semibold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E7CF6] rounded-md"
        >
          <RookLogo className="w-7 h-7 shrink-0" />
          <span className="font-display">RookArena</span>
        </button>

        {/* Zone 2: Clean single-line navigation links */}
        <nav
          aria-label="Primary"
          className="hidden md:flex items-center gap-4 lg:gap-7 text-sm font-medium"
        >
          {navItems.map((item) => {
            const isActive = !item.hash && activeRoute === item.route;
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => handleLinkClick(item.route, item.hash)}
                className={`relative py-1 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E7CF6] rounded-sm ${
                  isActive ? 'text-white' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {item.route === 'account' &&
                  user?.photoURL &&
                  user.photoURL.startsWith('https://') && (
                    <img
                      src={user.photoURL}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="w-4 h-4 rounded-full object-cover border border-[#2A3F66] shrink-0"
                    />
                  )}
                {item.label}
                {isActive && (
                  <span className="absolute inset-x-0 -bottom-0.5 h-[1.5px] bg-[#2E7CF6]" />
                )}
              </button>
            );
          })}

          <a
            href={PLAY_REAL_CHESS_URL}
            target="_blank"
            rel="noopener noreferrer"
            title="Play real chess games online."
            className="inline-flex items-center gap-1.5 py-1 text-[#7BB2FF] hover:text-white whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E7CF6] rounded-sm"
          >
            <ChessPiece piece="N" className="w-4 h-4 shrink-0" />
            <span>Play Real Chess</span>
            <ExternalLink className="w-3 h-3 opacity-75 shrink-0" aria-hidden="true" />
          </a>
        </nav>

        {/* Zone 3: 1 primary action button */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => {
              setMobileOpen(false);
              onPrimaryAction();
            }}
            className="hidden sm:inline-flex items-center justify-center rounded-lg bg-[#2E7CF6] px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-[#4C94FF] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4C94FF] focus-visible:ring-offset-2 focus-visible:ring-offset-[#060B18]"
          >
            {user ? 'New Match' : 'Get Started'}
          </button>

          <button
            type="button"
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex md:hidden items-center justify-center rounded-lg border border-[#1E2E52] p-2 text-slate-300 hover:text-white cursor-pointer"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <div className="md:hidden border-t border-[#1E2E52] bg-[#0A1224] px-4 py-3 space-y-1">
          {navItems.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => handleLinkClick(item.route, item.hash)}
              className="block w-full text-left px-3 py-2.5 text-sm font-medium text-slate-200 hover:bg-[#13203C] rounded-md cursor-pointer"
            >
              {item.label}
            </button>
          ))}
          <a
            href={PLAY_REAL_CHESS_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setMobileOpen(false)}
            className="flex items-center justify-between gap-3 w-full px-3 py-2.5 text-sm font-medium text-[#7BB2FF] hover:bg-[#13203C] hover:text-white rounded-md transition-colors"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <ChessPiece piece="N" className="w-4 h-4 shrink-0" />
              <span className="min-w-0">
                <span className="block leading-tight">Play Real Chess</span>
                <span className="block text-[11px] font-normal text-slate-400">
                  Play real chess games online.
                </span>
              </span>
            </span>
            <ExternalLink className="w-3.5 h-3.5 opacity-75 shrink-0" aria-hidden="true" />
          </a>
          <button
            type="button"
            onClick={() => {
              setMobileOpen(false);
              onPrimaryAction();
            }}
            className="mt-2 block w-full rounded-lg bg-[#2E7CF6] px-4 py-2.5 text-center text-sm font-medium text-white hover:bg-[#4C94FF] cursor-pointer"
          >
            {user ? 'New Match' : 'Get Started'}
          </button>
        </div>
      )}
    </header>
  );
}
