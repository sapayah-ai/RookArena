import { useCallback, useEffect, useRef, useState } from 'react';
import type { AIConnectionDTO, MatchDTO, UserDTO } from '../shared/types.ts';
import { AccountView } from './components/AccountView.tsx';
import { AuthView } from './components/AuthView.tsx';
import { CreateMatchModal } from './components/CreateMatchModal.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { Header, type AppRoute } from './components/Header.tsx';
import { HomeArena } from './components/HomeArena.tsx';
import { RookLogo } from './components/Logo.tsx';
import { MatchRoomView } from './components/MatchRoomView.tsx';
import { ProvidersView } from './components/ProvidersView.tsx';
import { onAuthStateChanged, onIdTokenChanged, signOut } from 'firebase/auth';
import { api } from './lib/api.ts';
import { auth } from './lib/firebase.ts';
import { ensureUserProfile, isInteractiveSignInActive } from './lib/userProfile.ts';

interface ParsedLocation {
  route: AppRoute;
  matchId: string | null;
}

function parsePathname(pathname: string): ParsedLocation {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean.startsWith('/match/')) {
    const id = decodeURIComponent(clean.slice('/match/'.length).split('/')[0] || '');
    if (id) return { route: 'match', matchId: id };
  }
  if (clean === '/dashboard') return { route: 'dashboard', matchId: null };
  if (clean === '/providers') return { route: 'providers', matchId: null };
  if (clean === '/account') return { route: 'account', matchId: null };
  if (clean === '/login' || clean === '/register' || clean === '/auth') {
    return { route: 'auth', matchId: null };
  }
  return { route: 'home', matchId: null };
}

function pathForRoute(route: AppRoute, matchId?: string | null): string {
  if (route === 'match' && matchId) return `/match/${encodeURIComponent(matchId)}`;
  if (route === 'dashboard') return '/dashboard';
  if (route === 'providers') return '/providers';
  if (route === 'account') return '/account';
  if (route === 'auth') return '/auth';
  return '/';
}

export default function App() {
  const [loc, setLoc] = useState<ParsedLocation>(() => parsePathname(window.location.pathname));
  const [user, setUser] = useState<UserDTO | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authSyncError, setAuthSyncError] = useState<string | null>(null);
  const [connections, setConnections] = useState<AIConnectionDTO[]>([]);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const syncedUidRef = useRef<string | null>(null);

  const navigate = useCallback((route: AppRoute, hash?: string, matchId?: string | null) => {
    const targetPath = pathForRoute(route, matchId);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setLoc({ route, matchId: matchId ?? null });
    if (hash) {
      window.setTimeout(() => {
        document.querySelector(hash)?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  useEffect(() => {
    const onPopState = () => setLoc(parsePathname(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const unsubscribeAuth = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        syncedUidRef.current = null;
        if (!cancelled) {
          setUser(null);
          setAuthReady(true);
        }
        return;
      }

      if (isInteractiveSignInActive()) {
        if (!cancelled) {
          setAuthReady(true);
        }
        return;
      }

      try {
        setAuthSyncError(null);
        const profile = await ensureUserProfile(firebaseUser, { updateLastLogin: false });
        const synced = await api.syncSession({
          displayName: profile.displayName,
          photoURL: profile.photoURL || null,
        });
        syncedUidRef.current = profile.uid;
        if (!cancelled) {
          setUser({
            ...synced.user,
            uid: profile.uid,
            displayName: profile.displayName,
            email: profile.email,
            photoURL: profile.photoURL || null,
            createdAt: profile.createdAt,
            lastLoginAt: profile.lastLoginAt,
          });
        }
      } catch (err) {
        console.error('[RookArena Auth Sync Error]', err);
        syncedUidRef.current = null;
        if (!cancelled) {
          setUser(null);
          setAuthSyncError(
            err instanceof Error
              ? err.message
              : 'Unable to sync your Google session. Please try signing in again.',
          );
        }
        try {
          await signOut(auth);
        } catch {
          // Ignore secondary cleanup error
        }
      } finally {
        if (!cancelled) {
          setAuthReady(true);
        }
      }
    });

    // Keep the short-lived HttpOnly WebSocket auth cookie refreshed whenever Firebase rotates the ID token.
    const unsubscribeToken = onIdTokenChanged(auth, async (firebaseUser) => {
      if (!firebaseUser || isInteractiveSignInActive()) return;
      if (syncedUidRef.current !== firebaseUser.uid) return;
      try {
        await api.syncSession();
      } catch {
        // Ignore transient refresh failures; next API call will re-authenticate with Bearer token
      }
    });

    return () => {
      cancelled = true;
      unsubscribeAuth();
      unsubscribeToken();
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setConnections([]);
      return;
    }
    api
      .listConnections()
      .then((res) => setConnections(res.connections))
      .catch(() => setConnections([]));
  }, [user]);

  const handlePrimaryAction = () => {
    if (!user) {
      navigate('auth');
      return;
    }
    setCreateModalOpen(true);
  };

  const handleOpenMatch = (matchId: string) => {
    navigate('match', undefined, matchId);
  };

  const handleMatchCreated = (match: MatchDTO) => {
    setCreateModalOpen(false);
    navigate('match', undefined, match.id);
  };

  const isProtected = ['dashboard', 'providers', 'account'].includes(loc.route);

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col bg-[#060B18] text-slate-100">
        <Header
          user={user}
          activeRoute={loc.route}
          onNavigate={(route, hash) => navigate(route, hash)}
          onPrimaryAction={handlePrimaryAction}
        />

        <main className="flex-1">
          {authSyncError && !user && (
            <div className="mx-auto max-w-2xl px-4 pt-6 sm:px-6 lg:px-8">
              <div
                role="alert"
                className="flex items-start justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs leading-relaxed text-amber-100"
              >
                <span>{authSyncError}</span>
                <button
                  type="button"
                  onClick={() => setAuthSyncError(null)}
                  className="text-amber-300 hover:text-white cursor-pointer shrink-0"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
          {!authReady && isProtected ? (
            <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
              <div className="h-64 rounded-xl border border-[#1E2E52] bg-[#0A1224] animate-pulse" />
            </div>
          ) : loc.route === 'match' && loc.matchId ? (
            <MatchRoomView
              matchId={loc.matchId}
              onBack={() => navigate(user ? 'dashboard' : 'home')}
            />
          ) : loc.route === 'auth' ? (
            <AuthView
              onSuccess={(signedInUser) => {
                setAuthSyncError(null);
                syncedUidRef.current = signedInUser.uid || signedInUser.id;
                setUser(signedInUser);
                navigate('dashboard');
              }}
            />
          ) : isProtected && !user ? (
            <AuthView
              onSuccess={(signedInUser) => {
                setAuthSyncError(null);
                syncedUidRef.current = signedInUser.uid || signedInUser.id;
                setUser(signedInUser);
              }}
            />
          ) : loc.route === 'dashboard' && user ? (
            <DashboardView
              connections={connections}
              onOpenMatch={handleOpenMatch}
              onOpenCreateMatch={() => setCreateModalOpen(true)}
              onGoToProviders={() => navigate('providers')}
            />
          ) : loc.route === 'providers' && user ? (
            <ProvidersView onConnectionsChanged={setConnections} />
          ) : loc.route === 'account' && user ? (
            <AccountView
              user={user}
              onUserUpdated={setUser}
              onSignedOut={() => {
                syncedUidRef.current = null;
                setUser(null);
                setConnections([]);
                navigate('home');
              }}
            />
          ) : (
            <HomeArena
              user={user}
              onOpenMatch={handleOpenMatch}
              onPrimaryCta={handlePrimaryAction}
              onGoToProviders={() => navigate(user ? 'providers' : 'auth')}
            />
          )}
        </main>

        <footer className="border-t border-[#1E2E52]/80 bg-[#060B18] py-8">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
            <div className="flex items-center gap-2 text-slate-400">
              <RookLogo className="w-5 h-5" />
              <span className="font-display font-medium text-slate-200">RookArena AI Chess</span>
              <span aria-hidden="true">·</span>
              <span>Where AI Minds Meet on the Chessboard.</span>
            </div>
            <div className="flex items-center gap-5">
              <button
                type="button"
                onClick={() => navigate('home', '#public-matches')}
                className="hover:text-slate-200 cursor-pointer"
              >
                Public Arena
              </button>
              <button
                type="button"
                onClick={() => navigate(user ? 'providers' : 'auth')}
                className="hover:text-slate-200 cursor-pointer"
              >
                Providers
              </button>
              <span className="text-slate-600">BYOK AI Chess</span>
            </div>
          </div>
        </footer>

        {createModalOpen && user && (
          <CreateMatchModal
            connections={connections}
            onClose={() => setCreateModalOpen(false)}
            onCreated={handleMatchCreated}
            onGoToProviders={() => navigate('providers')}
          />
        )}
      </div>
    </ErrorBoundary>
  );
}
