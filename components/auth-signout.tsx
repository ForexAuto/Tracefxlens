'use client';

import { useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { LogOut } from 'lucide-react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { createClient } from '@/lib/supabase/client';

export function AuthSignOut({ prominent = false }: { prominent?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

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
    <>
    <button
      type="button"
      onClick={() => setConfirmOpen(true)}
      disabled={loading}
      className={prominent
        ? "flex min-h-[52px] w-full items-center gap-3 rounded-xl border border-rose-500/45 bg-rose-500/10 px-4 py-3 text-left text-sm font-semibold text-rose-100 shadow-sm shadow-rose-950/20 transition hover:border-rose-400/70 hover:bg-rose-500/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:opacity-50"
        : "inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-700/70 px-3 py-1.5 text-xs font-medium text-slate-400 transition hover:border-rose-400/40 hover:bg-rose-400/[0.06] hover:text-rose-200 disabled:opacity-50"}
    >
      <LogOut className={prominent ? "h-4 w-4 text-rose-300" : "h-3.5 w-3.5"} />
      Sign out
    </button>
      <ConfirmDialog
        open={confirmOpen}
        title="Sign out of TraceFX Lens?"
        description="You will need to sign in again to access your workspace."
        confirmLabel="Sign out"
        cancelLabel="Stay signed in"
        variant="danger"
        isLoading={loading}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void signOut()}
      />
    </>
  );
}
