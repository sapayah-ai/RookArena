import { useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { UserDTO } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { RookLogo } from './Logo.tsx';

interface AuthViewProps {
  initialMode?: 'login' | 'register';
  onSuccess: (user: UserDTO) => void;
}

export function AuthView({ initialMode = 'login', onSuccess }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res =
        mode === 'register'
          ? await api.register({ email, displayName, password })
          : await api.login({ email, password });
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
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
          {mode === 'login' ? 'Sign in to your account' : 'Create your RookArena account'}
        </h1>
        <p className="mt-1.5 text-sm text-slate-400">
          {mode === 'login'
            ? 'Manage your connected AI keys and live matches.'
            : 'Bring your own Gemini or OpenAI API keys to host automated chess matches.'}
        </p>

        <div className="mt-6 grid grid-cols-2 gap-1 rounded-lg bg-[#060B18] p-1 border border-[#1E2E52]">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`rounded-md py-2 text-xs font-medium cursor-pointer transition-colors ${
              mode === 'login' ? 'bg-[#13203C] text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
            }}
            className={`rounded-md py-2 text-xs font-medium cursor-pointer transition-colors ${
              mode === 'register' ? 'bg-[#13203C] text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Create Account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                Display Name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Magnus Lab"
                className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none focus:ring-1 focus:ring-[#2E7CF6]"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1.5">
              Email Address
            </label>
            <input
              id="auth-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none focus:ring-1 focus:ring-[#2E7CF6]"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">
              Password
            </label>
            <div className="relative">
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={mode === 'register' ? 8 : 1}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter password'}
                className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 pr-10 text-sm text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none focus:ring-1 focus:ring-[#2E7CF6]"
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/35 bg-red-950/35 px-3.5 py-2.5 text-xs text-red-200"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-[#2E7CF6] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#4C94FF] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
          >
            {submitting
              ? mode === 'login'
                ? 'Signing in...'
                : 'Creating account...'
              : mode === 'login'
                ? 'Sign In'
                : 'Create Account'}
          </button>
        </form>
      </div>
    </div>
  );
}
