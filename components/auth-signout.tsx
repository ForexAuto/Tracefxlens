'use client';

import { useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { LogOut } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

export function AuthSignOut() {
  const pathname = usePathname();
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  if (pathname === '/login' || pathname === '/offline') return null;

  const signOut = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const { error } = await createClient().auth.signOut();
      if (error) throw error;
      if ('caches' in window) {
        const names = await window.caches.keys();
        await Promise.all(
          names.filter((name) => name.startsWith('tracefx-'))
            .map((name) => window.caches.delete(name))
        );
      }
      router.replace('/login');
      router.refresh();
    } catch {
      setLoading(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void signOut()}
      disabled={loading}
      className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-700/70 px-3 py-1.5 text-xs font-medium text-slate-400 transition hover:border-rose-400/40 hover:bg-rose-400/[0.06] hover:text-rose-200 disabled:opacity-50"
    >
      <LogOut className="h-3.5 w-3.5" />
      {loading ? 'Signing out…' : 'Sign out'}
    </button>
  );
}
