import { useState, type FormEvent } from 'react';
import { LogOut } from 'lucide-react';
import type { UserDTO } from '../../shared/types.ts';
import { api } from '../lib/api.ts';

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

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);
  const [savingPw, setSavingPw] = useState(false);

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState('');
  const [deleting, setDeleting] = useState(false);

  const handleProfileSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileMsg(null);
    setProfileErr(null);
    try {
      const res = await api.updateProfile(displayName.trim());
      onUserUpdated(res.user);
      setProfileMsg('Display name updated.');
    } catch (err) {
      setProfileErr(err instanceof Error ? err.message : 'Unable to update profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSavingPw(true);
    setPwMsg(null);
    setPwErr(null);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setPwMsg('Password updated. Other active sessions have been signed out.');
    } catch (err) {
      setPwErr(err instanceof Error ? err.message : 'Unable to change password.');
    } finally {
      setSavingPw(false);
    }
  };

  const handleSignOut = async () => {
    await api.logout();
    onSignedOut();
  };

  const handleDeleteAccount = async () => {
    if (deleteText !== 'DELETE') return;
    setDeleting(true);
    try {
      await api.deleteAccount();
      onSignedOut();
    } catch (err) {
      setProfileErr(err instanceof Error ? err.message : 'Failed to delete account.');
      setDeleting(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8 space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold text-white">Account Settings</h1>
          <p className="mt-1.5 text-sm text-slate-400">
            {user.email} · Joined {new Date(user.createdAt).toLocaleDateString()}
          </p>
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

      {/* Profile */}
      <form
        onSubmit={handleProfileSubmit}
        className="rounded-xl border border-[#1E2E52] bg-[#0A1224] p-6 space-y-4"
      >
        <h2 className="font-display text-lg font-semibold text-white">Profile</h2>
        <div>
          <label htmlFor="acc-name" className="block text-xs font-medium text-slate-300 mb-1.5">
            Display Name
          </label>
          <input
            id="acc-name"
            type="text"
            required
            minLength={2}
            maxLength={60}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full max-w-md rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm text-white focus:border-[#2E7CF6] focus:outline-none"
          />
        </div>
        {profileMsg && <p className="text-xs text-emerald-400">{profileMsg}</p>}
        {profileErr && <p className="text-xs text-red-300">{profileErr}</p>}
        <button
          type="submit"
          disabled={savingProfile}
          className="rounded-lg bg-[#2E7CF6] px-4 py-2 text-sm font-medium text-white hover:bg-[#4C94FF] disabled:opacity-60 cursor-pointer"
        >
          {savingProfile ? 'Saving...' : 'Save Profile'}
        </button>
      </form>

      {/* Change Password */}
      <form
        onSubmit={handlePasswordSubmit}
        className="rounded-xl border border-[#1E2E52] bg-[#0A1224] p-6 space-y-4"
      >
        <h2 className="font-display text-lg font-semibold text-white">Password</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="acc-cur-pw" className="block text-xs font-medium text-slate-300 mb-1.5">
              Current Password
            </label>
            <input
              id="acc-cur-pw"
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm text-white focus:border-[#2E7CF6] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="acc-new-pw" className="block text-xs font-medium text-slate-300 mb-1.5">
              New Password
            </label>
            <input
              id="acc-new-pw"
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              className="w-full rounded-lg border border-[#24375A] bg-[#060B18] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#2E7CF6] focus:outline-none"
            />
          </div>
        </div>
        {pwMsg && <p className="text-xs text-emerald-400">{pwMsg}</p>}
        {pwErr && <p className="text-xs text-red-300">{pwErr}</p>}
        <button
          type="submit"
          disabled={savingPw}
          className="rounded-lg border border-[#2A3F66] bg-[#060B18] px-4 py-2 text-sm font-medium text-white hover:border-[#4C94FF] disabled:opacity-60 cursor-pointer"
        >
          {savingPw ? 'Updating...' : 'Update Password'}
        </button>
      </form>

      {/* Delete Account */}
      <section className="rounded-xl border border-red-900/50 bg-[#0A1224] p-6 space-y-4">
        <h2 className="font-display text-lg font-semibold text-red-300">Delete Account</h2>
        <p className="text-sm text-slate-400">
          Permanently removes your account, all encrypted provider keys, and all saved matches. This
          action cannot be undone.
        </p>

        {!confirmDeleteOpen ? (
          <button
            type="button"
            onClick={() => setConfirmDeleteOpen(true)}
            className="rounded-lg border border-red-500/40 px-4 py-2 text-sm font-medium text-red-300 hover:bg-red-950/40 cursor-pointer"
          >
            Delete My Account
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
