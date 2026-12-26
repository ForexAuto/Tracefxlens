'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeft, ArrowDownRight, ArrowUpRight, ChevronDown, Maximize2, X, LoaderCircle, ShieldAlert, Heart, NotebookPen } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { isJournalCacheFresh, loadCachedJournalRecord, upsertCachedJournalRecord, type TraceJournalRecord } from '@/lib/trace-journal-storage';
import { resolveOrderTypeDisplay } from '@/lib/trading-data';

type JournalRecord = TraceJournalRecord;
export function TraceJournalTradeDetail({ id }: { id: string }) {
  const router = useRouter();
  const [record, setRecord] = useState<JournalRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [savingStatus, setSavingStatus] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [pendingStatus, setPendingStatus] = useState<'OPEN' | 'WON' | 'LOST' | 'CLOSED' | 'CANCELLED' | 'EXPIRED' | null>(null);
  const [emotionalState, setEmotionalState] = useState('');
  const [reflectionNotes, setReflectionNotes] = useState('');
  const [usedLotSize, setUsedLotSize] = useState('');
  const [numberOfPositions, setNumberOfPositions] = useState('1');
  const [realizedAmount, setRealizedAmount] = useState('');
  const [fillPrice, setFillPrice] = useState('');
  const [isChartInspected, setIsChartInspected] = useState(false);
  const [isAnalysisRationaleExpanded, setIsAnalysisRationaleExpanded] = useState(false);
  const analysisRationaleRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const cached = await loadCachedJournalRecord(id);
      if (cancelled) return;
      if (cached) { setRecord(cached); setLoading(false); if (cached.publicId && id !== cached.publicId) router.replace(`/trace-journal/${cached.publicId}`); }
      if (cached && isJournalCacheFresh()) return;
      try {
        const response = await fetch(`/api/trace-journal?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
        const json = await response.json();
        if (!response.ok) throw new Error(json.error || 'Trade not found.');
        await upsertCachedJournalRecord(json.record as JournalRecord);
        if (!cancelled) { setRecord(json.record); setError(''); if (json.record.publicId && id !== json.record.publicId) router.replace(`/trace-journal/${json.record.publicId}`); }
      } catch (err) {
        if (!cancelled && !cached) setError(err instanceof Error ? err.message : 'Unable to load trade.');
      } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [id, router]);
  useEffect(() => {
    if (!isAnalysisRationaleExpanded) return;
    const collapseOnOutsideClick = (event: PointerEvent) => {
      if (analysisRationaleRef.current && !analysisRationaleRef.current.contains(event.target as Node)) setIsAnalysisRationaleExpanded(false);
    };
    document.addEventListener('pointerdown', collapseOnOutsideClick, true);
    return () => {
      document.removeEventListener('pointerdown', collapseOnOutsideClick, true);
    };
  }, [isAnalysisRationaleExpanded]);
  useEffect(() => {
    if (!pendingStatus || savingStatus) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPendingStatus(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pendingStatus, savingStatus]);

  function requestStatusChange(status: 'OPEN' | 'WON' | 'LOST' | 'CLOSED' | 'CANCELLED' | 'EXPIRED') {
    if (!record || savingStatus || record.status === status) return;
    setStatusError('');
    setEmotionalState('');
    setReflectionNotes('');
    setUsedLotSize('');
    setNumberOfPositions('1');
    setRealizedAmount('');
    setFillPrice('');
    setPendingStatus(status);
  }

  async function updateStatus() {
    if (!record || !pendingStatus || savingStatus) return;
    const status = pendingStatus;
    const capturesReflection = record.status === 'OPEN' && ['WON', 'LOST', 'CLOSED'].includes(status);
    const capturesFill = record.status === 'PENDING' && status === 'OPEN';
    const fillPriceValue = Number(fillPrice);
    const lotSizeValue = Number(usedLotSize);
    const positionsValue = Number(numberOfPositions);
    const capturesResult = record.status === 'OPEN' && ['WON', 'LOST'].includes(status);
    const realizedAmountValue = Number(realizedAmount);
    if (capturesFill && (!fillPrice.trim() || !Number.isFinite(fillPriceValue) || fillPriceValue <= 0)) { setStatusError('Enter the actual fill price before marking this order as filled.'); return; }
    if (capturesResult && (!realizedAmount.trim() || !Number.isFinite(realizedAmountValue) || realizedAmountValue <= 0)) { setStatusError('Enter a valid profit or loss amount greater than zero.'); return; }
    if (capturesReflection && !emotionalState) { setStatusError('Choose the emotional state you experienced during this trade.'); return; }
    if (capturesReflection && (!usedLotSize.trim() || !Number.isFinite(lotSizeValue) || lotSizeValue <= 0)) { setStatusError('Enter a valid used lot size greater than zero.'); return; }
    if (capturesReflection && (!numberOfPositions.trim() || !Number.isInteger(positionsValue) || positionsValue < 1)) { setStatusError('Enter a whole number of positions (at least 1).'); return; }
    setSavingStatus(true);
    setStatusError('');
    try {
      const response = await fetch('/api/trace-journal', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: record.id, status, ...(capturesFill ? { fillPrice: fillPriceValue } : {}), ...(capturesResult ? { realizedCurrency: 'USD' } : {}), ...(capturesReflection ? { emotionalState, notes: reflectionNotes, usedLotSize: lotSizeValue, numberOfPositions: positionsValue } : {}), ...(capturesResult ? { realizedAmount: realizedAmountValue } : {}) }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || 'Unable to update trade status.');
      setRecord(json.record);
      await upsertCachedJournalRecord(json.record as JournalRecord);
      setPendingStatus(null);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to update trade status.');
    } finally {
      setSavingStatus(false);
    }
  }
  const p = record?.payload || {};
  const orderDisplay = record ? resolveOrderTypeDisplay(record.signalType, p.orderType, p.executionCategory) : null;
  const executionLabel = orderDisplay ? orderDisplay.orderType === 'MARKET' ? `${record?.signalType} MARKET` : orderDisplay.label : record?.signalType || 'Trade';
  const availableStatuses = record?.status === 'PENDING' ? ['OPEN', 'CANCELLED', 'EXPIRED'] as const : record?.status === 'OPEN' ? ['WON', 'LOST', 'CLOSED'] as const : [];
  const statusActionLabel = (status: string) => status === 'OPEN' && record?.status === 'PENDING' ? 'MARK FILLED' : status === 'CANCELLED' ? 'CANCEL ORDER' : status === 'EXPIRED' ? 'MARK EXPIRED' : status;
  const rows: [string, unknown][] = [['Current market',p.currentMarketPrice],['Planned entry',p.entryPrice],['Actual fill',p.orderFill?.fillPrice],['Stop loss',p.stopLoss],['Take Profit 1',p.takeProfit1],['Take Profit 2',p.takeProfit2],['Take Profit 3',p.takeProfit3],['Risk / Reward',p.riskRewardRatio],['Recommended target',p.preferredTakeProfit ? `TP${p.preferredTakeProfit}` : '—']];
  return <div className="min-h-screen flex flex-col"><AppHeaderWithSidebar activeRoute="trace-journal" /><main className="w-full flex-1 px-4 pb-14 pt-4 sm:px-6 sm:pt-7 lg:px-8">
    <Link href="/trace-journal" className="mb-5 inline-flex min-h-10 items-center gap-2 text-sm text-slate-400 hover:text-white"><ArrowLeft className="h-4 w-4" />Back to Trace Journal</Link>
    {loading ? <div className="h-64 animate-pulse rounded-2xl border border-slate-800 bg-[#111726]" /> : error || !record ? <div className="rounded-2xl border border-rose-500/25 bg-rose-500/5 p-5 text-sm text-rose-300">{error || 'Trade not found.'}</div> : <div className="space-y-0 divide-y divide-slate-800/70">
      <section className="py-6 sm:py-8"><div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-3"><div className={`flex h-11 w-11 items-center justify-center rounded-xl border ${record.signalType === 'BUY' ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300' : 'border-rose-500/25 bg-rose-500/10 text-rose-300'}`}>{record.signalType === 'BUY' ? <ArrowUpRight className="h-5 w-5" /> : <ArrowDownRight className="h-5 w-5" />}</div><div><p className="font-[family-name:var(--font-mono)] text-xl font-bold text-white">{record.pair}</p><p className="mt-1 text-xs text-slate-400">{record.timeframe}</p></div></div><span className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${record.status === 'WON' ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : record.status === 'LOST' ? 'border-rose-500/30 bg-rose-500/10 text-rose-300' : record.status === 'PENDING' ? 'border-amber-500/30 bg-amber-500/10 text-amber-300' : record.status === 'CLOSED' || record.status === 'CANCELLED' || record.status === 'EXPIRED' ? 'border-slate-600 bg-slate-700/30 text-slate-300' : 'border-sky-500/25 bg-sky-500/10 text-sky-300'}`}>{record.status === 'OPEN' ? 'OPEN TRADE' : record.status}</span></div><div className="mt-6 flex flex-wrap items-end justify-between gap-3"><div className="min-w-0 flex-1"><div className="flex w-full items-center justify-between gap-3"><h1 className="min-w-0 font-[family-name:var(--font-display)] text-2xl font-bold text-white sm:text-3xl">{executionLabel}{record.status === 'PENDING' ? ' Order' : ''}</h1>{record.modelRoute && record.modelRoute !== 'UNRECORDED' && <span title={(record.modelRoute === 'GS' || record.modelRoute === 'GA') ? (record.modelRoute === 'GA' ? 'GPT 6.3 Astra' : 'GPT 6.1 Sol') : record.modelRoute === 'HY' ? 'Retired model (legacy signal)' : record.modelRoute === 'GM' ? 'Gemma 4 26B A4B via Cloudflare Workers AI' : record.modelRoute === 'QW' ? 'Qwen 3.8 27B via Cloudflare Workers AI' : record.modelRoute === 'QM' ? 'Qwen3.8 Max via xKiro' : record.modelRoute === 'NV1' || record.modelRoute === 'NV2' ? 'Retired model (legacy signal)' : 'Fallback model (Gemini)'} aria-label={`Model ${record.modelRoute}`} className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[9px] font-extrabold tracking-tight ${(record.modelRoute === 'GS' || record.modelRoute === 'GA') ? 'border-sky-400/50 bg-sky-400/10 text-sky-300' : record.modelRoute === 'QM' ? 'border-emerald-400/50 bg-emerald-400/10 text-emerald-300' : record.modelRoute === 'GM' ? 'border-violet-400/50 bg-violet-400/10 text-violet-300' : record.modelRoute === 'HY' ? 'border-slate-500/50 bg-slate-500/10 text-slate-400' : 'border-amber-400/50 bg-amber-400/10 text-amber-300'}`}>{record.modelRoute}</span>}</div>{typeof p.signalConfidence === 'number' && Number.isFinite(p.signalConfidence) && <p className={`mt-2 font-[family-name:var(--font-mono)] text-sm font-bold tabular-nums ${p.signalConfidence >= 80 ? 'text-emerald-400' : p.signalConfidence >= 65 ? 'text-sky-400' : 'text-amber-400'}`}>Confidence · {Math.round(p.signalConfidence)}%</p>}</div><div className="flex flex-col items-end gap-2">{p.tradeResult?.amount != null && ['WON','LOST'].includes(record.status) && <p className={`text-lg font-[family-name:var(--font-mono)] font-bold tabular-nums sm:text-xl ${record.status === 'WON' ? 'text-emerald-300' : 'text-rose-300'}`}>{Number(p.tradeResult.amount).toLocaleString(undefined, { maximumFractionDigits: 2 })}USD</p>}</div></div></section>
      <section className="py-6 sm:py-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-sm font-semibold text-white">{record.status === 'PENDING' ? 'Order Status' : 'Trade Status'}</h2><p className="mt-1 text-xs text-slate-400">{record.status === 'PENDING' ? 'Track whether this pending order gets filled, cancelled, or expires. Every change requires confirmation.' : record.status === 'OPEN' ? 'Record the actual outcome after the order has been filled. Every change requires confirmation.' : 'This order or trade has reached a final status.'}</p></div>
          {savingStatus && <span className="inline-flex items-center gap-1.5 text-xs text-slate-400"><LoaderCircle className="h-3.5 w-3.5 animate-spin" />Saving</span>}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {availableStatuses.map((status) => <button key={status} type="button" disabled={savingStatus} onClick={() => requestStatusChange(status)} className={`min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors ${status === 'WON' ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15' : status === 'LOST' ? 'border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/15' : status === 'CANCELLED' || status === 'EXPIRED' ? 'border-slate-700 bg-[#0B101B] text-slate-300 hover:border-slate-500' : 'border-sky-500/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/15'}`}>{statusActionLabel(status)}</button>)}
          {!availableStatuses.length && <p className="col-span-full text-xs text-slate-500">This order or trade is complete. Its recorded status is preserved.</p>}
        </div>
        {statusError && <p role="alert" className="mt-3 text-xs text-rose-300">{statusError}</p>}
      </section>
      {Array.isArray(p.orderLifecycle) && p.orderLifecycle.length > 0 && <section className="py-6 sm:py-7"><h2 className="text-sm font-semibold text-white">Order Activity</h2><div className="mt-4 space-y-3">{p.orderLifecycle.map((event: { status?: string; recordedAt?: string; fillPrice?: number; source?: string }, index: number) => <div key={`${event.status || 'event'}-${event.recordedAt || index}`} className="flex items-start gap-3"><div className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-sky-400" /><div className="min-w-0"><p className="text-xs font-semibold text-slate-200">{event.status === 'PENDING' ? 'Pending order logged' : event.status === 'OPEN' && event.fillPrice != null ? `Order filled at ${event.fillPrice}` : event.status === 'OPEN' ? 'Trade opened' : event.status === 'CANCELLED' ? 'Order cancelled' : event.status === 'EXPIRED' ? 'Order expired' : event.status || 'Status updated'}</p>{event.recordedAt && <p className="mt-0.5 text-[10px] text-slate-500">{new Date(event.recordedAt).toLocaleString()}</p>}</div></div>)}</div></section>}
      <section className="py-6 sm:py-7"><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-sm font-semibold text-white">Trading Session</h2><p className="mt-1 text-xs text-slate-400">Session at the original signal time.</p></div><span className="rounded-full border border-sky-500/25 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-300">{p.tradingSession?.headline || 'Not recorded for this trade'}</span></div>{p.tradingSession?.capturedAt && <p className="mt-3 text-[11px] text-slate-500">Captured {new Date(p.tradingSession.capturedAt).toLocaleString()} · UTC reference</p>}</section>
      {p.tradeExecution && <section className="py-6 sm:py-7"><h2 className="text-sm font-semibold text-white">Executed Position Details</h2><p className="mt-1 text-xs text-slate-400">Actual execution details recorded when the trade status was changed.</p><div className="mt-4 grid grid-cols-2 gap-4"><div><p className="text-[11px] text-slate-500">Used lot size</p><p className="mt-1 font-[family-name:var(--font-mono)] text-sm font-semibold text-white">{p.tradeExecution.usedLotSize}</p></div><div><p className="text-[11px] text-slate-500">Number of positions</p><p className="mt-1 font-[family-name:var(--font-mono)] text-sm font-semibold text-white">{p.tradeExecution.numberOfPositions}</p></div></div><p className="mt-3 text-[10px] text-slate-600">Recorded {new Date(p.tradeExecution.recordedAt).toLocaleString()}</p></section>}
      {p.tradeReflection && <section className="py-6 sm:py-7"><div className="flex items-center gap-2"><Heart className="h-4 w-4 text-pink-300" /><h2 className="text-sm font-semibold text-white">Trade Reflection</h2></div><div className="mt-4"><p className="text-[11px] text-slate-500">Emotional state</p><p className="mt-1 text-sm font-semibold text-pink-200">{p.tradeReflection.emotionalState}</p></div>{p.tradeReflection.notes && <div className="mt-4 pt-2"><p className="inline-flex items-center gap-1.5 text-[11px] text-slate-500"><NotebookPen className="h-3.5 w-3.5" />Notes</p><p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-300">{p.tradeReflection.notes}</p></div>}<p className="mt-3 text-[10px] text-slate-600">Recorded {new Date(p.tradeReflection.recordedAt).toLocaleString()}</p></section>}
      <section className="py-6 sm:py-7"><h2 className="text-sm font-semibold text-white">Original Signal Levels</h2><div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">{rows.map(([label,value]) => <div key={label}><p className="text-[11px] text-slate-500">{label}</p><div className="mt-1 flex min-h-6 items-center justify-between gap-2"><p className="min-w-0 break-words font-[family-name:var(--font-mono)] text-sm font-semibold text-slate-100">{value == null || value === '' ? '—' : String(value)}</p></div></div>)}</div>{p.preferredTakeProfitReason && <div className="mt-5 pt-2"><p className="text-[11px] font-semibold uppercase tracking-wide text-sky-400">Why this target?</p><p className="mt-2 text-sm leading-6 text-slate-300">{p.preferredTakeProfitReason}</p></div>}</section>
      {(p.entryTriggerNote || (Array.isArray(p.technicalRationale) && p.technicalRationale.length > 0) || p.invalidationCondition || p.macroContext) && <section ref={analysisRationaleRef} className="py-6 sm:py-7">
        <button type="button" aria-expanded={isAnalysisRationaleExpanded} onClick={() => setIsAnalysisRationaleExpanded((expanded) => !expanded)} className="flex min-h-11 w-full items-center justify-between gap-3 text-left group">
          <span className="text-sm font-semibold text-white transition-colors group-hover:text-sky-200">Analysis Rationale</span>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-[#0D1320] text-slate-400 transition-colors group-hover:border-sky-400/30 group-hover:text-sky-300"><ChevronDown className={`h-4 w-4 transition-transform duration-200 ${isAnalysisRationaleExpanded ? 'rotate-180' : ''}`} /></span>
        </button>
        {isAnalysisRationaleExpanded && <div className="pt-1">
          {p.entryTriggerNote && <div className="mt-3"><p className="text-[11px] font-medium text-slate-500">Entry Trigger</p><p className="mt-1 text-sm leading-6 text-slate-300">{p.entryTriggerNote}</p></div>}
          {Array.isArray(p.technicalRationale) && p.technicalRationale.length > 0 && <ul className="mt-4 space-y-2.5">{p.technicalRationale.map((item: string, index: number) => <li key={index} className="flex items-start gap-2.5 text-sm leading-6 text-slate-300"><span className="mt-0.5 shrink-0 font-[family-name:var(--font-mono)] text-[11px] text-slate-500 tabular-nums">{String(index + 1).padStart(2, '0')}</span><span>{item}</span></li>)}</ul>}
          {p.macroContext && <div className="mt-4 rounded-xl border border-slate-800/70 px-3.5 py-3"><p className="text-[11px] font-semibold text-slate-400">Macro Filter</p><p className="mt-1 text-sm text-slate-200">{p.macroContext.alignmentLabel || p.macroContext.summary || 'Macro context recorded'}</p>{p.macroContext.dxy && <p className="mt-2 text-xs text-slate-400">DXY {p.macroContext.dxy.value} · {p.macroContext.dxy.changeLabel}</p>}{p.macroContext.us10y && <p className="mt-1 text-xs text-slate-400">US10Y {p.macroContext.us10y.value} · {p.macroContext.us10y.changeLabel}</p>}</div>}
          {p.invalidationCondition && <div className="mt-4 border-l-2 border-rose-400/50 pl-3"><p className="text-[11px] font-medium text-rose-300">Invalidation Condition</p><p className="mt-1 text-sm leading-6 text-slate-300">{p.invalidationCondition}</p></div>}
        </div>}
      </section>}
      {p.confidenceSummary && <section className="py-6 sm:py-7"><h2 className="text-sm font-semibold text-white">Signal Context</h2><p className="mt-2 text-sm leading-6 text-slate-300">{p.confidenceSummary}</p></section>}
      {p.chartImageUrl && <section className="py-6 sm:py-7"><button type="button" onClick={() => setIsChartInspected(true)} className="flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0D1320] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-700 hover:text-white whitespace-nowrap"><Maximize2 className="h-3.5 w-3.5 text-sky-400" /><span>Inspect Chart</span></button></section>}
    </div>}
  </main>
  <AnimatePresence>
    {isChartInspected && p.chartImageUrl && record && <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }} onClick={() => setIsChartInspected(false)} className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/92 p-3 backdrop-blur-md sm:p-6">
      <div onClick={(event) => event.stopPropagation()} className="mb-3 flex w-full max-w-6xl items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-xs text-slate-300"><span className="truncate font-[family-name:var(--font-mono)] font-semibold text-white tabular-nums">{record.pair}</span><span aria-hidden="true">·</span><span className="font-[family-name:var(--font-mono)] tabular-nums">{record.timeframe}</span><span aria-hidden="true">·</span><span className="font-semibold text-sky-400">{executionLabel}</span></div>
        <button type="button" onClick={() => setIsChartInspected(false)} aria-label="Close chart inspection" className="flex min-h-[42px] min-w-[42px] shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"><X className="h-5 w-5" /></button>
      </div>
      <div onClick={(event) => event.stopPropagation()} className="mx-auto max-h-[82vh] max-w-full overflow-hidden rounded-xl border border-slate-800 bg-[#070A12]">
        {/* eslint-disable-next-line @next/next/no-img-element */}<img src={p.chartImageUrl} alt={`Original ${record.pair} chart`} referrerPolicy="no-referrer" className="block max-h-[82vh] w-auto max-w-[95vw] object-contain" />
      </div>
    </motion.div>}
    {pendingStatus && record && <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }} onClick={() => !savingStatus && setPendingStatus(null)} className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 p-3 backdrop-blur-xs sm:items-center sm:p-6">
      <motion.div role="dialog" aria-modal="true" aria-labelledby="confirm-status-title" initial={{ opacity: 0, y: 20, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 16, scale: 0.98 }} transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }} onClick={(event) => event.stopPropagation()} className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-800 bg-[#111726] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl sm:max-h-[85vh] sm:p-6">
        <div className="flex items-start gap-3.5"><div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-500/30 bg-sky-500/10 text-sky-400"><ShieldAlert className="h-5 w-5" /></div><div className="min-w-0 flex-1"><h2 id="confirm-status-title" className="font-[family-name:var(--font-display)] text-lg font-bold tracking-tight text-white">Confirm Status Change</h2><p className="mt-1 text-xs leading-relaxed text-slate-400">Please confirm that you want to update this trade's status.</p></div></div>
        <div className="mt-4 rounded-xl border border-slate-800/90 bg-[#0B101B] px-3.5 py-3"><div className="flex flex-wrap items-center gap-2 text-xs text-slate-300"><span className="font-[family-name:var(--font-mono)] font-semibold text-white">{record.pair}</span><span aria-hidden="true">·</span><span className="font-[family-name:var(--font-mono)]">{record.timeframe}</span><span aria-hidden="true">·</span><span className={`font-semibold ${record.signalType === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>{executionLabel}</span></div><div className="mt-3 flex items-center gap-2 text-xs"><span className="rounded-lg border border-slate-700 bg-slate-800/60 px-2.5 py-1.5 font-semibold text-slate-300">{record.status}</span><span className="text-slate-500">to</span><span className={`rounded-lg border border-slate-700 bg-slate-800/60 px-2.5 py-1.5 font-bold ${pendingStatus === 'WON' ? 'text-emerald-300' : pendingStatus === 'LOST' ? 'text-rose-300' : pendingStatus === 'CLOSED' || pendingStatus === 'CANCELLED' || pendingStatus === 'EXPIRED' ? 'text-slate-200' : 'text-sky-300'}`}>{statusActionLabel(pendingStatus)}</span></div></div>
        {record.status === 'PENDING' && pendingStatus === 'OPEN' && <div className="mt-5 rounded-xl border border-slate-800 bg-[#0B101B] p-3.5 sm:p-4"><label htmlFor="trade-fill-price" className="text-sm font-semibold text-white">Actual fill price <span className="text-rose-300">*</span></label><p className="mt-1 text-[11px] leading-5 text-slate-500">Enter the price at which your broker actually filled the pending order. The original planned entry remains unchanged.</p><input id="trade-fill-price" type="number" inputMode="decimal" min="0.00000001" step="any" value={fillPrice} onChange={(event) => setFillPrice(event.target.value)} placeholder="Enter actual fill price" className="mt-3 min-h-11 w-full rounded-xl border border-slate-700 bg-[#111726] px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-sky-500/60" /></div>}
        {record.status === 'OPEN' && ['WON', 'LOST'].includes(pendingStatus) && <div className="mt-5 rounded-xl border border-slate-800 bg-[#0B101B] p-3.5 sm:p-4"><label htmlFor="trade-realized-amount" className="text-sm font-semibold text-white">Total {pendingStatus === 'WON' ? 'Profit' : 'Loss'} Amount (USD) <span className="text-rose-300">*</span></label><p className="mt-1 text-[11px] leading-5 text-slate-500">Enter the final realized amount in US dollars (USD).</p><input id="trade-realized-amount" type="number" inputMode="decimal" min="0.01" step="any" value={realizedAmount} onChange={(event) => setRealizedAmount(event.target.value)} placeholder="Enter amount" className="mt-3 min-h-11 w-full rounded-xl border border-slate-700 bg-[#111726] px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-sky-500/60" /></div>}
        {record.status === 'OPEN' && ['WON', 'LOST', 'CLOSED'].includes(pendingStatus) && <section className="mt-5 space-y-4 rounded-xl border border-slate-800 bg-[#0B101B] p-3.5 sm:p-4">
          <div><div className="flex items-center gap-2"><h3 className="text-sm font-semibold text-white">Actual position details</h3></div><p className="mt-1 text-[11px] leading-5 text-slate-500">Enter the lot size you actually used and how many separate positions you opened.</p></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label htmlFor="trade-used-lot-size" className="text-xs font-semibold text-slate-200">Used lot size <span className="text-rose-300">*</span></label><input id="trade-used-lot-size" type="number" inputMode="decimal" min="0.000001" step="any" value={usedLotSize} onChange={(event) => setUsedLotSize(event.target.value)} placeholder="e.g. 0.10" className="mt-2 min-h-11 w-full rounded-xl border border-slate-700 bg-[#111726] px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-sky-500/60" /></div>
            <div><label htmlFor="trade-number-of-positions" className="text-xs font-semibold text-slate-200">Number of positions <span className="text-rose-300">*</span></label><input id="trade-number-of-positions" type="number" inputMode="numeric" min="1" step="1" value={numberOfPositions} onChange={(event) => setNumberOfPositions(event.target.value)} placeholder="e.g. 2" className="mt-2 min-h-11 w-full rounded-xl border border-slate-700 bg-[#111726] px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-sky-500/60" /></div>
          </div>
          <div className="flex items-center gap-2"><Heart className="h-4 w-4 text-pink-300" /><h3 className="text-sm font-semibold text-white">How were you feeling?</h3></div>
          <p className="text-[11px] leading-5 text-slate-500">Choose the emotion that best describes your mindset during this trade.</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {['Calm', 'Confident', 'Focused', 'Patient', 'Anxious', 'Fearful', 'Frustrated', 'Greedy', 'FOMO', 'Revenge trading', 'Overconfident', 'Uncertain'].map((emotion) => <button key={emotion} type="button" onClick={() => setEmotionalState(emotion)} aria-pressed={emotionalState === emotion} className={`min-h-10 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${emotionalState === emotion ? 'border-pink-400/60 bg-pink-400/10 text-pink-200' : 'border-slate-700 bg-[#111726] text-slate-400 hover:border-slate-500 hover:text-white'}`}>{emotion}</button>)}
          </div>
          <div><label htmlFor="trade-reflection-notes" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200"><NotebookPen className="h-3.5 w-3.5 text-sky-400" />Notes <span className="font-normal text-slate-500">(optional)</span></label><textarea id="trade-reflection-notes" value={reflectionNotes} onChange={(event) => setReflectionNotes(event.target.value.slice(0, 4000))} rows={3} maxLength={4000} placeholder="What went well? What would you do differently next time?" className="mt-2 min-h-24 w-full resize-y rounded-xl border border-slate-700 bg-[#111726] px-3 py-2.5 text-sm leading-6 text-slate-200 outline-none placeholder:text-slate-600 focus:border-sky-500/60" /><p className="mt-1 text-right text-[10px] text-slate-600">{reflectionNotes.length}/4000</p></div>
        </section>}
        {statusError && <p role="alert" className="mt-3 text-xs text-rose-300">{statusError}</p>}
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><button type="button" disabled={savingStatus} onClick={() => setPendingStatus(null)} className="flex min-h-[44px] items-center justify-center rounded-xl border border-slate-700/90 bg-[#0B101B] px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:text-white disabled:opacity-50">Cancel</button><button type="button" disabled={savingStatus || (record.status === "PENDING" && pendingStatus === "OPEN" && (!fillPrice.trim() || !Number.isFinite(Number(fillPrice)) || Number(fillPrice) <= 0)) || (record.status === "OPEN" && ["WON", "LOST"].includes(pendingStatus) && (!realizedAmount.trim() || !Number.isFinite(Number(realizedAmount)) || Number(realizedAmount) <= 0)) || (record.status === "OPEN" && ["WON", "LOST", "CLOSED"].includes(pendingStatus) && (!emotionalState || !usedLotSize.trim() || !Number.isFinite(Number(usedLotSize)) || Number(usedLotSize) <= 0 || !numberOfPositions.trim() || !Number.isInteger(Number(numberOfPositions)) || Number(numberOfPositions) < 1))} onClick={() => void updateStatus()} className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50">{savingStatus ? <><LoaderCircle className="h-3.5 w-3.5 animate-spin" />Saving...</> : 'Confirm Status Change'}</button></div>
      </motion.div>
    </motion.div>}
  </AnimatePresence></div>;
}
