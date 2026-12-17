'use client';

import { FormEvent, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Eye, EyeOff, LockKeyhole, ShieldCheck } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

export function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setLoading(true);

    try {
      const supabase = createClient();
      const { data, error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (signInError || !data.user) {
        setError('The email or password is incorrect. Please try again.');
        return;
      }

      const ownerId = process.env.NEXT_PUBLIC_TRACEFX_OWNER_ID;
      if (!ownerId || data.user.id !== ownerId) {
        await supabase.auth.signOut();
        setError('This account is not authorized to access TraceFX Lens.');
        return;
      }

      const requestedNext = searchParams.get('next') || '/';
      const safeNext = requestedNext.startsWith('/') && !requestedNext.startsWith('//')
        ? requestedNext
        : '/';
      router.replace(safeNext);
      router.refresh();
    } catch {
      setError('Unable to sign in right now. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  const queryError = searchParams.get('error');
  const banner = queryError === 'not-authorized'
    ? 'This account is not authorized to access this private workspace.'
    : queryError === 'configuration'
      ? 'Authentication is not configured yet. Please try again shortly.'
      : '';

  return (
    <main className="relative flex min-h-[78vh] items-center justify-center overflow-hidden px-4 py-12">
      <div className="pointer-events-none absolute left-1/2 top-1/2 h-[30rem] w-[30rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-cyan-500/[0.07] blur-3xl" />
      <section className="relative w-full max-w-md rounded-2xl border border-slate-700/70 bg-[#0E1422]/95 p-6 shadow-[0_24px_80px_rgba(0,0,0,0.38)] backdrop-blur sm:p-8">
        <div className="mb-7 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-cyan-400/25 bg-cyan-400/[0.08] text-cyan-300">
            <LockKeyhole className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xl font-bold tracking-tight text-white">TraceFX <span className="text-cyan-300">Lens</span></p>
            <p className="mt-0.5 text-xs text-slate-400">Private trading workspace</p>
          </div>
        </div>

        <div className="mb-6">
          <div className="mb-2 flex items-center gap-2 text-cyan-300">
            <ShieldCheck className="h-4 w-4" />
            <span className="text-[11px] font-semibold uppercase tracking-[0.18em]">Secure sign in</span>
          </div>
          <h1 className="text-2xl font-bold text-white">Welcome back</h1>
          <p className="mt-2 text-sm leading-6 text-slate-400">
            Sign in to continue to your personal TraceFX Lens workspace.
          </p>
        </div>

        {(banner || error) && (
          <div role="alert" className="mb-5 rounded-xl border border-rose-400/25 bg-rose-400/[0.08] px-3.5 py-3 text-sm text-rose-200">
            {error || banner}
          </div>
        )}

        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="tracefx-email" className="text-xs font-semibold text-slate-300">Email address</label>
            <input
              id="tracefx-email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              className="h-12 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 text-sm text-white outline-none transition placeholder:text-slate-600 focus:border-cyan-400/60 focus:ring-2 focus:ring-cyan-400/10"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="tracefx-password" className="text-xs font-semibold text-slate-300">Password</label>
            <div className="relative">
              <input
                id="tracefx-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Enter your password"
                className="h-12 w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 pr-12 text-sm text-white outline-none transition placeholder:text-slate-600 focus:border-cyan-400/60 focus:ring-2 focus:ring-cyan-400/10"
              />
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-slate-400 hover:text-white"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading || !email.trim() || !password}
            className="mt-2 flex h-12 w-full items-center justify-center rounded-xl bg-cyan-400 px-4 text-sm font-bold text-slate-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-55"
          >
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        <p className="mt-6 border-t border-slate-800 pt-5 text-center text-xs leading-5 text-slate-500">
          Access is restricted to the authorized account. Public registration is disabled.
        </p>
      </section>
    </main>
  );
}
