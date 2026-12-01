'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowDownRight, ArrowUpRight, Image as ImageIcon, LoaderCircle } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';

type JournalRecord = { id: string; pair: string; signalType: 'BUY' | 'SELL'; timeframe: string; modelRoute: string | null; payload: Record<string, any>; createdAt: string; status: string };
export function TraceJournalTradeDetail({ id }: { id: string }) {
  const [record, setRecord] = useState<JournalRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [savingStatus, setSavingStatus] = useState(false);
  const [statusError, setStatusError] = useState('');
  useEffect(() => {
    fetch(`/api/trace-journal?id=${encodeURIComponent(id)}`, { cache: 'no-store' }).then(async (res) => { const json = await res.json(); if (!res.ok) throw new Error(json.error || 'Trade not found.'); setRecord(json.record); }).catch((err) => setError(err instanceof Error ? err.message : 'Unable to load trade.')).finally(() => setLoading(false));
  }, [id]);
  async function updateStatus(status: 'OPEN' | 'WON' | 'LOST' | 'CLOSED') {
    if (!record || savingStatus || record.status === status) return;
    setSavingStatus(true);
    setStatusError('');
    try {
      const response = await fetch('/api/trace-journal', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: record.id, status }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || 'Unable to update trade status.');
      setRecord(json.record);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to update trade status.');
    } finally {
      setSavingStatus(false);
    }
  }
  const p = record?.payload || {};
  const rows: [string, unknown][] = [['Current market',p.currentMarketPrice],['Entry price',p.entryPrice],['Stop loss',p.stopLoss],['Take Profit 1',p.takeProfit1],['Take Profit 2',p.takeProfit2],['Take Profit 3',p.takeProfit3],['Risk / Reward',p.riskRewardRatio],['Recommended target',p.preferredTakeProfit ? `TP${p.preferredTakeProfit}` : '—']];
  return <div className="min-h-screen flex flex-col"><AppHeaderWithSidebar activeRoute="trace-journal" /><main className="mx-auto w-full max-w-4xl flex-1 px-4 pb-14 pt-4 sm:px-6 sm:pt-7 lg:px-8">
    <Link href="/trace-journal" className="mb-5 inline-flex min-h-10 items-center gap-2 text-sm text-slate-400 hover:text-white"><ArrowLeft className="h-4 w-4" />Back to Trace Journal</Link>
    {loading ? <div className="h-64 animate-pulse rounded-2xl border border-slate-800 bg-[#111726]" /> : error || !record ? <div className="rounded-2xl border border-rose-500/25 bg-rose-500/5 p-5 text-sm text-rose-300">{error || 'Trade not found.'}</div> : <div className="space-y-4">
      <section className="rounded-2xl border border-slate-800/90 bg-[#111726] p-5 sm:p-7"><div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-3"><div className={`flex h-11 w-11 items-center justify-center rounded-xl border ${record.signalType === 'BUY' ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300' : 'border-rose-500/25 bg-rose-500/10 text-rose-300'}`}>{record.signalType === 'BUY' ? <ArrowUpRight className="h-5 w-5" /> : <ArrowDownRight className="h-5 w-5" />}</div><div><p className="font-[family-name:var(--font-mono)] text-xl font-bold text-white">{record.pair}</p><p className="mt-1 text-xs text-slate-400">{record.timeframe} · {record.modelRoute || 'Model not recorded'}</p></div></div><span className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${record.status === 'WON' ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : record.status === 'LOST' ? 'border-rose-500/30 bg-rose-500/10 text-rose-300' : record.status === 'CLOSED' ? 'border-slate-600 bg-slate-700/30 text-slate-300' : 'border-sky-500/25 bg-sky-500/10 text-sky-300'}`}>{record.status === 'OPEN' ? 'OPEN TRADE' : record.status}</span></div><h1 className="mt-6 font-[family-name:var(--font-display)] text-2xl font-bold text-white sm:text-3xl">{record.signalType} Trade</h1><p className="mt-1 text-sm text-slate-400">Logged from Signal History · {new Date(record.createdAt).toLocaleString()}</p></section>
      <section className="rounded-2xl border border-slate-800/90 bg-[#111726] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-sm font-semibold text-white">Trade Status</h2><p className="mt-1 text-xs text-slate-400">Record the actual outcome of this trade here.</p></div>
          {savingStatus && <span className="inline-flex items-center gap-1.5 text-xs text-slate-400"><LoaderCircle className="h-3.5 w-3.5 animate-spin" />Saving</span>}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(['OPEN','WON','LOST','CLOSED'] as const).map((status) => <button key={status} type="button" disabled={savingStatus || record.status === status} onClick={() => void updateStatus(status)} className={`min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors disabled:cursor-default ${record.status === status ? status === 'WON' ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300' : status === 'LOST' ? 'border-rose-500/40 bg-rose-500/15 text-rose-300' : 'border-sky-500/40 bg-sky-500/15 text-sky-300' : 'border-slate-700 bg-[#0B101B] text-slate-400 hover:border-slate-500 hover:text-white'}`}>{status}</button>)}
        </div>
        {statusError && <p role="alert" className="mt-3 text-xs text-rose-300">{statusError}</p>}
      </section>
      <section className="rounded-2xl border border-slate-800/90 bg-[#111726] p-5 sm:p-6"><h2 className="text-sm font-semibold text-white">Original Signal Levels</h2><div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">{rows.map(([label,value]) => <div key={label}><p className="text-[11px] text-slate-500">{label}</p><p className="mt-1 break-words font-[family-name:var(--font-mono)] text-sm font-semibold text-slate-100">{value == null || value === '' ? '—' : String(value)}</p></div>)}</div>{p.preferredTakeProfitReason && <div className="mt-5 border-t border-slate-800 pt-4"><p className="text-[11px] font-semibold uppercase tracking-wide text-sky-400">Why this target?</p><p className="mt-2 text-sm leading-6 text-slate-300">{p.preferredTakeProfitReason}</p></div>}</section>
      {p.confidenceSummary && <section className="rounded-2xl border border-slate-800/90 bg-[#111726] p-5"><h2 className="text-sm font-semibold text-white">Signal Context</h2><p className="mt-2 text-sm leading-6 text-slate-300">{p.confidenceSummary}</p>{p.entryTriggerNote && <p className="mt-3 text-sm leading-6 text-slate-400">{p.entryTriggerNote}</p>}</section>}
      {p.chartImageUrl && <section className="rounded-2xl border border-slate-800/90 bg-[#111726] p-4 sm:p-5"><h2 className="mb-3 inline-flex items-center gap-2 text-sm font-semibold text-white"><ImageIcon className="h-4 w-4 text-sky-400" />Original Chart</h2><img src={p.chartImageUrl} alt={`${record.pair} original analysis chart`} className="h-auto w-full rounded-xl border border-slate-800 object-contain" /></section>}
    </div>}
  </main></div>;
}
