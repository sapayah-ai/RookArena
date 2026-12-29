import { useEffect, useState, type FormEvent } from 'react';
import { signOut } from 'firebase/auth';
import { Check, Copy, LogOut } from 'lucide-react';
import type { UserDTO } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { auth } from '../lib/firebase.ts';
import {
  DISPLAY_NAME_MAX_LENGTH,
  DISPLAY_NAME_MIN_LENGTH,
  deleteUserProfileDoc,
  saveUserDisplayName,
} from '../lib/userProfile.ts';

interface AccountViewProps {
  user: UserDTO;
  onUserUpdated: (user: UserDTO) => void;
  onSignedOut: () => void;
}

export function AccountView({ user, onUserUpdated, onSignedOut }: AccountViewProps) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [copiedUid, setCopiedUid] = useState(false);

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState('');
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setDisplayName(user.displayName);
  }, [user.displayName]);

  const uid = user.uid || user.id;
  const safePhotoUrl =
    typeof user.photoURL === 'string' && user.photoURL.startsWith('https://')
      ? user.photoURL
      : null;
  const initials = (user.displayName || user.email || 'R').slice(0, 1).toUpperCase();

  const handleProfileSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileMsg(null);
    setProfileErr(null);
    try {
      // 1. Save username permanently to Firestore (users/{uid}) without modifying Google account name.
      const savedName = await saveUserDisplayName(uid, displayName);
      // 2. Sync username to backend Firestore profile and update match host names immediately.
      const res = await api.updateProfile(savedName);
      onUserUpdated({
        ...user,
        ...res.user,
        uid,
        displayName: savedName,
        photoURL: user.photoURL ?? res.user.photoURL ?? null,
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt ?? res.user.lastLoginAt,
      });
      setProfileMsg('Username saved to your RookArena profile. Your Google account name was not changed.');
    } catch (err) {
      setProfileErr(err instanceof Error ? err.message : 'Unable to update username.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCopyUid = async () => {
    try {
      await navigator.clipboard.writeText(uid);
      setCopiedUid(true);
      window.setTimeout(() => setCopiedUid(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSignOut = async () => {
    try {
      await api.logout();
    } catch {
      // Always finish client sign-out cleanly
    }
    try {
      await signOut(auth);
    } catch {
      // Ignore if already signed out
    }
    onSignedOut();
  };

  const handleDeleteAccount = async () => {
    if (deleteText !== 'DELETE') return;
    setDeleting(true);
    setProfileErr(null);
    try {
      await api.deleteAccount();
      try {
        await deleteUserProfileDoc(uid);
      } catch {
        // Backend data is already removed; proceed to sign out
      }
      await signOut(auth);
      onSignedOut();
    } catch (err) {
      setProfileErr(err instanceof Error ? err.message : 'Failed to delete RookArena data.');
      setDeleting(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          {safePhotoUrl ? (
            <img
              src={safePhotoUrl}
              alt={user.displayName}
              referrerPolicy="no-referrer"
              className="w-14 h-14 rounded-full border border-[#2A3F66] object-cover shrink-0 bg-[#0A1224]"
            />
          ) : (
            <div className="w-14 h-14 rounded-full border border-[#2A3F66] bg-[#13203C] flex items-center justify-center font-display text-xl font-semibold text-white shrink-0">
              {initials}
            </div>
          )}
          <div className="min-w-0">
            <h1 className="font-display text-3xl font-semibold text-white">Account Settings</h1>
            <p className="mt-1 text-sm text-slate-400 truncate">
              {user.email} · Joined {new Date(user.createdAt).toLocaleDateString()}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleSignOut}
          className="inline-flex items-center gap-2 rounded-lg border border-[#2A3F66] bg-[#0A1224] px-4 py-2 text-sm font-medium text-slate-200 hover:border-[#4C94FF] hover:text-white cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          Sign Out
        </button>
      </div>

      {/* Username / Profile stored in Firestore users/{uid} */}
      <form
        onSubmit={handleProfileSubmit}
        className="rounded-xl border border-[#1E2E52] bg-[#0A1224] p-6 space-y-4"
      >
        <div>
          <h2 className="font-display text-lg font-semibold text-white">Profile</h2>
          <p className="mt-1 text-xs text-slate-400">
            Signed in with Google. Changes to your username are saved to RookArena only and will not
            change your Google account name.
          </p>
        </div>

        <div>
          <label htmlFor="acc-name" className="block text-xs font-medium text-slate-300 mb-1.5">
            Username / Display Name
          </label>
          <input
            id="acc-name"
            type="text"
            required
            minLength={DISPLAY_NAME_MIN_LENGTH}
            maxLength={DISPLAY_NAME_MAX_LENGTH}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full max-w-md rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm text-white focus:border-[#2E7CF6] focus:outline-none"
          />
          <p className="mt-1.5 text-[11px] text-slate-500">
            {displayName.trim().length}/{DISPLAY_NAME_MAX_LENGTH} characters
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
          <div className="rounded-lg border border-[#1E2E52] bg-[#060B18] px-3.5 py-2.5">
            <span className="block text-[11px] text-slate-500">Google Email</span>
            <span className="block text-xs font-medium text-slate-200 truncate mt-0.5">
              {user.email}
            </span>
          </div>
          <div className="rounded-lg border border-[#1E2E52] bg-[#060B18] px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="block text-[11px] text-slate-500">Firebase UID</span>
              <span className="block text-xs font-mono text-slate-200 truncate mt-0.5">
                {uid}
              </span>
            </div>
            <button
              type="button"
              onClick={handleCopyUid}
              aria-label="Copy Firebase UID"
              className="p-1.5 rounded text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              {copiedUid ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {user.lastLoginAt && (
          <p className="text-[11px] text-slate-500">
            Last Google sign-in: {new Date(user.lastLoginAt).toLocaleString()}
          </p>
        )}

        {profileMsg && <p className="text-xs text-emerald-400">{profileMsg}</p>}
        {profileErr && <p className="text-xs text-red-300">{profileErr}</p>}
        <button
          type="submit"
          disabled={savingProfile}
          className="rounded-lg bg-[#2E7CF6] px-4 py-2 text-sm font-medium text-white hover:bg-[#4C94FF] disabled:opacity-60 cursor-pointer"
        >
          {savingProfile ? 'Saving...' : 'Save Username'}
        </button>
      </form>

      {/* Delete RookArena Account Data */}
      <section className="rounded-xl border border-red-900/50 bg-[#0A1224] p-6 space-y-4">
        <h2 className="font-display text-lg font-semibold text-red-300">Delete Account Data</h2>
        <p className="text-sm text-slate-400">
          Permanently removes your RookArena profile, all encrypted AI provider keys, and all saved
          matches. This action cannot be undone and does not affect your Google account.
        </p>

        {!confirmDeleteOpen ? (
          <button
            type="button"
            onClick={() => setConfirmDeleteOpen(true)}
            className="rounded-lg border border-red-500/40 px-4 py-2 text-sm font-medium text-red-300 hover:bg-red-950/40 cursor-pointer"
          >
            Delete My RookArena Data
          </button>
        ) : (
          <div className="space-y-3 pt-1">
            <label htmlFor="delete-confirm" className="block text-xs text-slate-300">
              Type <span className="font-mono font-semibold text-white">DELETE</span> to confirm:
            </label>
            <input
              id="delete-confirm"
              type="text"
              value={deleteText}
              onChange={(e) => setDeleteText(e.target.value)}
              className="w-full max-w-xs rounded-lg border border-red-500/40 bg-[#060B18] px-3 py-2 text-sm font-mono text-white focus:outline-none"
            />
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={deleteText !== 'DELETE' || deleting}
                onClick={handleDeleteAccount}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-40 cursor-pointer"
              >
                {deleting ? 'Deleting...' : 'Permanently Delete'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteOpen(false);
                  setDeleteText('');
                }}
                className="text-sm text-slate-400 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
