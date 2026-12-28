'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDownRight, ArrowUpRight, BookOpen, ChevronRight, Clock3, Download, Trash2 } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { deleteCachedJournalRecord, loadCachedJournalRecords, saveCachedJournalRecords, type TraceJournalRecord } from '@/lib/trace-journal-storage';
import { resolveOrderTypeDisplay } from '@/lib/trading-data';


function csvCell(value: unknown): string {
  const text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\\r\\n');
  const blob = new Blob(['\\uFEFF', csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

type JournalRecord = TraceJournalRecord;
function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Recently logged' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function recommendedTarget(payload: Record<string, any> | null | undefined): string {
  if (!payload || typeof payload !== 'object') return '—';

  const raw = String(
    payload.preferredTakeProfit ??
    payload.preferred_take_profit ??
    payload.recommendedTakeProfit ??
    ''
  ).trim().toUpperCase();

  // Accept the model's numeric selector (1/2/3) and common stored labels
  // such as "TP2", "TP 2", or "Take Profit 2".
  const match = /^(?:(?:TAKE\\s*PROFIT|TP)\\s*)?([123])$/.exec(raw);
  if (match) {
    const targetNumber = match[1];
    const price =
      payload[`takeProfit${targetNumber}`] ??
      payload[`take_profit_${targetNumber}`] ??
      payload[`tp${targetNumber}`];
    return price == null || String(price).trim() === ''
      ? `TP${targetNumber}`
      : `TP${targetNumber} · ${price}`;
  }

  // Some older records may have persisted the selected target price itself.
  const explicitPrice =
    payload.preferredTakeProfitPrice ??
    payload.preferred_take_profit_price ??
    payload.recommendedTakeProfitPrice;
  if (explicitPrice != null && String(explicitPrice).trim()) {
    return String(explicitPrice).trim();
  }

  return '—';
}

export function TraceJournalWorkspace() {
  const [records, setRecords] = useState<JournalRecord[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 25;
  const totalPages = Math.max(1, Math.ceil(records.length / pageSize));
  const paginatedRecords = records.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => {
    setCurrentPage((page) => Math.min(page, totalPages));
  }, [totalPages]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<JournalRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Use the local journal snapshot immediately, regardless of its age.
      const cached = await loadCachedJournalRecords();
      if (cancelled) return;
      if (cached.length) {
        setRecords(cached);
        setLoading(false);
      }

      // Always revalidate quietly in the background; stale data remains visible
      // while the server is contacted and is retained if the request fails.
      try {
        const response = await fetch('/api/trace-journal', { cache: 'no-store' });
        const json = await response.json();
        if (!response.ok) throw new Error(json.error || 'Unable to refresh journal.');
        const fresh = Array.isArray(json.records) ? json.records as JournalRecord[] : [];
        await saveCachedJournalRecords(fresh);
        const reconciled = await loadCachedJournalRecords();
        if (!cancelled) { setRecords(reconciled); setCurrentPage(1); setError(''); }
      } catch (err) {
        if (!cancelled && !cached.length) {
          setError(err instanceof Error ? err.message : 'Unable to load journal.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const stats = useMemo(() => {
    const won = records.filter((record) => record.status === 'WON').length;
    const lost = records.filter((record) => record.status === 'LOST').length;
    const decided = won + lost;
    return { won, lost, decided, rate: decided > 0 ? Math.round((won / decided) * 100) : null };
  }, [records]);

  useEffect(() => {
    if (!deleteTarget || isDeleting) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDeleteTarget(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [deleteTarget, isDeleting]);


  function handleExportData() {
    if (!records.length) return;
    downloadCsv(
      `tracefx-trace-journal-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        'Journal ID', 'Public ID', 'Journal Number', 'Source Signal ID', 'Logged At',
        'Pair', 'Timeframe', 'Signal', 'Order Type', 'Model Route', 'Status',
        'Confidence %', 'Entry Price', 'Actual Fill Price', 'Stop Loss', 'TP1', 'TP2',
        'TP3', 'Recommended TP', 'Risk Reward', 'Trading Session', 'Payload JSON'
      ],
      records.map((record) => {
        const payload = { ...(record.payload || {}) };
        delete payload.chartImageUrl;
        return [
          record.id, record.publicId, record.journalNumber, record.sourceSignalId,
          record.createdAt, record.pair, record.timeframe, record.signalType,
          payload.orderType, record.modelRoute, record.status, payload.signalConfidence,
          payload.entryPrice, payload.orderFill?.fillPrice, payload.stopLoss,
          payload.takeProfit1, payload.takeProfit2, payload.takeProfit3,
          recommendedTarget(record.payload), payload.riskRewardRatio,
          payload.tradingSession?.headline, payload
        ];
      })
    );
  }

  async function confirmDelete() {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    setDeleteError('');
    try {
      const response = await fetch('/api/trace-journal', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: deleteTarget.id }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || 'Unable to delete journal trade.');
      await deleteCachedJournalRecord(deleteTarget.id);
      setRecords((current) => current.filter((record) => record.id !== deleteTarget.id));
      setCurrentPage((page) => Math.min(page, Math.max(1, Math.ceil((records.length - 1) / pageSize))));
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete journal trade.');
    } finally {
      setIsDeleting(false);
    }
  }

  return <div className="min-h-screen flex flex-col">
    <AppHeaderWithSidebar activeRoute="trace-journal" />
    <main className="w-full flex-1 px-4 pb-14 pt-5 sm:px-6 sm:pt-8 lg:px-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><h1 className="font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl">Trace Journal</h1>{records.length > 0 && <button type="button" onClick={handleExportData} className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-slate-800 bg-[#0D1320] px-3.5 text-xs font-semibold text-slate-200 transition-colors hover:border-sky-500/40 hover:text-white"><Download className="h-4 w-4 text-sky-400" />Export Data</button>}</div>

      {!loading && !error && records.length > 0 && <section aria-label="Signal win rate summary" className="mb-6 border-b border-slate-800/70 bg-transparent pb-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><p className="text-xs font-medium text-slate-400">Signal performance</p><h2 className="mt-1 text-sm font-semibold text-white">Journal win rate</h2></div>
          <div className="text-right"><p className="font-[family-name:var(--font-mono)] text-2xl font-bold tabular-nums text-white">{stats.rate === null ? '—' : `${stats.rate}%`}</p><p className="text-[11px] text-slate-500">{stats.decided} decided {stats.decided === 1 ? 'trade' : 'trades'}</p></div>
        </div>
        <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${stats.rate ?? 0}%` }} /></div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs"><span className="font-medium text-emerald-300">{stats.won} Won</span><span className="font-medium text-rose-300">{stats.lost} Lost</span><span className="text-slate-500">Based on WON and LOST trades only · OPEN/CLOSED excluded</span></div>
      </section>}

      {loading ? <div className="grid gap-3 sm:grid-cols-2">{[0,1].map((n) => <div key={n} className="h-44 animate-pulse rounded-2xl border border-slate-800 bg-[#111726]" />)}</div> : error ? <div className="rounded-2xl border border-rose-500/25 bg-rose-500/5 p-5 text-sm text-rose-300">{error}</div> : records.length === 0 ? <div className="rounded-2xl border border-slate-800 bg-[#111726] px-6 py-14 text-center"><div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-[#0B101B] text-sky-400"><BookOpen className="h-5 w-5" /></div><h2 className="mt-4 text-lg font-semibold text-white">Your journal starts with a trade</h2><p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-400">Open Signal History and press Log Trade on a BUY or SELL signal. It will appear here immediately.</p><Link href="/history" className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 text-sm font-semibold text-slate-950 hover:bg-sky-400">Go to Signal History <ChevronRight className="h-4 w-4" /></Link></div> : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:gap-4">
        {paginatedRecords.map((r) => { const Icon = r.signalType === 'BUY' ? ArrowUpRight : ArrowDownRight; const tone = r.signalType === 'BUY' ? 'text-emerald-300 border-emerald-500/25 bg-emerald-500/10' : 'text-rose-300 border-rose-500/25 bg-rose-500/10'; const orderDisplay = resolveOrderTypeDisplay(r.signalType, r.payload?.orderType, r.payload?.executionCategory); const executionLabel = orderDisplay.orderType === 'MARKET' ? `${r.signalType} MARKET` : orderDisplay.label; return <article key={r.id} className="group rounded-none border-0 border-b border-slate-800/70 bg-transparent py-5 transition-colors hover:bg-white/[0.015]">
          <div className="flex items-start justify-between gap-3"><div className="flex min-w-0 flex-1 items-center gap-3"><div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${tone}`}><Icon className="h-5 w-5" /></div><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="font-[family-name:var(--font-mono)] text-base font-bold text-white">{r.pair}</h2><span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${tone}`}>{executionLabel}</span></div><p className="mt-1 text-xs text-slate-400">{r.timeframe} timeframe</p>{typeof r.payload?.signalConfidence === 'number' && Number.isFinite(r.payload.signalConfidence) && <p className={`mt-1 font-[family-name:var(--font-mono)] text-xs font-semibold tabular-nums ${r.payload.signalConfidence >= 80 ? 'text-emerald-400' : r.payload.signalConfidence >= 65 ? 'text-sky-400' : 'text-amber-400'}`}>Confidence {Math.round(r.payload.signalConfidence)}%</p>}</div></div><div className="flex shrink-0 items-center gap-2"><span className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold ${r.status === 'WON' ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : r.status === 'LOST' ? 'border-rose-500/30 bg-rose-500/10 text-rose-300' : r.status === 'PENDING' ? 'border-amber-500/30 bg-amber-500/10 text-amber-300' : r.status === 'CLOSED' || r.status === 'CANCELLED' || r.status === 'EXPIRED' ? 'border-slate-600 bg-slate-700/30 text-slate-300' : 'border-sky-500/25 bg-sky-500/10 text-sky-300'}`}>{r.status}</span><button type="button" onClick={() => { setDeleteError(''); setDeleteTarget(r); }} aria-label={`Delete ${r.pair} journal trade`} className="flex h-9 w-9 items-center justify-center rounded-lg border border-rose-500/35 bg-rose-500/10 text-rose-300 transition-colors hover:border-rose-500/55 hover:bg-rose-500/20 hover:text-rose-200"><Trash2 className="h-4 w-4" /></button></div></div>
          <div>
            <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-800/80 pt-3 sm:grid-cols-3"><div><p className="text-[11px] text-slate-500">{r.payload?.orderFill?.fillPrice ? 'Actual fill' : orderDisplay.isPending ? 'Planned entry' : 'Market entry'}</p><p className="mt-1 font-[family-name:var(--font-mono)] text-sm text-white">{(r.status !== 'PENDING' && r.payload?.orderFill?.fillPrice) || r.payload.entryPrice || '—'}</p></div><div><p className="text-[11px] text-slate-500">Stop loss</p><div className="mt-1 flex min-h-6 items-center justify-between gap-2"><p className="min-w-0 font-[family-name:var(--font-mono)] text-sm text-rose-300">{r.payload.stopLoss || '—'}</p>{r.modelRoute && r.modelRoute !== 'UNRECORDED' && <span title={(r.modelRoute === 'GS' || r.modelRoute === 'GA') ? (r.modelRoute === 'GA' ? 'GPT 6.3 Astra' : 'GPT 6.1 Sol') : r.modelRoute === 'HY' ? 'Retired model (legacy signal)' : r.modelRoute === 'GM' ? 'Gemma 4 26B A4B via Cloudflare Workers AI' : r.modelRoute === 'QW' ? 'Qwen 3.8 27B via Cloudflare Workers AI' : r.modelRoute === 'QM' ? 'Qwen3.8 Max via xKiro' : r.modelRoute === 'NV1' || r.modelRoute === 'NV2' ? 'Retired model (legacy signal)' : 'Fallback model (Gemini)'} aria-label={`Model ${r.modelRoute}`} className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[9px] font-extrabold tracking-tight ${(r.modelRoute === 'GS' || r.modelRoute === 'GA') ? 'border-sky-400/50 bg-sky-400/10 text-sky-300' : r.modelRoute === 'QM' ? 'border-emerald-400/50 bg-emerald-400/10 text-emerald-300' : r.modelRoute === 'GM' ? 'border-violet-400/50 bg-violet-400/10 text-violet-300' : r.modelRoute === 'HY' ? 'border-slate-500/50 bg-slate-500/10 text-slate-400' : 'border-amber-400/50 bg-amber-400/10 text-amber-300'}`}>{r.modelRoute}</span>}</div></div><div className="col-span-2 sm:col-span-1"><p className="text-[11px] text-slate-500">Recommended TP</p><p className="mt-1 break-words font-[family-name:var(--font-mono)] text-sm font-semibold text-sky-300">{recommendedTarget(r.payload)}</p></div></div>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-slate-500"><span className="inline-flex items-center gap-1"><Clock3 className="h-3 w-3" />Signal time {dateLabel(r.createdAt)}</span></div>
            <div className="mt-2 flex items-center gap-1.5 text-xs text-slate-400"><span className="font-medium text-sky-400">Session</span><span aria-hidden="true">·</span><span className="text-slate-200">{r.payload.tradingSession?.headline || 'Not recorded for this trade'}</span></div>
            <div className="mt-4 flex items-center justify-end gap-3"><Link href={`/trace-journal/${r.publicId || r.id}`} className="group/view inline-flex min-h-12 min-w-[148px] shrink-0 items-center justify-center gap-2 rounded-xl bg-sky-500 px-5 py-3 text-sm font-bold text-slate-950 shadow-[0_8px_24px_rgba(14,165,233,0.18)] transition-all hover:-translate-y-0.5 hover:bg-sky-400 hover:shadow-[0_10px_28px_rgba(14,165,233,0.28)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0B101B] active:translate-y-0">View Trade <ChevronRight className="h-4 w-4 transition-transform group-hover/view:translate-x-0.5" /></Link></div>
          </div>
        </article>; })}
      </div>}

      {records.length > 0 && <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/70 pt-4">
        <p className="text-xs tabular-nums text-slate-400">Showing {Math.min((currentPage - 1) * pageSize + 1, records.length)}–{Math.min(currentPage * pageSize, records.length)} of {records.length} trades</p>
        <div className="flex items-center gap-2">
          <button type="button" disabled={currentPage <= 1} onClick={() => setCurrentPage((page) => Math.max(1, page - 1))} className="min-h-9 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-300 transition-colors hover:border-sky-500/40 hover:text-white disabled:cursor-not-allowed disabled:opacity-40">Previous</button>
          <span className="min-w-16 text-center text-xs tabular-nums text-slate-400">Page {currentPage} of {totalPages}</span>
          <button type="button" disabled={currentPage >= totalPages} onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))} className="min-h-9 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-300 transition-colors hover:border-sky-500/40 hover:text-white disabled:cursor-not-allowed disabled:opacity-40">Next</button>
        </div>
      </div>}
    </main>

    <AnimatePresence>
      {deleteTarget && <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }} onClick={() => !isDeleting && setDeleteTarget(null)} className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 p-3 backdrop-blur-xs sm:items-center sm:p-6">
        <motion.div role="dialog" aria-modal="true" aria-labelledby="delete-journal-title" initial={{ opacity: 0, y: 20, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 16, scale: 0.98 }} transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }} onClick={(event) => event.stopPropagation()} className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#111726] p-5 shadow-2xl sm:p-6">
          <div className="flex items-start gap-3.5"><div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-500/35 bg-rose-500/10 text-rose-400"><Trash2 className="h-5 w-5" /></div><div className="min-w-0 flex-1"><h2 id="delete-journal-title" className="font-[family-name:var(--font-display)] text-lg font-bold tracking-tight text-white">Delete Journal Trade?</h2><p className="mt-1 text-xs leading-relaxed text-slate-400">This trade will be permanently removed from Trace Journal. The original signal in Signal History will not be deleted. This action cannot be undone.</p></div></div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#0B101B] px-3.5 py-2.5 text-xs"><div className="flex items-center gap-2 text-slate-300"><span className="font-[family-name:var(--font-mono)] font-semibold text-white">{deleteTarget.pair}</span><span aria-hidden="true">·</span><span className="font-[family-name:var(--font-mono)]">{deleteTarget.timeframe}</span><span aria-hidden="true">·</span><span className={`font-semibold ${deleteTarget.signalType === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>{(() => { const order = resolveOrderTypeDisplay(deleteTarget.signalType, deleteTarget.payload?.orderType, deleteTarget.payload?.executionCategory); return order.orderType === 'MARKET' ? `${deleteTarget.signalType} MARKET` : order.label; })()}</span></div><span className="font-semibold text-slate-400">{deleteTarget.status}</span></div>
          {deleteError && <p role="alert" className="mt-3 text-xs text-rose-300">{deleteError}</p>}
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" disabled={isDeleting} onClick={() => setDeleteTarget(null)} className="flex min-h-[44px] items-center justify-center rounded-xl border border-slate-700/90 bg-[#0B101B] px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:text-white disabled:opacity-50">Cancel</button><button type="button" disabled={isDeleting} onClick={() => void confirmDelete()} className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-rose-500 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-rose-400 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" />{isDeleting ? 'Deleting...' : 'Delete Trade'}</button></div>
        </motion.div>
      </motion.div>}
    </AnimatePresence>
  </div>;
}
