'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowDownRight, ArrowUpRight, BookOpen, ChevronRight, Clock3 } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';

type JournalRecord = { id: string; sourceSignalId: string; pair: string; signalType: 'BUY' | 'SELL'; timeframe: string; modelRoute: 'PR' | 'FB' | null; payload: Record<string, any>; status: string; createdAt: string };
function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Recently logged' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function TraceJournalWorkspace() {
  const [records, setRecords] = useState<JournalRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch('/api/trace-journal', { cache: 'no-store' }).then(async (res) => {
      const json = await res.json(); if (!res.ok) throw new Error(json.error || 'Unable to load journal.'); setRecords(json.records || []);
    }).catch((err) => setError(err instanceof Error ? err.message : 'Unable to load journal.')).finally(() => setLoading(false));
  }, []);

  return <div className="min-h-screen flex flex-col">
    <AppHeaderWithSidebar activeRoute="trace-journal" />
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-14 pt-5 sm:px-6 sm:pt-8 lg:px-8">
      <div className="mb-6 flex items-end justify-between gap-3"><div><p className="text-xs font-medium text-slate-400">Your executed setups · Personal trade log</p><h1 className="mt-1 font-[family-name:var(--font-display)] text-2xl font-bold tracking-tight text-white sm:text-3xl">Trace Journal</h1><p className="mt-1 text-sm text-slate-400">Only signals you explicitly log appear here.</p></div><div className="hidden h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-800 bg-[#111726] text-sky-400 sm:flex"><BookOpen className="h-5 w-5" /></div></div>
      {loading ? <div className="grid gap-3 sm:grid-cols-2">{[0,1].map((n) => <div key={n} className="h-44 animate-pulse rounded-2xl border border-slate-800 bg-[#111726]" />)}</div> : error ? <div className="rounded-2xl border border-rose-500/25 bg-rose-500/5 p-5 text-sm text-rose-300">{error}</div> : records.length === 0 ? <div className="rounded-2xl border border-slate-800 bg-[#111726] px-6 py-14 text-center"><div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-[#0B101B] text-sky-400"><BookOpen className="h-5 w-5" /></div><h2 className="mt-4 text-lg font-semibold text-white">Your journal starts with a trade</h2><p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-400">Open Signal History and press Log Trade on a BUY or SELL signal. It will appear here immediately.</p><Link href="/history" className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 text-sm font-semibold text-slate-950 hover:bg-sky-400">Go to Signal History <ChevronRight className="h-4 w-4" /></Link></div> : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:gap-4">
        {records.map((r) => { const Icon = r.signalType === 'BUY' ? ArrowUpRight : ArrowDownRight; const tone = r.signalType === 'BUY' ? 'text-emerald-300 border-emerald-500/25 bg-emerald-500/10' : 'text-rose-300 border-rose-500/25 bg-rose-500/10'; return <Link key={r.id} href={`/trace-journal/${r.id}`} className="group rounded-2xl border border-slate-800/90 bg-[#111726] p-4 transition-colors hover:border-sky-500/40 sm:p-5">
          <div className="flex items-start justify-between gap-3"><div className="flex min-w-0 items-center gap-3"><div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${tone}`}><Icon className="h-5 w-5" /></div><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="font-[family-name:var(--font-mono)] text-base font-bold text-white">{r.pair}</h2><span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${tone}`}>{r.signalType}</span></div><p className="mt-1 text-xs text-slate-400">{r.timeframe} timeframe{r.modelRoute ? ` · ${r.modelRoute}` : ''}</p></div></div><span className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold ${r.status === 'WON' ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : r.status === 'LOST' ? 'border-rose-500/30 bg-rose-500/10 text-rose-300' : r.status === 'CLOSED' ? 'border-slate-600 bg-slate-700/30 text-slate-300' : 'border-sky-500/25 bg-sky-500/10 text-sky-300'}`}>{r.status}</span></div>
          <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-800/80 pt-3"><div><p className="text-[11px] text-slate-500">Signal entry</p><p className="mt-1 font-[family-name:var(--font-mono)] text-sm text-white">{r.payload.entryPrice || '—'}</p></div><div><p className="text-[11px] text-slate-500">Stop loss</p><p className="mt-1 font-[family-name:var(--font-mono)] text-sm text-rose-300">{r.payload.stopLoss || '—'}</p></div></div>
          <div className="mt-3 flex items-center justify-between text-[11px] text-slate-500"><span className="inline-flex items-center gap-1"><Clock3 className="h-3 w-3" />Logged {dateLabel(r.createdAt)}</span><ChevronRight className="h-4 w-4 text-slate-600 transition-transform group-hover:translate-x-0.5 group-hover:text-sky-400" /></div>
        </Link>; })}
      </div>}
    </main>
  </div>;
}
