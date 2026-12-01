'use client';

import { useState } from 'react';
import { changePassword } from '@/app/actions/authActions';

export default function ChangePasswordForm() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setDone(false);
    if (newPassword.length < 12) {
      setError('New password must be at least 12 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match');
      return;
    }
    setSubmitting(true);
    try {
      const res = await changePassword(currentPassword, newPassword);
      if (res.success) {
        setDone(true);
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
      } else {
        setError(res.error ?? 'Failed to change password');
      }
    } catch {
      setError('Failed to change password');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="max-w-lg space-y-4 bg-white p-6 rounded-2xl border border-slate-200">
      <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Change password</h2>
      <p className="text-sm text-slate-500">
        Applies to the owner login. Changing the password signs out every admin session, including this one.
      </p>

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="text-sm text-green-700 bg-green-50 border border-green-100 p-3 rounded-xl">
          Password updated.
        </p>
      )}

      <div>
        <label htmlFor="current-password" className="block text-xs font-bold uppercase text-slate-500">
          Current password
        </label>
        <input
          id="current-password"
          name="currentPassword"
          aria-label="Current password"
          type="password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          autoComplete="current-password"
          required
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </div>
      <div>
        <label htmlFor="new-password" className="block text-xs font-bold uppercase text-slate-500">
          New password
        </label>
        <input
          id="new-password"
          name="newPassword"
          aria-label="New password"
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          autoComplete="new-password"
          required
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </div>
      <div>
        <label htmlFor="confirm-password" className="block text-xs font-bold uppercase text-slate-500">
          Confirm new password
        </label>
        <input
          id="confirm-password"
          name="confirmPassword"
          aria-label="Confirm new password"
          type="password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          autoComplete="new-password"
          required
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="w-full py-3 bg-store-accent text-white rounded-2xl font-black disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Update password'}
      </button>
    </form>
  );
}
