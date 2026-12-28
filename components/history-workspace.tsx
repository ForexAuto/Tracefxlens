'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import Link from 'next/link';
import {
  ScanLine,
  ArrowUpRight,
  ArrowDownRight,
  PauseCircle,
  Search,
  ChevronDown,
  Copy,
  ClipboardCheck,
  Maximize2,
  History,
  Trash2,
  Download,
  BookPlus,
  BookCheck,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { DeleteHistoryDialog } from '@/components/delete-history-dialog';
import { ConfirmDialog } from '@/components/confirm-dialog';
import {
  deleteSingleHistoryRecord,
  deleteHistoryRecords,
  loadLocalHistory,
  recordSignalToHistory,
  syncHistoryWithServer,
} from '@/lib/history-storage';
import { loadWorkspaceState } from '@/lib/workspace-storage';
import { loadCachedJournalRecords, upsertCachedJournalRecord } from '@/lib/trace-journal-storage';
import {
  resolveOrderTypeDisplay,
  type SignalHistoryRecord,
  type SignalType,
} from '@/lib/trading-data';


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

function formatShortTimestamp(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function getDirectionVisual(signalType: SignalType) {
  if (signalType === 'BUY') {
    return {
      Icon: ArrowUpRight,
      textClass: 'text-emerald-400',
      boxClass: 'border-emerald-500/25 bg-emerald-500/12 text-emerald-400',
    };
  }
  if (signalType === 'SELL') {
    return {
      Icon: ArrowDownRight,
      textClass: 'text-rose-400',
      boxClass: 'border-rose-500/25 bg-rose-500/12 text-rose-400',
    };
  }
  return {
    Icon: PauseCircle,
    textClass: 'text-amber-400',
    boxClass: 'border-amber-500/25 bg-amber-500/12 text-amber-400',
  };
}

export function HistoryWorkspace() {
  const [records, setRecords] = useState<SignalHistoryRecord[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 25;
  const [isLoaded, setIsLoaded] = useState(false);
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [loggedTradeIds, setLoggedTradeIds] = useState<string[]>([]);
  const [loggingTradeIds, setLoggingTradeIds] = useState<string[]>([]);
  const [logError, setLogError] = useState('');
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);

  // Single-record delete confirmation modal state
  const [deleteTarget, setDeleteTarget] =
    useState<SignalHistoryRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Plain chart inspection lightbox state
  const [inspectedRecord, setInspectedRecord] =
    useState<SignalHistoryRecord | null>(null);

  useEffect(() => {
    let cancelled = false;

    // Paint from browser storage first. Network requests and workspace backfill
    // must never sit in front of the first usable History render.
    async function showCachedData() {
      const [cachedHistory, cachedJournal] = await Promise.all([
        loadLocalHistory(),
        loadCachedJournalRecords(),
      ]);
      if (cancelled) return;
      setRecords(cachedHistory);
      setLoggedTradeIds(cachedJournal.map((record) => record.sourceSignalId));
      setIsLoaded(true);

      // Refresh the journal IDs independently so Log Trade buttons stay accurate.
      void fetch('/api/trace-journal', { cache: 'no-store' })
        .then((res) => res.ok ? res.json() : { records: [] })
        .then((json) => {
          if (!cancelled && Array.isArray(json.records)) {
            setLoggedTradeIds(json.records.map((record: { sourceSignalId: string }) => record.sourceSignalId));
          }
        })
        .catch(() => {});

      // Reconcile in the background. Workspace backfill is deliberately kept
      // off the critical path so cached cards are visible immediately.
      void (async () => {
        try {
          const activeWorkspace = await loadWorkspaceState();
          if (activeWorkspace?.signal?.isValidChart) {
            await recordSignalToHistory(
              activeWorkspace.signal,
              activeWorkspace.imageDataUrl,
              {
                deduplicateByFingerprint: true,
                createdAtIso: new Date(activeWorkspace.updatedAt || Date.now()).toISOString(),
              }
            );
          }
        } catch {
          // Keep the cached History usable if workspace backfill fails.
        }

        const synced = await syncHistoryWithServer();
        if (!cancelled) setRecords(synced);
      })();
    }

    void showCachedData();
    return () => { cancelled = true; };
  }, []);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    return records.filter((rec) => {
      if (q) {
        const orderDisplay = resolveOrderTypeDisplay(
          rec.signalType,
          rec.orderType,
          rec.executionCategory
        );
        const hay = `${rec.pair} ${rec.timeframe} ${rec.signalType} ${orderDisplay.label} ${rec.executionCategory} ${rec.marketStructure}`.toUpperCase();
        if (!hay.includes(q)) return false;
      }      return true;
    });
  }, [records, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / pageSize));
  const paginatedRecords = filteredRecords.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => {
    setCurrentPage((page) => Math.min(page, totalPages));
  }, [totalPages]);

  const handleLogTrade = useCallback(async (record: SignalHistoryRecord) => {
    if (record.signalType === 'HOLD' || loggedTradeIds.includes(record.id) || loggingTradeIds.includes(record.id)) return;
    setLoggingTradeIds((prev) => [...prev, record.id]);
    try {
      // Ensure this browser-held History record is persisted to Supabase before
      // the journal endpoint looks it up by ID. Older/offline records may only
      // exist in IndexedDB until this point.
      const historyResponse = await fetch('/api/history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ record }),
      });
      const historyResult = await historyResponse.json();
      if (!historyResponse.ok) throw new Error(historyResult.error || 'Unable to sync this signal to the trade database.');

      const response = await fetch('/api/trace-journal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signalId: record.id }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to log trade.');
      if (result.record) await upsertCachedJournalRecord(result.record);
      setLoggedTradeIds((prev) => prev.includes(record.id) ? prev : [...prev, record.id]);
    } catch (error) {
      setLogError(error instanceof Error ? error.message : 'Unable to log trade.');
    } finally {
      setLoggingTradeIds((prev) => prev.filter((id) => id !== record.id));
    }
  }, [loggedTradeIds, loggingTradeIds]);


  const handleExportData = useCallback(() => {
    if (!records.length) return;
    downloadCsv(
      `tracefx-signal-history-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        'ID', 'Created At', 'Pair', 'Timeframe', 'Signal', 'Order Type', 'Execution Category',
        'Model Route', 'Confidence %', 'Current Market Price', 'Entry Price', 'Stop Loss',
        'TP1', 'TP2', 'TP3', 'AI Recommended Main Target', 'Recommended Target Reason',
        'Risk Reward', 'Market Structure', 'Confidence Summary', 'Entry Trigger',
        'Technical Rationale', 'Invalidation Condition', 'Macro Context', 'Key Levels',
        'Outcome', 'Outcome Locked At'
      ],
      records.map((rec) => [
        rec.id, rec.createdAt, rec.pair, rec.timeframe, rec.signalType, rec.orderType,
        rec.executionCategory, rec.modelRoute, rec.signalConfidence, rec.currentMarketPrice,
        rec.entryPrice, rec.stopLoss, rec.takeProfit1, rec.takeProfit2, rec.takeProfit3,
        rec.preferredTakeProfit, rec.preferredTakeProfitReason, rec.riskRewardRatio,
        rec.marketStructure, rec.confidenceSummary, rec.entryTriggerNote,
        rec.technicalRationale, rec.invalidationCondition, rec.macroContext, rec.keyLevels,
        rec.outcome, rec.outcomeLockedAt
      ])
    );
  }, [records]);

  const requestSingleDelete = useCallback(
    (record: SignalHistoryRecord) => {
      if (isDeleting) return;
      setDeleteTarget(record);
    },
    [isDeleting]
  );

  const confirmSingleDelete = useCallback(async () => {
    if (!deleteTarget || isDeleting) return;
    const targetId = deleteTarget.id;
    setIsDeleting(true);
    try {
      const updated = await deleteSingleHistoryRecord(targetId);
      setRecords(updated);
      setExpandedIds((prev) => {
        if (!prev[targetId]) return prev;
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
      setInspectedRecord((prev) => (prev?.id === targetId ? null : prev));
      setDeleteTarget(null);
    } finally {
      setIsDeleting(false);
    }
  }, [deleteTarget, isDeleting]);

  useEffect(() => {
    if (!Object.values(expandedIds).some(Boolean)) return;
    const collapseOutsideRationale = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const activeSectionId = target.closest('[data-history-rationale-id]')?.getAttribute('data-history-rationale-id');
      if (activeSectionId && expandedIds[activeSectionId]) return;
      setExpandedIds({});
    };
    document.addEventListener('pointerdown', collapseOutsideRationale, true);
    return () => document.removeEventListener('pointerdown', collapseOutsideRationale, true);
  }, [expandedIds]);

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopyTicket = async (rec: SignalHistoryRecord) => {
    const orderDisplay = resolveOrderTypeDisplay(
      rec.signalType,
      rec.orderType,
      rec.executionCategory
    );
    const entryLabel = orderDisplay.isLimit
      ? 'Limit Entry'
      : orderDisplay.isStop
      ? 'Stop Entry'
      : rec.signalType === 'HOLD'
      ? 'Watch Level'
      : 'Entry';
    const text = [
      `TRACEFX LENS — ${rec.pair} (${rec.timeframe})`,
      `Signal: ${orderDisplay.label} (${rec.executionCategory})`,
      `${entryLabel}: ${rec.entryPrice}`,
      `Stop Loss: ${rec.stopLoss}`,
      `TP1: ${rec.takeProfit1} | TP2: ${rec.takeProfit2} | TP3: ${rec.takeProfit3}`,
      ...(rec.preferredTakeProfit ? [`AI Recommended Main Target: TP${rec.preferredTakeProfit}`, `Reason: ${rec.preferredTakeProfitReason || 'Selected by model'}`] : []),
      `Risk / Reward: ${rec.riskRewardRatio}`,
    ].join('\n');

    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(rec.id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === rec.id ? null : prev));
      }, 1600);
    } catch {
      // Clipboard unavailable
    }
  };


  return (
    <div className="min-h-screen flex flex-col">
      <AppHeaderWithSidebar activeRoute="history" />

      <main className={`w-full flex-1 px-4 pt-4 ${isSelectionMode ? "pb-32" : "pb-14"} sm:px-6 sm:pt-8 lg:px-8`}>
        {/* Editorial Page Header */}
        <div className="mb-5 sm:mb-7 flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-[family-name:var(--font-display)] text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight text-white [text-wrap:balance]">
            History Catalyst
          </h1>
        </div>

        {/* Interactive Filter & Search Controls */}
        {records.length > 0 && (
          <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
            {/* Pair Search Input */}
            <div className="relative w-full lg:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setCurrentPage(1); }}
                placeholder="Search pair or timeframe..."
                aria-label="Search signal history"
                className="min-h-[42px] w-full rounded-xl border border-slate-800 bg-[#0D1320] py-2 pr-3 pl-9 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500/60 focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsSelectionMode((value) => !value);
                  setSelectedIds([]);
                }}
                className={`min-h-[42px] rounded-xl border px-3 text-xs font-semibold transition-colors ${
                  isSelectionMode
                    ? 'border-sky-500/50 bg-sky-500/10 text-sky-300'
                    : 'border-slate-800 bg-[#0D1320] text-slate-300 hover:border-slate-700'
                }`}
              >
                {isSelectionMode ? 'Cancel selection' : 'Select'}
              </button>
              <button type="button" onClick={handleExportData} className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-slate-800 bg-[#0D1320] px-3.5 text-xs font-semibold text-slate-200 transition-colors hover:border-sky-500/40 hover:text-white">
                <Download className="h-4 w-4 text-sky-400" />
                Export Data              </button>
              {isSelectionMode && (
                <span className="px-1 text-xs font-medium tabular-nums text-slate-400">
                  {selectedIds.length} selected
                </span>
              )}
            </div>
          </div>
          </div>
        )}

        {/* History List / Loading / Empty State */}
        {!isLoaded ? (
          <div className="space-y-4">
            {[0, 1].map((idx) => (
              <div
                key={idx}
                className="h-44 animate-pulse rounded-2xl border border-slate-800/80 bg-[#111726]"
              />
            ))}
          </div>
        ) : records.length === 0 ? (
          <div className="rounded-2xl border border-slate-800/90 bg-[#111726] p-8 sm:p-12 text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-[#0D1320] text-sky-400">
              <History className="h-5 w-5" />
            </div>
            <h2 className="font-[family-name:var(--font-display)] text-xl font-semibold text-white">
              No Archived Signals Yet
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-400">
              Every chart scan you run is archived here with its signal levels, original chart screenshot, and model attribution. Only setups you choose to trade need to be logged in Trace Journal.
            </p>
            <Link
              href="/"
              className="mt-6 inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 whitespace-nowrap"
            >
              <ScanLine className="h-4 w-4" />
              <span>Analyze First Chart</span>
            </Link>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="rounded-2xl border border-slate-800/90 bg-[#111726] p-8 text-center">
            <p className="text-sm font-medium text-slate-200">
              No signal records match your current filter.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setCurrentPage(1);
              }}
              className="mt-3 inline-flex min-h-[40px] items-center justify-center rounded-xl border border-slate-700 bg-[#0D1320] px-4 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:text-white"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            {paginatedRecords.map((rec) => {
              const dirMeta = getDirectionVisual(rec.signalType);
              const DirIcon = dirMeta.Icon;
              const orderDisplay = resolveOrderTypeDisplay(
                rec.signalType,
                rec.orderType,
                rec.executionCategory
              );
              const isExpanded = Boolean(expandedIds[rec.id]);

              return (
                <article
                  key={rec.id}
                  className={`rounded-none border-0 border-b py-1 transition-colors ${selectedIds.includes(rec.id) ? "border-sky-500/50 bg-sky-500/[0.035]" : "border-slate-800/70 bg-transparent"}`}
                >
                  {/* Top Row: Signal Identity + Journal Action */}
                  <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
                    <div className="flex items-start gap-3.5 min-w-0">
                      {isSelectionMode && (
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(rec.id)}
                          onChange={(event) => setSelectedIds((prev) =>
                            event.target.checked ? [...prev, rec.id] : prev.filter((id) => id !== rec.id)
                          )}
                          aria-label={`Select ${rec.pair} ${rec.timeframe} history record`}
                          className="mt-3 h-4 w-4 shrink-0 accent-sky-500"
                        />
                      )}
                      <div className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${dirMeta.boxClass}`}>
                        <DirIcon className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                          <span className="font-[family-name:var(--font-mono)] font-semibold text-white tabular-nums">{rec.pair}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-[family-name:var(--font-mono)] tabular-nums">{rec.timeframe}</span>
                          {rec.modelRoute && <span title={(rec.modelRoute === 'GS' || rec.modelRoute === 'GA') ? (rec.modelRoute === 'GA' ? 'GPT 6.3 Astra' : 'GPT 6.1 Sol') : rec.modelRoute === 'HY' ? 'Retired model (legacy signal)' : rec.modelRoute === 'GM' ? 'Gemma 4 26B A4B via Cloudflare Workers AI' : rec.modelRoute === 'QW' ? 'Qwen 3.8 27B via Cloudflare Workers AI' : rec.modelRoute === 'QM' ? 'Qwen3.8 Max via xKiro' : rec.modelRoute === 'NV1' || rec.modelRoute === 'NV2' ? 'Retired model (legacy signal)' : 'Fallback model (Gemini)'} aria-label={(rec.modelRoute === 'GS' || rec.modelRoute === 'GA') ? 'OpenAI model' : rec.modelRoute === 'QM' ? 'xKiro Qwen3.8 Max' : rec.modelRoute === 'HY' ? 'Retired model' : rec.modelRoute === 'GM' || rec.modelRoute === 'QW' ? 'Cloudflare Workers AI' : rec.modelRoute === 'NV1' || rec.modelRoute === 'NV2' ? 'Retired model' : 'Fallback model'} className={`inline-flex h-6 w-6 items-center justify-center rounded-full border text-[9px] font-extrabold tracking-tight ${(rec.modelRoute === 'GS' || rec.modelRoute === 'GA') ? 'border-sky-400/50 bg-sky-400/10 text-sky-300' : rec.modelRoute === 'QM' ? 'border-emerald-400/50 bg-emerald-400/10 text-emerald-300' : rec.modelRoute === 'GM' ? 'border-violet-400/50 bg-violet-400/10 text-violet-300' : rec.modelRoute === 'HY' ? 'border-slate-500/50 bg-slate-500/10 text-slate-400' : 'border-amber-400/50 bg-amber-400/10 text-amber-300'}`}>{rec.modelRoute}</span>}
                          <span aria-hidden="true">·</span>
                          <span className="font-[family-name:var(--font-mono)] text-slate-300 tabular-nums">R:R {rec.riskRewardRatio}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatShortTimestamp(rec.createdAt)}</span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-baseline gap-2.5">
                          <h2 className={`font-[family-name:var(--font-display)] text-xl sm:text-2xl font-bold tracking-tight ${dirMeta.textClass}`}>{orderDisplay.label}</h2>
                          <span className="text-xs text-slate-400">{rec.marketStructure || rec.executionCategory}</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                      {rec.signalType !== 'HOLD' && (
                        <button type="button" disabled={loggedTradeIds.includes(rec.id) || loggingTradeIds.includes(rec.id)} onClick={() => void handleLogTrade(rec)}
                          className={`flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border px-3.5 text-xs font-semibold transition-colors whitespace-nowrap disabled:cursor-default ${loggedTradeIds.includes(rec.id) ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-sky-500/25 text-sky-300 hover:bg-sky-500/15'}`}>
                          {loggedTradeIds.includes(rec.id) ? <BookCheck className="h-3.5 w-3.5" /> : <BookPlus className="h-3.5 w-3.5" />}
                          {loggedTradeIds.includes(rec.id) ? 'Logged' : loggingTradeIds.includes(rec.id) ? 'Logging…' : 'Log Trade'}
                        </button>
                      )}
                      {loggedTradeIds.includes(rec.id) && (
                        <Link href="/trace-journal" className="inline-flex min-h-[40px] items-center rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-300 hover:border-sky-500/40 hover:text-white">View Journal</Link>
                      )}
                      {String(rec.signalType || '').toUpperCase() !== 'HOLD' && typeof rec.signalConfidence === 'number' && Number.isFinite(rec.signalConfidence) && (
                        <div className="ml-1 flex min-h-[40px] items-center justify-center text-right" title="Original AI setup confidence recorded with this signal">
                          <span className="font-[family-name:var(--font-mono)] text-xl font-bold tabular-nums tracking-tight text-sky-400 sm:text-2xl">CONFIDENCE-{Math.round(rec.signalConfidence)}%</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Middle Row: Hairline Execution Coordinates Strip */}
                  <div className="grid grid-cols-2 divide-y divide-slate-800/75 border-t border-slate-800/80 sm:grid-cols-5 sm:divide-x sm:divide-y-0">
                    <div className="p-3.5 sm:px-4">
                      <div className="text-[11px] font-medium text-sky-400">
                        {orderDisplay.isLimit
                          ? 'Limit Entry'
                          : orderDisplay.isStop
                          ? 'Stop Entry'
                          : rec.signalType === 'HOLD'
                          ? 'Watch Level'
                          : 'Entry Price'}
                      </div>
                      <div className="mt-0.5 font-[family-name:var(--font-mono)] text-sm font-semibold text-white tabular-nums">
                        {rec.entryPrice}
                      </div>
                    </div>

                    <div className="border-l border-slate-800/75 p-3.5 sm:border-l-0 sm:px-4">
                      <div className="text-[11px] font-medium text-rose-400">
                        Stop Loss
                      </div>
                      <div className="mt-0.5 font-[family-name:var(--font-mono)] text-sm font-semibold text-rose-300 tabular-nums">
                        {rec.stopLoss}
                      </div>
                    </div>

                    <div className="p-3.5 sm:px-4">
                      <div className="text-[11px] text-slate-400">TP 1</div>
                      <div className="mt-0.5 font-[family-name:var(--font-mono)] text-sm font-semibold text-emerald-300 tabular-nums">
                        {rec.takeProfit1}
                      </div>
                    </div>

                    <div className="border-l border-slate-800/75 p-3.5 sm:border-l-0 sm:px-4">
                      <div className="text-[11px] text-slate-400">TP 2</div>
                      <div className="mt-0.5 font-[family-name:var(--font-mono)] text-sm font-semibold text-emerald-300 tabular-nums">
                        {rec.takeProfit2}
                      </div>
                    </div>

                    <div className="col-span-2 p-3.5 sm:col-span-1 sm:px-4">
                      <div className="text-[11px] text-slate-400">TP 3</div>
                      <div className="mt-0.5 font-[family-name:var(--font-mono)] text-sm font-semibold text-emerald-300 tabular-nums">
                        {rec.takeProfit3}
                      </div>
                    </div>
                  </div>

                  {rec.preferredTakeProfit && (
                    <div className="border-t border-emerald-500/20 bg-emerald-500/[0.06] px-4 py-3 sm:px-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-300">AI Recommended Main Target</span>
                        <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1 text-[10px] font-bold text-emerald-300">TP {rec.preferredTakeProfit} · Use this</span>
                      </div>
                      <p className="mt-1 text-sm leading-relaxed text-slate-200">{rec.preferredTakeProfitReason || 'Selected by the model as the preferred target for this setup.'}</p>                    </div>
                  )}

                  {/* Bottom Action & Inspection Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 px-4 py-2.5 sm:px-5">
                    <div className="flex flex-wrap items-center gap-2">
                      {rec.chartImageUrl && (
                        <button
                          type="button"
                          onClick={() => setInspectedRecord(rec)}
                          className="flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0D1320] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-700 hover:text-white whitespace-nowrap"
                        >
                          <Maximize2 className="h-3.5 w-3.5 text-sky-400" />
                          <span>Inspect Chart</span>
                        </button>
                      )}

                      <button
                        type="button"
                        data-history-rationale-id={rec.id}
                        onClick={() => toggleExpanded(rec.id)}
                        className="flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0D1320] px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white whitespace-nowrap"
                      >
                        <span>Analysis Rationale</span>
                        <ChevronDown
                          className={`h-3.5 w-3.5 transition-transform duration-150 ${
                            isExpanded ? 'rotate-180 text-sky-400' : ''
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCopyTicket(rec)}
                        className="flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0D1320] px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white whitespace-nowrap"
                      >
                        {copiedId === rec.id ? (
                          <>
                            <ClipboardCheck className="h-3.5 w-3.5 text-emerald-400" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5 text-slate-400" />
                            <span>Copy Ticket</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => requestSingleDelete(rec)}
                        aria-label={`Delete ${rec.pair} ${rec.timeframe} signal record`}
                        className="flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0D1320] px-3 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5 text-rose-400/90" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>

                  {/* Expandable Rationale Drawer */}
                  {isExpanded && (
                    <div data-history-rationale-id={rec.id} className="border-t border-slate-800/80 bg-[#0D1320]/60 p-4 sm:p-5 space-y-3 text-xs">
                      {rec.entryTriggerNote && (
                        <p className="text-sm leading-relaxed text-slate-200">
                          {rec.entryTriggerNote}
                        </p>
                      )}

                      {rec.technicalRationale.length > 0 && (
                        <ul className="space-y-1.5">
                          {rec.technicalRationale.map((pt, idx) => (
                            <li
                              key={idx}
                              className="flex items-start gap-2 leading-relaxed text-slate-300"
                            >
                              <span className="font-[family-name:var(--font-mono)] text-slate-500 tabular-nums shrink-0">
                                0{idx + 1}.
                              </span>
                              <span>{pt}</span>
                            </li>
                          ))}
                        </ul>
                      )}

                      {rec.macroContext && (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-400 tabular-nums">
                          <span className="font-semibold text-slate-200">
                            Macro Filter:
                          </span>
                          <span
                            className={
                              rec.macroContext.signalAlignment === 'tailwind'
                                ? 'text-emerald-400'
                                : rec.macroContext.signalAlignment === 'headwind'
                                ? 'text-rose-400'
                                : rec.macroContext.signalAlignment === 'mixed'
                                ? 'text-amber-400'
                                : 'text-slate-300'
                            }
                          >
                            {rec.macroContext.alignmentLabel}
                          </span>
                          {rec.macroContext.dxy && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-[family-name:var(--font-mono)]">
                                DXY {rec.macroContext.dxy.value} ({rec.macroContext.dxy.changeLabel})
                              </span>
                            </>
                          )}
                          {rec.macroContext.us10y && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-[family-name:var(--font-mono)]">
                                US10Y {rec.macroContext.us10y.value} ({rec.macroContext.us10y.changeLabel})
                              </span>
                            </>
                          )}
                        </div>
                      )}

                      {rec.invalidationCondition && (
                        <p className="pt-1 text-slate-400">
                          <span className="font-semibold text-slate-200">
                            Invalidation:{' '}
                          </span>
                          {rec.invalidationCondition}
                        </p>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {filteredRecords.length > 0 && <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/70 pt-4">
          <p className="text-xs tabular-nums text-slate-400">Showing {Math.min((currentPage - 1) * pageSize + 1, filteredRecords.length)}–{Math.min(currentPage * pageSize, filteredRecords.length)} of {filteredRecords.length} signals</p>
          <div className="flex items-center gap-2">
            <button type="button" disabled={currentPage <= 1} onClick={() => setCurrentPage((page) => Math.max(1, page - 1))} className="min-h-9 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-300 transition-colors hover:border-sky-500/40 hover:text-white disabled:cursor-not-allowed disabled:opacity-40">Previous</button>
            <span className="min-w-16 text-center text-xs tabular-nums text-slate-400">Page {currentPage} of {totalPages}</span>
            <button type="button" disabled={currentPage >= totalPages} onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))} className="min-h-9 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-300 transition-colors hover:border-sky-500/40 hover:text-white disabled:cursor-not-allowed disabled:opacity-40">Next</button>
          </div>
        </div>}
      </main>

      {isSelectionMode && filteredRecords.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-700/80 bg-[#0B111D]/95 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] shadow-[0_-12px_32px_rgba(0,0,0,0.35)] backdrop-blur-xl">
          <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3">
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsSelectionMode(false);
                  setSelectedIds([]);
                }}
                className="min-h-[42px] rounded-xl border border-slate-700 bg-[#111827] px-3 text-xs font-semibold text-slate-300 transition-colors hover:border-slate-600 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(
                  selectedIds.length === filteredRecords.length
                    ? []
                    : filteredRecords.map((record) => record.id)
                )}
                className="min-h-[42px] rounded-xl border border-slate-700 bg-[#111827] px-3 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-600"
              >
                {selectedIds.length === filteredRecords.length ? 'Deselect all' : 'Select all'}
              </button>
              <button
                type="button"
                disabled={selectedIds.length === 0 || isDeleting}
                onClick={() => setBulkDeleteConfirmOpen(true)}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 text-xs font-semibold text-rose-300 transition-colors hover:bg-rose-500/15 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete ({selectedIds.length})
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={bulkDeleteConfirmOpen}
        title="Delete selected signals?"
        description={`Permanently delete ${selectedIds.length} selected signal ${selectedIds.length === 1 ? 'record' : 'records'}? This cannot be undone.`}
        confirmLabel={isDeleting ? 'Deleting…' : 'Delete selected'}
        cancelLabel="Keep records"
        variant="danger"
        isLoading={isDeleting}
        onCancel={() => !isDeleting && setBulkDeleteConfirmOpen(false)}
        onConfirm={async () => {
          if (!selectedIds.length || isDeleting) return;
          setIsDeleting(true);
          try {
            const idsToDelete = [...selectedIds];
            const updated = await deleteHistoryRecords(idsToDelete);
            setRecords(updated);
            setExpandedIds((prev) => {
              const next = { ...prev };
              idsToDelete.forEach((id) => delete next[id]);
              return next;
            });
            setInspectedRecord((prev) => prev && idsToDelete.includes(prev.id) ? null : prev);
            setSelectedIds([]);
            setIsSelectionMode(false);
            setBulkDeleteConfirmOpen(false);
          } catch (error) {
            setBulkDeleteConfirmOpen(false);
            setLogError(error instanceof Error ? error.message : 'Unable to delete selected signals.');
          } finally {
            setIsDeleting(false);
          }
        }}
      />
      <ConfirmDialog
        open={Boolean(logError)}
        title="Unable to complete action"
        description={logError}
        confirmLabel="Okay"
        showCancel={false}        onConfirm={() => setLogError('')}
        onCancel={() => setLogError('')}
      />

      {/* Single-Record Delete Confirmation Dialog */}
      <DeleteHistoryDialog
        open={Boolean(deleteTarget)}
        record={deleteTarget}
        isDeleting={isDeleting}
        onConfirm={confirmSingleDelete}
        onCancel={() => !isDeleting && setDeleteTarget(null)}
      />

      {/* Plain Chart Inspection Lightbox */}
      <AnimatePresence>
        {inspectedRecord?.chartImageUrl && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setInspectedRecord(null)}
            className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/92 p-3 sm:p-6 backdrop-blur-md"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="mb-3 flex w-full max-w-6xl items-center justify-between gap-3"
            >
              <div className="flex min-w-0 items-center gap-2 text-xs text-slate-300">
                <span className="truncate font-[family-name:var(--font-mono)] font-semibold text-white tabular-nums">
                  {inspectedRecord.pair}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-[family-name:var(--font-mono)] tabular-nums">
                  {inspectedRecord.timeframe}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-sky-400">
                  {resolveOrderTypeDisplay(
                    inspectedRecord.signalType,
                    inspectedRecord.orderType,
                    inspectedRecord.executionCategory
                  ).label}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setInspectedRecord(null)}
                aria-label="Close chart inspection"
                className="flex min-h-[42px] min-w-[42px] shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div
              onClick={(e) => e.stopPropagation()}
              className="mx-auto max-h-[82vh] max-w-full overflow-hidden rounded-xl border border-slate-800 bg-[#070A12]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={inspectedRecord.chartImageUrl}
                alt={`Original ${inspectedRecord.pair} chart`}
                referrerPolicy="no-referrer"
                className="block max-h-[82vh] w-auto max-w-[95vw] object-contain"
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}