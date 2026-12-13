'use client';

import { useState, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { login } from '@/app/actions/authActions';
import { verifyAdminSecondFactor } from '@/app/actions/totpActions';
import { getPublicLicenseState } from '@/app/actions/licenseActions';
import RenewalCard from '@/components/admin/RenewalCard';
import { motion } from 'framer-motion';
import { Lock, Loader2, ArrowRight, Pizza, Eye, EyeOff, ShieldCheck, KeyRound, ArrowLeft } from 'lucide-react';
import { restaurant } from '../../../../config/restaurant';

/**
 * Keep the tenant segment in auth redirects. The browser path is
 * `/<slug>/admin/login`, so the post-login destination must be
 * `/<slug>/admin/orders` — a root-relative `/admin/orders` would drop the
 * tenant under the rewrite model.
 */
function tenantAdminPath(pathname: string | null, target: string): string {
  const first = (pathname ?? '').split('/').filter(Boolean)[0];
  if (first && first !== 'admin') return `/${first}${target}`;
  return target;
}

export default function AdminLoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [locked, setLocked] = useState<boolean | null>(null);

  // 2FA state
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [twoFactorMode, setTwoFactorMode] = useState<'totp' | 'recovery'>('totp');
  const [twoFactorCode, setTwoFactorCode] = useState('');

  const router = useRouter();
  const pathname = usePathname();
  const ordersPath = tenantAdminPath(pathname, '/admin/orders');

  useEffect(() => {
    getPublicLicenseState().then(s => setLocked(s.locked)).catch(() => setLocked(false));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const result = await login(email, password);
      if (result.success) {
        if (result.data?.requiresTotp && result.data.challengeToken) {
          setChallengeToken(result.data.challengeToken);
          setTwoFactorCode('');
          setTwoFactorMode('totp');
          setLoading(false);
          return;
        }
        router.push(ordersPath);
      } else {
        setError(result.error || 'Login failed');
        setLoading(false);
      }
    } catch (err) {
      console.error('Admin login error:', err);
      setError(err instanceof Error ? err.message : 'A connection or server error occurred. Please try again.');
      setLoading(false);
    }
  };

  const handleTwoFactorSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challengeToken) return;

    setLoading(true);
    setError('');

    try {
      const result = await verifyAdminSecondFactor(challengeToken, twoFactorCode);
      if (result.success) {
        router.push(ordersPath);
      } else {
        setError(result.error || 'Verification failed');
        setLoading(false);
      }
    } catch (err) {
      console.error('2FA verification error:', err);
      setError(err instanceof Error ? err.message : 'Verification failed. Please try again.');
      setLoading(false);
    }
  };

  const handleRestartLogin = () => {
    setChallengeToken(null);
    setTwoFactorCode('');
    setError('');
    setTwoFactorMode('totp');
  };

  const inputType = showPassword ? 'text' : 'password';

  return (
    <div className="min-h-screen bg-[#0A0A0A] flex flex-col items-center justify-center p-6 selection:bg-primary/30">
      {/* Dynamic Background Effect */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] rounded-full bg-primary/10 blur-[120px]" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] rounded-full bg-primary/5 blur-[120px]" />
      </div>

      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md z-10"
      >
        <div className="text-center mb-10">
          <motion.div
            initial={{ scale: 0.8 }}
            animate={{ scale: 1 }}
            className="w-20 h-20 bg-primary/10 border border-primary/20 rounded-3xl flex items-center justify-center mx-auto mb-6 shadow-2xl shadow-primary/20"
          >
            <Pizza className="text-primary" size={40} strokeWidth={1.5} />
          </motion.div>
          <h1 className="font-heading text-4xl font-bold text-white tracking-tighter mb-2">
            Resto<span className="text-primary italic">Admin</span>
          </h1>
          <p className="text-gray-500 font-medium tracking-wide">
            {challengeToken ? 'Verify your identity to proceed.' : 'Sign in with your account for this restaurant.'}
          </p>
        </div>

        {locked === true ? (
          <RenewalCard
            upiId={process.env.NEXT_PUBLIC_RENEWAL_UPI || ''}
            platformWhatsApp={process.env.NEXT_PUBLIC_PLATFORM_WHATSAPP || ''}
          />
        ) : challengeToken ? (
          /* Step 2: 2FA Verification */
          <div className="bg-white/[0.03] backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] shadow-2xl">
            {twoFactorMode === 'totp' ? (
              <form onSubmit={handleTwoFactorSubmit} className="space-y-6">
                <div className="text-center">
                  <h2 className="font-heading text-2xl font-bold text-white tracking-tight mb-1">
                    Two-Factor Authentication
                  </h2>
                  <p className="text-gray-400 text-xs">
                    Enter the 6-digit code from your authenticator app.
                  </p>
                </div>

                <div className="space-y-2">
                  <label htmlFor="totp-code" className="block text-[10px] font-black uppercase tracking-[0.2em] text-gray-500 ml-1">
                    Authentication Code
                  </label>
                  <div className="relative group">
                    <ShieldCheck className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-primary transition-colors" size={20} />
                    <input
                      id="totp-code"
                      name="totp"
                      autoFocus
                      autoComplete="one-time-code"
                      inputMode="numeric"
                      maxLength={6}
                      placeholder="123456"
                      value={twoFactorCode}
                      onChange={(e) => setTwoFactorCode(e.target.value)}
                      className="w-full pl-12 pr-4 py-4 bg-white/[0.02] border border-white/5 rounded-2xl text-white placeholder:text-gray-700 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary/50 transition-all font-mono text-xl tracking-widest text-center"
                      required
                    />
                  </div>
                </div>

                {error && (
                  <motion.p
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    role="alert"
                    className="text-red-500 text-sm font-bold bg-red-500/10 p-3 rounded-xl border border-red-500/20"
                  >
                    {error}
                  </motion.p>
                )}

                <motion.button
                  whileTap={{ scale: 0.98 }}
                  disabled={loading}
                  type="submit"
                  className="w-full py-4 bg-primary text-white rounded-2xl font-black text-lg shadow-xl shadow-primary/20 flex items-center justify-center gap-3 disabled:opacity-50 transition-all hover:brightness-110 active:brightness-90 cursor-pointer"
                >
                  {loading ? (
                    <Loader2 className="animate-spin" size={24} />
                  ) : (
                    <>
                      Verify &amp; Enter
                      <ArrowRight size={20} />
                    </>
                  )}
                </motion.button>

                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setTwoFactorMode('recovery');
                      setTwoFactorCode('');
                      setError('');
                    }}
                    className="text-sm text-gray-400 hover:text-white transition-colors cursor-pointer"
                  >
                    Use a recovery code instead
                  </button>
                </div>

                <div className="pt-2 border-t border-white/5 text-center">
                  <button
                    type="button"
                    onClick={handleRestartLogin}
                    className="inline-flex items-center gap-2 text-xs font-bold text-gray-500 hover:text-white uppercase tracking-wider transition-colors cursor-pointer"
                  >
                    <ArrowLeft size={14} />
                    Back to Login
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleTwoFactorSubmit} className="space-y-6">
                <div className="text-center">
                  <h2 className="font-heading text-2xl font-bold text-white tracking-tight mb-1">
                    Recovery Code
                  </h2>
                  <p className="text-gray-400 text-xs">
                    Enter one of your single-use recovery codes.
                  </p>
                </div>

                <div className="space-y-2">
                  <label htmlFor="recovery-code" className="block text-[10px] font-black uppercase tracking-[0.2em] text-gray-500 ml-1">
                    Single-Use Recovery Code
                  </label>
                  <div className="relative group">
                    <KeyRound className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-primary transition-colors" size={20} />
                    <input
                      id="recovery-code"
                      name="recoveryCode"
                      autoFocus
                      autoComplete="off"
                      placeholder="XXXX-XXXX-XXXX-XXXX"
                      value={twoFactorCode}
                      onChange={(e) => setTwoFactorCode(e.target.value)}
                      className="w-full pl-12 pr-4 py-4 bg-white/[0.02] border border-white/5 rounded-2xl text-white placeholder:text-gray-700 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary/50 transition-all font-mono text-sm tracking-wider text-center"
                      required
                    />
                  </div>
                </div>

                {error && (
                  <motion.p
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    role="alert"
                    className="text-red-500 text-sm font-bold bg-red-500/10 p-3 rounded-xl border border-red-500/20"
                  >
                    {error}
                  </motion.p>
                )}

                <motion.button
                  whileTap={{ scale: 0.98 }}
                  disabled={loading}
                  type="submit"
                  className="w-full py-4 bg-primary text-white rounded-2xl font-black text-lg shadow-xl shadow-primary/20 flex items-center justify-center gap-3 disabled:opacity-50 transition-all hover:brightness-110 active:brightness-90 cursor-pointer"
                >
                  {loading ? (
                    <Loader2 className="animate-spin" size={24} />
                  ) : (
                    <>
                      Verify Recovery Code
                      <ArrowRight size={20} />
                    </>
                  )}
                </motion.button>

                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setTwoFactorMode('totp');
                      setTwoFactorCode('');
                      setError('');
                    }}
                    className="text-sm text-gray-400 hover:text-white transition-colors cursor-pointer"
                  >
                    Use authenticator app instead
                  </button>
                </div>

                <div className="pt-2 border-t border-white/5 text-center">
                  <button
                    type="button"
                    onClick={handleRestartLogin}
                    className="inline-flex items-center gap-2 text-xs font-bold text-gray-500 hover:text-white uppercase tracking-wider transition-colors cursor-pointer"
                  >
                    <ArrowLeft size={14} />
                    Back to Login
                  </button>
                </div>
              </form>
            )}
          </div>
        ) : (
          /* Step 1: Password entry */
          <div className="bg-white/[0.03] backdrop-blur-2xl border border-white/10 p-8 rounded-[2.5rem] shadow-2xl">
            <form onSubmit={handleSubmit} className="space-y-6">
              <div className="space-y-2">
                <label htmlFor="admin-email" className="block text-[10px] font-black uppercase tracking-[0.2em] text-gray-500 ml-1">
                  Email
                </label>
                <input
                  id="admin-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  autoFocus
                  aria-label="Email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="owner@restaurant.com"
                  className="w-full px-4 py-4 bg-white/[0.02] border border-white/5 rounded-2xl text-white placeholder:text-gray-700 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary/50 transition-all"
                  required
                />
              </div>
              <div className="space-y-2">
                <label htmlFor="admin-password" className="block text-[10px] font-black uppercase tracking-[0.2em] text-gray-500 ml-1">
                  Password
                </label>
                <div className="relative group">
                  <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 group-focus-within:text-primary transition-colors" size={20} />
                  <input
                    id="admin-password"
                    name="password"
                    autoComplete="current-password"
                    aria-label="Password"
                    type={inputType}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-12 pr-12 py-4 bg-white/[0.02] border border-white/5 rounded-2xl text-white placeholder:text-gray-700 outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary/50 transition-all font-mono"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    disabled={loading}
                    className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition-colors cursor-pointer disabled:opacity-50 focus:outline-none"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                  </button>
                </div>
              </div>

              {error && (
                <motion.p
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  role="alert"
                  className="text-red-500 text-sm font-bold bg-red-500/10 p-3 rounded-xl border border-red-500/20"
                >
                  {error}
                </motion.p>
              )}

              <motion.button
                whileTap={{ scale: 0.98 }}
                disabled={loading}
                type="submit"
                className="w-full py-4 bg-primary text-white rounded-2xl font-black text-lg shadow-xl shadow-primary/20 flex items-center justify-center gap-3 disabled:opacity-50 transition-all hover:brightness-110 active:brightness-90 cursor-pointer"
              >
                {loading ? (
                  <Loader2 className="animate-spin" size={24} />
                ) : (
                  <>
                    Unlock Dashboard
                    <ArrowRight size={20} />
                  </>
                )}
              </motion.button>
            </form>
          </div>
        )}

        <p className="text-center mt-12 text-gray-600 text-xs font-bold tracking-widest uppercase opacity-40">
          {`${restaurant.name} Secure Protocol`}
        </p>
      </motion.div>
    </div>
  );
}
