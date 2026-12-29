import { useState } from 'react';
import { signInWithPopup, signOut } from 'firebase/auth';
import { ShieldCheck } from 'lucide-react';
import type { UserDTO } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { auth, googleProvider } from '../lib/firebase.ts';
import { ensureUserProfile, setInteractiveSignInActive } from '../lib/userProfile.ts';
import { RookLogo } from './Logo.tsx';

interface AuthViewProps {
  onSuccess: (user: UserDTO) => void;
}

function formatGoogleAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed before completing Google login.';
    case 'auth/cancelled-popup-request':
      return 'Another Google sign-in prompt is already open.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google sign-in popup. Please allow popups for this site and try again.';
    case 'auth/unauthorized-domain':
      return `This domain (${window.location.hostname}) is not yet authorized in Firebase Authentication. Add it under Authorized Domains in the Firebase Console.`;
    case 'auth/network-request-failed':
      return 'Network error during Google sign-in. Check your connection and try again.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email using a different sign-in provider.';
    default: {
      if (err instanceof Error && err.message) {
        if (err.message.includes('legacy RookArena account')) {
          return err.message;
        }
        if (err.message.startsWith('{') && err.message.includes('operationType')) {
          return 'Signed in with Google, but failed to save your profile in Firestore. Check Firestore rules and try again.';
        }
        return err.message;
      }
      return 'Unable to sign in with Google. Please try again.';
    }
  }
}

function GoogleIcon({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

export function AuthView({ onSuccess }: AuthViewProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    setError(null);
    setSubmitting(true);
    setInteractiveSignInActive(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const profile = await ensureUserProfile(cred.user, { updateLastLogin: true });
      const synced = await api.syncSession(
        {
          displayName: profile.displayName,
          photoURL: profile.photoURL || null,
        },
        true,
      );
      onSuccess({
        ...synced.user,
        uid: profile.uid,
        displayName: profile.displayName,
        email: profile.email,
        photoURL: profile.photoURL || null,
        createdAt: profile.createdAt,
        lastLoginAt: profile.lastLoginAt,
      });
    } catch (err) {
      // Avoid leaving a half-authenticated session if backend sync or profile creation failed
      if (auth.currentUser) {
        try {
          await signOut(auth);
        } catch {
          // Ignore secondary cleanup errors
        }
      }
      setError(formatGoogleAuthError(err));
    } finally {
      setInteractiveSignInActive(false);
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-[calc(100vh-140px)] max-w-md flex-col justify-center px-4 py-12">
      <div className="rounded-xl border border-[#1E2E52] bg-[#0A1224] p-7 sm:p-8">
        <div className="flex items-center gap-2.5 mb-6">
          <RookLogo className="w-7 h-7" />
          <span className="font-display text-lg font-semibold text-white">RookArena</span>
        </div>

        <h1 className="font-display text-2xl font-semibold text-white">
          Sign in to RookArena
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-400">
          Use your Google account to connect personal AI providers, host automated AI chess matches,
          and manage your match history.
        </p>

        <div className="mt-7 space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/35 bg-red-950/35 px-3.5 py-2.5 text-xs leading-relaxed text-red-200"
            >
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={submitting}
            onClick={handleGoogleSignIn}
            className="w-full inline-flex items-center justify-center gap-3 rounded-lg bg-white px-4 py-3 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-100 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E7CF6] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0A1224]"
          >
            <GoogleIcon className="w-5 h-5 shrink-0" />
            <span>{submitting ? 'Connecting with Google...' : 'Continue with Google'}</span>
          </button>

          <div className="flex items-start gap-2.5 rounded-lg border border-[#1E2E52] bg-[#060B18] px-3.5 py-3 text-xs text-slate-400">
            <ShieldCheck className="w-4 h-4 text-[#4C94FF] shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              RookArena uses Google Sign-In exclusively and never stores passwords. You can customize
              your RookArena username anytime in Account settings.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
