'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  getTotpStatus,
  startTotpEnrollment,
  confirmTotpEnrollment,
  disableTotp,
  regenerateRecoveryCodes,
} from '@/app/actions/totpActions';
import {
  Shield,
  ShieldCheck,
  Copy,
  Check,
  AlertTriangle,
  Loader2,
  Lock,
  Smartphone,
  Key,
} from 'lucide-react';

export default function TotpSettings() {
  const [status, setStatus] = useState<{ enabled: boolean; confirmedAt: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Wizard state: 'idle' | 'password' | 'scan' | 'confirm' | 'recovery_codes'
  const [enrollStep, setEnrollStep] = useState<'idle' | 'password' | 'scan' | 'confirm' | 'recovery_codes'>('idle');
  const [enrollPassword, setEnrollPassword] = useState('');
  const [enrollSecret, setEnrollSecret] = useState('');
  const [enrollUri, setEnrollUri] = useState('');
  const [enrollCode, setEnrollCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);

  // Action states for enabled 2FA: 'none' | 'regenerate' | 'disable'
  const [activeAction, setActiveAction] = useState<'none' | 'regenerate' | 'disable'>('none');
  const [regenPassword, setRegenPassword] = useState('');
  const [regenCode, setRegenCode] = useState('');
  const [newRegenCodes, setNewRegenCodes] = useState<string[] | null>(null);

  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');

  const fetchStatus = useCallback(async () => {
    try {
      const res = await getTotpStatus();
      if (res.success && res.data) {
        setStatus(res.data);
      } else {
        setError(res.error || 'Failed to check 2FA status');
      }
    } catch {
      setError('Failed to check 2FA status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const copyToClipboard = async (text: string, key: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        setTimeout(() => setCopiedKey(null), 2000);
      }
    } catch (err) {
      console.error('Failed to copy to clipboard:', err);
    }
  };

  const resetEnrollment = () => {
    setEnrollStep('idle');
    setEnrollPassword('');
    setEnrollSecret('');
    setEnrollUri('');
    setEnrollCode('');
    setRecoveryCodes([]);
    setError('');
  };

  // Step 1: Start enrollment with password
  const handleStartEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setActionLoading(true);

    try {
      const res = await startTotpEnrollment(enrollPassword);
      if (res.success && res.data) {
        setEnrollSecret(res.data.secret);
        setEnrollUri(res.data.uri);
        setEnrollStep('scan');
      } else {
        setError(res.error || 'Failed to start 2FA setup');
      }
    } catch {
      setError('An error occurred during 2FA setup');
    } finally {
      setActionLoading(false);
    }
  };

  // Step 3: Confirm enrollment with 6-digit code
  const handleConfirmEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setActionLoading(true);

    try {
      const res = await confirmTotpEnrollment(enrollPassword, enrollCode);
      if (res.success && res.data) {
        setRecoveryCodes(res.data.recoveryCodes);
        setEnrollStep('recovery_codes');
      } else {
        setError(res.error || 'Invalid authentication code');
      }
    } catch {
      setError('An error occurred during code confirmation');
    } finally {
      setActionLoading(false);
    }
  };

  // Step 4: Finish enrollment wizard
  const handleFinishEnrollment = async () => {
    resetEnrollment();
    setStatus({ enabled: true, confirmedAt: new Date().toISOString() });
    await fetchStatus();
  };

  // Regenerate recovery codes
  const handleRegenerateCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setActionLoading(true);

    try {
      const res = await regenerateRecoveryCodes(regenPassword, regenCode);
      if (res.success && res.data) {
        setNewRegenCodes(res.data.recoveryCodes);
      } else {
        setError(res.error || 'Failed to regenerate recovery codes');
      }
    } catch {
      setError('An error occurred while regenerating recovery codes');
    } finally {
      setActionLoading(false);
    }
  };

  // Disable 2FA
  const handleDisableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setActionLoading(true);

    try {
      const res = await disableTotp(disablePassword, disableCode);
      if (res.success) {
        setActiveAction('none');
        setDisablePassword('');
        setDisableCode('');
        setStatus({ enabled: false, confirmedAt: null });
        await fetchStatus();
      } else {
        setError(res.error || 'Failed to disable 2FA');
      }
    } catch {
      setError('An error occurred while disabling 2FA');
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-2xl bg-white p-8 rounded-2xl border border-slate-200 flex items-center justify-center">
        <Loader2 className="animate-spin text-slate-400" size={28} />
      </div>
    );
  }

  return (
    <div className="max-w-2xl space-y-6">
      {/* 2FA Disabled View */}
      {!status?.enabled && enrollStep === 'idle' && (
        <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <Shield className="text-slate-700" size={22} />
                <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">
                  Two-Factor Authentication (2FA)
                </h2>
              </div>
              <p className="text-sm text-slate-500">
                Add an extra layer of security to your admin account by requiring a verification code from your authenticator app when logging in.
              </p>
            </div>
            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600">
              Disabled
            </span>
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
              {error}
            </p>
          )}

          <div className="p-4 bg-slate-50 rounded-xl border border-slate-100 space-y-2 text-xs text-slate-600">
            <p className="font-semibold text-slate-800">How 2FA protects your store:</p>
            <ul className="list-disc list-inside space-y-1">
              <li>Protects your dashboard even if your password is compromised.</li>
              <li>Compatible with Google Authenticator, Microsoft Authenticator, 1Password, etc.</li>
              <li>Includes 8 single-use recovery codes in case you lose access to your device.</li>
            </ul>
          </div>

          <button
            type="button"
            onClick={() => {
              setError('');
              setEnrollStep('password');
            }}
            className="w-full sm:w-auto px-6 py-3 bg-primary text-white rounded-xl font-bold text-sm shadow-lg shadow-primary/20 hover:brightness-105 active:brightness-95 transition-all cursor-pointer"
          >
            Enable 2FA
          </button>
        </div>
      )}

      {/* Enrollment Wizard: Step 1 - Enter Password */}
      {!status?.enabled && enrollStep === 'password' && (
        <form onSubmit={handleStartEnrollment} className="bg-white p-6 rounded-2xl border border-slate-200 space-y-5">
          <div className="flex items-center gap-2">
            <Lock className="text-primary" size={20} />
            <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">
              Step 1: Confirm Your Password
            </h2>
          </div>
          <p className="text-sm text-slate-500">
            Please enter your current admin password to begin setting up two-factor authentication.
          </p>

          {error && (
            <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
              {error}
            </p>
          )}

          <label className="block text-xs font-bold uppercase text-slate-500">
            Admin Password
            <input
              type="password"
              value={enrollPassword}
              onChange={(e) => setEnrollPassword(e.target.value)}
              placeholder="••••••••"
              required
              autoFocus
              className="w-full mt-1.5 p-3 border border-slate-200 rounded-xl text-slate-900 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all font-mono"
            />
          </label>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={resetEnrollment}
              className="px-4 py-2.5 text-sm font-bold text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={actionLoading || !enrollPassword}
              className="px-5 py-2.5 bg-primary text-white rounded-xl font-bold text-sm shadow-md shadow-primary/20 disabled:opacity-50 hover:brightness-105 transition-all flex items-center gap-2 cursor-pointer"
            >
              {actionLoading ? <Loader2 className="animate-spin" size={16} /> : null}
              Continue
            </button>
          </div>
        </form>
      )}

      {/* Enrollment Wizard: Step 2 - Display Secret & URI */}
      {!status?.enabled && enrollStep === 'scan' && (
        <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-6">
          <div className="flex items-center gap-2">
            <Smartphone className="text-primary" size={20} />
            <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">
              Step 2: Add Account to Authenticator App
            </h2>
          </div>
          <p className="text-sm text-slate-500">
            Open your authenticator app (e.g. Google Authenticator, 1Password, Authy) and manually add your account using either the Secret Key or Setup URI below.
          </p>

          <div className="space-y-4">
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
              <label htmlFor="totp-secret-key" className="block text-xs font-bold uppercase text-slate-500">
                Secret Key (Base32)
              </label>
              <div className="flex items-center justify-between gap-3">
                <input
                  id="totp-secret-key"
                  readOnly
                  value={enrollSecret}
                  aria-label="Secret Key (Base32)"
                  className="font-mono text-sm font-bold text-slate-900 break-all select-all bg-transparent border-none p-0 focus:outline-none w-full"
                />
                <button
                  type="button"
                  onClick={() => copyToClipboard(enrollSecret, 'secret')}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  {copiedKey === 'secret' ? <Check size={14} className="text-green-600" /> : <Copy size={14} />}
                  {copiedKey === 'secret' ? 'Copied' : 'Copy Secret'}
                </button>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
              <label htmlFor="totp-setup-uri" className="block text-xs font-bold uppercase text-slate-500">
                Setup URI
              </label>
              <div className="flex items-center justify-between gap-3">
                <input
                  id="totp-setup-uri"
                  readOnly
                  value={enrollUri}
                  aria-label="Setup URI"
                  className="font-mono text-xs text-slate-600 break-all select-all bg-transparent border-none p-0 focus:outline-none w-full"
                />
                <button
                  type="button"
                  onClick={() => copyToClipboard(enrollUri, 'uri')}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  {copiedKey === 'uri' ? <Check size={14} className="text-green-600" /> : <Copy size={14} />}
                  {copiedKey === 'uri' ? 'Copied' : 'Copy URI'}
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={resetEnrollment}
              className="px-4 py-2.5 text-sm font-bold text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setError('');
                setEnrollStep('confirm');
              }}
              className="px-5 py-2.5 bg-primary text-white rounded-xl font-bold text-sm shadow-md shadow-primary/20 hover:brightness-105 transition-all cursor-pointer"
            >
              Next: Verify Code
            </button>
          </div>
        </div>
      )}

      {/* Enrollment Wizard: Step 3 - Enter Verification Code */}
      {!status?.enabled && enrollStep === 'confirm' && (
        <form onSubmit={handleConfirmEnrollment} className="bg-white p-6 rounded-2xl border border-slate-200 space-y-5">
          <div className="flex items-center gap-2">
            <Key className="text-primary" size={20} />
            <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">
              Step 3: Enter Authenticator Code
            </h2>
          </div>
          <p className="text-sm text-slate-500">
            Enter the 6-digit verification code currently shown in your authenticator app to complete setup.
          </p>

          {error && (
            <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
              {error}
            </p>
          )}

          <label htmlFor="confirm-totp-input" className="block text-xs font-bold uppercase text-slate-500">
            Verification Code
            <input
              id="confirm-totp-input"
              name="confirmTotp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="123456"
              value={enrollCode}
              onChange={(e) => setEnrollCode(e.target.value)}
              required
              autoFocus
              className="w-full mt-1.5 p-3 border border-slate-200 rounded-xl text-slate-900 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all font-mono text-center text-xl tracking-widest"
            />
          </label>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setError('');
                setEnrollStep('scan');
              }}
              className="px-4 py-2.5 text-sm font-bold text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={actionLoading || enrollCode.length !== 6}
              className="px-5 py-2.5 bg-primary text-white rounded-xl font-bold text-sm shadow-md shadow-primary/20 disabled:opacity-50 hover:brightness-105 transition-all flex items-center gap-2 cursor-pointer"
            >
              {actionLoading ? <Loader2 className="animate-spin" size={16} /> : null}
              Verify &amp; Enable
            </button>
          </div>
        </form>
      )}

      {/* Enrollment Wizard: Step 4 - Recovery Codes */}
      {!status?.enabled && enrollStep === 'recovery_codes' && (
        <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-6">
          <div className="flex items-center gap-2">
            <ShieldCheck className="text-green-600" size={24} />
            <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">
              Step 4: Save Your Recovery Codes
            </h2>
          </div>

          <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-3">
            <AlertTriangle className="text-amber-600 shrink-0 mt-0.5" size={20} />
            <div className="text-xs text-amber-800 space-y-1">
              <p className="font-bold">Important: Save these recovery codes now!</p>
              <p>
                If you ever lose access to your authenticator app, these 8 single-use codes are the only way to regain access to your dashboard. Each code can be used exactly once.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 p-4 bg-slate-50 border border-slate-200 rounded-xl select-all font-mono text-sm font-bold text-slate-800 text-center">
            {recoveryCodes.map((code, idx) => (
              <div key={idx} className="p-2.5 bg-white border border-slate-200 rounded-lg shadow-sm tracking-wider">
                {code}
              </div>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-2">
            <button
              type="button"
              onClick={() => copyToClipboard(recoveryCodes.join('\n'), 'all-recovery')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-sm transition-colors cursor-pointer"
            >
              {copiedKey === 'all-recovery' ? <Check size={16} className="text-green-600" /> : <Copy size={16} />}
              {copiedKey === 'all-recovery' ? 'Codes Copied!' : 'Copy All Codes'}
            </button>

            <button
              type="button"
              onClick={handleFinishEnrollment}
              className="w-full sm:w-auto px-6 py-2.5 bg-primary text-white rounded-xl font-bold text-sm shadow-md shadow-primary/20 hover:brightness-105 transition-all cursor-pointer"
            >
              I Have Saved My Recovery Codes
            </button>
          </div>
        </div>
      )}

      {/* 2FA Enabled View */}
      {status?.enabled && (
        <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <ShieldCheck className="text-green-600" size={24} />
                <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">
                  Two-Factor Authentication is Enabled
                </h2>
              </div>
              <p className="text-sm text-slate-500">
                Your account is protected with two-factor authentication. An authenticator code is required on every login.
              </p>
              {status.confirmedAt && (
                <p className="text-xs text-slate-400 mt-2 font-medium">
                  Enabled on {new Date(status.confirmedAt).toLocaleDateString(undefined, {
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric',
                  })}
                </p>
              )}
            </div>
            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-green-50 text-green-700 border border-green-200">
              Active
            </span>
          </div>

          {error && activeAction === 'none' && (
            <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
              {error}
            </p>
          )}

          {activeAction === 'none' && (
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setRegenPassword('');
                  setRegenCode('');
                  setNewRegenCodes(null);
                  setActiveAction('regenerate');
                }}
                className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-sm transition-colors cursor-pointer"
              >
                Regenerate Recovery Codes
              </button>
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setDisablePassword('');
                  setDisableCode('');
                  setActiveAction('disable');
                }}
                className="px-4 py-2.5 bg-red-50 hover:bg-red-100 text-red-600 rounded-xl font-bold text-sm transition-colors cursor-pointer"
              >
                Disable 2FA
              </button>
            </div>
          )}

          {/* Regenerate Recovery Codes Form / Result */}
          {activeAction === 'regenerate' && (
            <div className="pt-4 border-t border-slate-100 space-y-4">
              {newRegenCodes === null ? (
                <form onSubmit={handleRegenerateCodes} className="space-y-4">
                  <h3 className="font-heading text-lg font-bold text-slate-900">
                    Regenerate Recovery Codes
                  </h3>
                  <p className="text-sm text-slate-500">
                    Regenerating recovery codes will invalidate all existing recovery codes. Enter your password and current 6-digit authenticator code to generate 8 new single-use recovery codes.
                  </p>

                  {error && (
                    <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
                      {error}
                    </p>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block text-xs font-bold uppercase text-slate-500">
                      Admin Password
                      <input
                        type="password"
                        value={regenPassword}
                        onChange={(e) => setRegenPassword(e.target.value)}
                        placeholder="••••••••"
                        required
                        className="w-full mt-1.5 p-3 border border-slate-200 rounded-xl text-slate-900 outline-none focus:ring-2 focus:ring-primary/20 font-mono"
                      />
                    </label>

                    <label className="block text-xs font-bold uppercase text-slate-500">
                      Authenticator Code
                      <input
                        type="text"
                        maxLength={6}
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        placeholder="123456"
                        value={regenCode}
                        onChange={(e) => setRegenCode(e.target.value)}
                        required
                        className="w-full mt-1.5 p-3 border border-slate-200 rounded-xl text-slate-900 outline-none focus:ring-2 focus:ring-primary/20 font-mono text-center tracking-widest"
                      />
                    </label>
                  </div>

                  <div className="flex items-center justify-end gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveAction('none');
                        setError('');
                      }}
                      className="px-4 py-2.5 text-sm font-bold text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={actionLoading || !regenPassword || regenCode.length !== 6}
                      className="px-5 py-2.5 bg-primary text-white rounded-xl font-bold text-sm shadow-md shadow-primary/20 disabled:opacity-50 hover:brightness-105 transition-all flex items-center gap-2 cursor-pointer"
                    >
                      {actionLoading ? <Loader2 className="animate-spin" size={16} /> : null}
                      Generate New Codes
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-4">
                  <h3 className="font-heading text-lg font-bold text-slate-900">
                    New Recovery Codes Generated
                  </h3>
                  <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-3">
                    <AlertTriangle className="text-amber-600 shrink-0 mt-0.5" size={20} />
                    <p className="text-xs text-amber-800">
                      Save these new recovery codes immediately. Your previous recovery codes have been revoked and will no longer work.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3 p-4 bg-slate-50 border border-slate-200 rounded-xl select-all font-mono text-sm font-bold text-slate-800 text-center">
                    {newRegenCodes.map((code, idx) => (
                      <div key={idx} className="p-2.5 bg-white border border-slate-200 rounded-lg shadow-sm tracking-wider">
                        {code}
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-2">
                    <button
                      type="button"
                      onClick={() => copyToClipboard(newRegenCodes.join('\n'), 'regen-copy')}
                      className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-sm transition-colors cursor-pointer"
                    >
                      {copiedKey === 'regen-copy' ? <Check size={16} className="text-green-600" /> : <Copy size={16} />}
                      {copiedKey === 'regen-copy' ? 'Codes Copied!' : 'Copy All Codes'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveAction('none');
                        setNewRegenCodes(null);
                        setRegenPassword('');
                        setRegenCode('');
                      }}
                      className="w-full sm:w-auto px-6 py-2.5 bg-primary text-white rounded-xl font-bold text-sm shadow-md shadow-primary/20 hover:brightness-105 transition-all cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Disable 2FA Form */}
          {activeAction === 'disable' && (
            <form onSubmit={handleDisableTotp} className="pt-4 border-t border-slate-100 space-y-4">
              <h3 className="font-heading text-lg font-bold text-red-600">
                Disable Two-Factor Authentication
              </h3>
              <p className="text-sm text-slate-500">
                To disable two-factor authentication, enter your admin password and either a 6-digit code from your authenticator app or a single-use recovery code.
              </p>

              {error && (
                <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
                  {error}
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block text-xs font-bold uppercase text-slate-500">
                  Admin Password
                  <input
                    type="password"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    placeholder="••••••••"
                    required
                    className="w-full mt-1.5 p-3 border border-slate-200 rounded-xl text-slate-900 outline-none focus:ring-2 focus:ring-red-500/20 font-mono"
                  />
                </label>

                <label className="block text-xs font-bold uppercase text-slate-500">
                  Authenticator Code or Recovery Code
                  <input
                    type="text"
                    placeholder="123456 or XXXX-XXXX..."
                    value={disableCode}
                    onChange={(e) => setDisableCode(e.target.value)}
                    required
                    className="w-full mt-1.5 p-3 border border-slate-200 rounded-xl text-slate-900 outline-none focus:ring-2 focus:ring-red-500/20 font-mono text-center"
                  />
                </label>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveAction('none');
                    setError('');
                  }}
                  className="px-4 py-2.5 text-sm font-bold text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={actionLoading || !disablePassword || !disableCode}
                  className="px-5 py-2.5 bg-red-600 text-white rounded-xl font-bold text-sm shadow-md shadow-red-600/20 disabled:opacity-50 hover:bg-red-700 transition-all flex items-center gap-2 cursor-pointer"
                >
                  {actionLoading ? <Loader2 className="animate-spin" size={16} /> : null}
                  Disable 2FA
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
