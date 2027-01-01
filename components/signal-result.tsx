'use client';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  ArrowDownRight,
  PauseCircle,
  Copy,
  Check,
  AlertTriangle,
  ScanLine,
  ClipboardCheck,
  ChevronDown,
  History,
  BookmarkPlus,
  CheckCircle2,
  Trash2,
} from 'lucide-react';
import { motion } from 'motion/react';
import {
  AnalysisMode,
  AnalysisStageItem,
  ExecutionCategory,
  OrderType,
  resolveOrderTypeDisplay,
  resolveTopDownTimeframePair,
  SignalType,
  TradingSignalResponse,
} from '@/lib/trading-data';
import { AnalysisProgress } from '@/components/analysis-progress';
import { TraceFxVoice } from '@/components/tracefx-voice';

interface SignalResultProps {
  signal: TradingSignalResponse | null;
  autoNarrationPending?: boolean;
  onAutoNarrationHandled?: () => void;
  voiceWorkspace?: 'analyze' | 'live_chart';
  analysisMode?: AnalysisMode;
  stages: AnalysisStageItem[];
  progressPct: number;
  isRejected: boolean;
  isStopped: boolean;
  isLoading: boolean;
  isCompleting?: boolean;
  error: string | null;
  selectedPair: string;
  selectedTimeframe: string;
  hasChart: boolean;
  onStopAnalysis: () => void;
  onTriggerUpload: () => void;
  onRetry: () => void;
  onClearSignal?: () => void;
  onSaveHistory?: () => void;
  isSavingHistory?: boolean;
  isSavedToHistory?: boolean;
  saveHistoryLabel?: string;
}

function getSignalMeta(
  signalType: SignalType,
  orderType?: OrderType,
  executionCategory?: ExecutionCategory
) {
  const resolved = resolveOrderTypeDisplay(signalType, orderType, executionCategory);

  const executionHint = (() => {
    switch (resolved.orderType) {
      case 'BUY_LIMIT':
        return 'Pending Limit · Long on Pullback';
      case 'SELL_LIMIT':
        return 'Pending Limit · Short on Rally';
      case 'BUY_STOP':
        return 'Pending Stop · Long on Breakout';
      case 'SELL_STOP':
        return 'Pending Stop · Short on Breakdown';
      case 'NONE':
        return 'Stand Aside · Await Structure Break';
      default:
        return signalType === 'BUY'
          ? 'Market Long Execution'
          : signalType === 'SELL'
          ? 'Market Short Execution'
          : 'Stand Aside · Await Structure Break';
    }
  })();

  const entryFieldLabel = resolved.isLimit
    ? 'Limit Entry'
    : resolved.isStop
    ? 'Stop Entry'
    : signalType === 'HOLD'
    ? 'Watch Trigger'
    : 'Entry Price';

  switch (signalType) {
    case 'BUY':
      return {
        tone: 'bullish' as const,
        textClass: 'text-emerald-400',
        iconBgClass: 'bg-emerald-500/12 text-emerald-400 border-emerald-500/25',
        Icon: ArrowUpRight,
        headline: resolved.label,
        isPending: resolved.isPending,
        executionHint,
        entryFieldLabel,
      };
    case 'SELL':
      return {
        tone: 'bearish' as const,
        textClass: 'text-rose-400',
        iconBgClass: 'bg-rose-500/12 text-rose-400 border-rose-500/25',
        Icon: ArrowDownRight,
        headline: resolved.label,
        isPending: resolved.isPending,
        executionHint,
        entryFieldLabel,
      };
    default:
      return {
        tone: 'neutral' as const,
        textClass: 'text-amber-400',
        iconBgClass: 'bg-amber-500/12 text-amber-400 border-amber-500/25',
        Icon: PauseCircle,
        headline: 'HOLD',
        isPending: false,
        executionHint,
        entryFieldLabel,
      };
  }
}

function parseNumericPrice(raw: string): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.-]/g, '');
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function formatPctDelta(from: number | null, to: number | null): string | null {
  if (from === null || to === null || from === 0) return null;
  const pct = ((to - from) / from) * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

function renderTechnicalAnalysis(text: string, signalType: SignalType): React.ReactNode[] {
  const emphasisPattern = /(invalidation|invalidated|veto(?:ed)?|unconfirmed|uncertain(?:ty)?|conflict(?:ing)?|risk|bearish|bullish|liquidity(?: sweep)?|sweep(?:ed)?|BOS|CHoCH|MSS|FVG|fair value gap|order block|support|resistance|displacement|rejection|retracement|breakout|breakdown|HOLD|BUY|SELL)/gi;
  const directionTerms = signalType === 'BUY'
    ? /^(bullish|buy)$/i
    : signalType === 'SELL'
    ? /^(bearish|sell)$/i
    : /^(hold)$/i;

  return text.split(emphasisPattern).map((part, index) => {
    if (!part || !emphasisPattern.test(part)) return part;
    emphasisPattern.lastIndex = 0;
    const isRisk = /^(invalidation|invalidated|veto(?:ed)?|unconfirmed|uncertain(?:ty)?|conflict(?:ing)?|risk)$/i.test(part);
    const isDirection = directionTerms.test(part);
    const tone = isRisk
      ? 'rounded bg-amber-400/10 px-1 font-semibold text-amber-300'
      : isDirection
      ? signalType === 'BUY'
        ? 'font-semibold text-emerald-300'
        : signalType === 'SELL'
        ? 'font-semibold text-rose-300'
        : 'font-semibold text-amber-300'
      : 'font-medium text-sky-200';
    return <span key={index} className={tone}>{part}</span>;
  });
}

export function SignalResult({
  signal,
  autoNarrationPending = false,
  onAutoNarrationHandled,
  voiceWorkspace = 'analyze',
  analysisMode = 'single',
  stages,
  progressPct,
  isRejected,
  isStopped,
  isLoading,
  isCompleting = false,
  error,
  selectedPair,
  selectedTimeframe,
  hasChart,
  onStopAnalysis,
  onTriggerUpload,
  onRetry,
  onClearSignal,
  onSaveHistory,
  isSavingHistory = false,
  isSavedToHistory = false,
  saveHistoryLabel = 'Save to History',
}: SignalResultProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [auditOpen, setAuditOpen] = useState<boolean>(false);
  const [showAllLevels, setShowAllLevels] = useState<boolean>(false);
  const keyLevelsRef = useRef<HTMLDivElement>(null);
  const auditTrailRef = useRef<HTMLDivElement>(null);
  const [liveQuoteState, setLiveQuoteState] = useState<{ pair: string; quote: { bid: string; ask: string; timestamp: string; source: string; stale: boolean } } | null>(null);
  const [quoteErrorState, setQuoteErrorState] = useState<{ pair: string; error: string } | null>(null);

  const activeQuotePair = signal?.detectedPair || selectedPair;
  const liveQuote = liveQuoteState?.pair === activeQuotePair ? liveQuoteState.quote : null;
  const quoteError = quoteErrorState?.pair === activeQuotePair ? quoteErrorState.error : null;

  useEffect(() => {
    const pair = activeQuotePair;
    if (!pair) return;
    let active = true;
    const loadQuote = async () => {
      try {
        const response = await fetch(`/api/market-quote?pair=${encodeURIComponent(pair)}`, { cache: 'no-store' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Live quote unavailable');
        if (active) {
          setLiveQuoteState({
            pair,
            quote: { bid: String(data.bid), ask: String(data.ask), timestamp: String(data.timestamp), source: String(data.source || 'Public market feed'), stale: Boolean(data.stale) },
          });
          setQuoteErrorState(null);
        }
      } catch (error) {
        if (active) setQuoteErrorState({ pair, error: error instanceof Error ? error.message : 'Live quote unavailable' });
      }
    };
    void loadQuote();
    const timer = window.setInterval(loadQuote, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [activeQuotePair]);

  useEffect(() => {
    if (!showAllLevels && !auditOpen) return;
    const collapseOutsideSection = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (showAllLevels && !keyLevelsRef.current?.contains(target)) setShowAllLevels(false);
      if (auditOpen && !auditTrailRef.current?.contains(target)) setAuditOpen(false);
    };
    document.addEventListener('pointerdown', collapseOutsideSection, true);
    return () => document.removeEventListener('pointerdown', collapseOutsideSection, true);
  }, [showAllLevels, auditOpen]);

  const handleCopyValue = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1600);
    } catch {
      // Clipboard API unavailable
    }
  };

  // 1. Live Model-Driven Progress Pipeline (including Step 1 Rejection or User Stop)
  if (isLoading || isCompleting || isRejected || isStopped) {
    return (
      <AnalysisProgress
        stages={stages}
        progressPct={progressPct}
        selectedPair={selectedPair}
        selectedTimeframe={selectedTimeframe}
        isRejected={isRejected}
        isStopped={isStopped}
        isCompleting={isCompleting}
        onStopAnalysis={onStopAnalysis}
        onResumeAnalysis={onRetry}
        onReplaceChart={onTriggerUpload}
      />
    );
  }

  // 2. Network / Server Error State
  if (error) {
    return (
      <div
        role="alert"
        className="rounded-2xl border border-rose-500/30 bg-[#111726] p-6"
      >
        <div className="flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-slate-100">
              Analysis Interrupted
            </h2>
            <p className="mt-1 break-words text-sm leading-relaxed text-slate-400">
              {error}
            </p>
            {hasChart && (
              <button
                type="button"
                onClick={onRetry}
                className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-xl bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-100 transition-colors hover:bg-slate-700 whitespace-nowrap"
              >
                Retry Chart Scan
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 3. Empty / Ready State (Desktop companion column only; hidden on mobile)
  if (!signal) {
    const isCrtReadyMode = analysisMode === 'top_down_crt';
    const readyPair = resolveTopDownTimeframePair(selectedTimeframe);
    const readyMacroTf = readyPair.macroTf;
    const readyExecTf = readyPair.executionTf;

    return (
      <div className="hidden lg:flex h-full flex-col justify-between rounded-2xl border border-slate-800/90 bg-[#111726]">
        <div className="p-6 sm:p-8">
          <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl border border-slate-800 bg-[#0D1320] text-sky-400">
            <ScanLine className="h-5 w-5" />
          </div>
          <h2 className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight text-slate-100">
            {isCrtReadyMode
              ? 'Top-Down CRT Execution Ticket'
              : 'Signal Execution Ticket'}
          </h2>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-400">
            {isCrtReadyMode
              ? `Upload both the ${readyMacroTf} Macro chart and the ${readyExecTf} Execution chart. ${readyMacroTf} dictates directional bias, CRT range validity, and macro liquidity targets; ${readyExecTf} refines entry timing and compresses stop-loss risk. If ${readyMacroTf} CRT is invalid, ${readyExecTf} signals are vetoed to HOLD.`
              : 'Upload a chart screenshot to start. The chart verification checks your upload first, streams each structural checkpoint live, and delivers a BUY, SELL, or HOLD signal with visual chart markup.'}
          </p>

          {!hasChart && (
            <button
              type="button"
              onClick={onTriggerUpload}
              className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-700/90 bg-[#0D1320] px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:text-white whitespace-nowrap"
            >
              {isCrtReadyMode
                ? `Upload ${readyMacroTf} & ${readyExecTf} Charts`
                : 'Upload Chart Screenshot'}
            </button>
          )}
        </div>

        <div className="border-t border-slate-800/80 px-0 py-5 sm:p-6">
          <p className="text-xs font-medium text-slate-400">
            {isCrtReadyMode
              ? 'Top-Down CRT Dominance Law'
              : 'Supported Signal Coverage'}
          </p>
          <div className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div>
              <span className="font-semibold text-slate-200">
                {isCrtReadyMode
                  ? `${readyMacroTf} Macro Dominates`
                  : 'Directional Execution'}
              </span>
              <p className="mt-0.5 text-slate-500">
                {isCrtReadyMode
                  ? 'CRT Range · Bias · TP1–TP3 Targets'
                  : 'Market, Limit & Stop Orders · SL & TP1–TP3'}
              </p>
            </div>
            <div>
              <span className="font-semibold text-slate-200">
                {isCrtReadyMode
                  ? `${readyExecTf} Execution Microscope`
                  : 'Stand Aside Discipline'}
              </span>
              <p className="mt-0.5 text-slate-500">
                {isCrtReadyMode
                  ? 'CHoCH Trigger · Tight SL · Hard Veto'
                  : 'HOLD with key breakout watch level'}
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 4. Legacy non-chart guard fallback
  if (!signal.isValidChart) {
    return (
      <div className="rounded-2xl border border-amber-500/30 bg-[#111726] p-6">
        <div className="flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Unrecognized Chart Image
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-400">
              {signal.validationMessage ||
                'The uploaded image does not appear to be a financial price chart. Upload a clear candlestick or bar chart with a visible price scale.'}
            </p>
          </div>
        </div>
      </div>
    );
  }

  // 5. Populated Signal Execution Ticket
  const meta = getSignalMeta(
    signal.signalType,
    signal.orderType,
    signal.executionCategory
  );
  const DirectionIcon = meta.Icon;
  const entryNum = parseNumericPrice(signal.entryPrice);
  const slNum = parseNumericPrice(signal.stopLoss);
  const crt = signal.analysisMode === 'top_down_crt' ? signal.crtContext : undefined;
  const isTopDownCrt = Boolean(crt);
  const macroTfLabel = crt?.macroTimeframe || 'H1';
  const execTfLabel = crt?.executionTimeframe || 'M5';

  const executionSubtitle =
    isTopDownCrt && signal.signalType === 'HOLD'
      ? !crt?.h1CrtValid || crt.h1Bias === 'NEUTRAL'
        ? `Stand Aside · ${macroTfLabel} CRT Setup Invalid (Veto Active)`
        : `Stand Aside · Await ${execTfLabel} Trigger Aligned with ${macroTfLabel}`
      : isTopDownCrt
      ? `${meta.executionHint} · ${macroTfLabel} Bias + ${execTfLabel} Tight Risk`
      : meta.executionHint;

  const fullTicketLines = [
    `TRACEFX LENS SIGNAL — ${signal.detectedPair} (${signal.detectedTimeframe})`,
    ...(crt
      ? [
          `Mode: Top-Down CRT (${macroTfLabel} Dominates -> ${execTfLabel} Execution)`,
          `${macroTfLabel} CRT Bias: ${crt.h1Bias} (${crt.h1CrtValid ? 'Valid CRT' : 'Invalid — Hard Veto'})`,
          ...(crt.crtRangeLow || crt.crtEquilibrium || crt.crtRangeHigh
            ? [
                `${macroTfLabel} CRT Range: Low ${crt.crtRangeLow || '—'} · 50% EQ ${
                  crt.crtEquilibrium || '—'
                } · High ${crt.crtRangeHigh || '—'}`,
              ]
            : []),
          `${macroTfLabel} Sweep: ${crt.crtSweepStatus}`,
          `${execTfLabel} Trigger: ${crt.m5ExecutionTrigger}`,
          `Dominance Verdict: ${crt.alignmentVerdict}`,
        ]
      : []),
    `Order Type: ${meta.headline} (${signal.executionCategory})`,
    `Current Market: ${signal.currentMarketPrice}`,
    `${meta.entryFieldLabel}: ${signal.entryPrice}`,
    `Stop Loss: ${signal.stopLoss}`,
    `Take Profit 1: ${signal.takeProfit1}`,
    `Take Profit 2: ${signal.takeProfit2}`,
    `Take Profit 3: ${signal.takeProfit3}`,
    ...(signal.preferredTakeProfit ? [`Recommended Main Target: TP${signal.preferredTakeProfit}`, `Reason: ${signal.preferredTakeProfitReason || 'Selected by model'}`] : []),
    `Risk / Reward: ${signal.riskRewardRatio}`,
    `Trigger: ${signal.entryTriggerNote}`,
  ];
  const fullTicketText = fullTicketLines.join('\n');

  const pairMismatch =
    signal.detectedPair &&
    signal.detectedPair.replace(/[^A-Z0-9]/gi, '').toUpperCase() !==
      selectedPair.replace(/[^A-Z0-9]/gi, '').toUpperCase();

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
      className="overflow-hidden border-0 bg-transparent shadow-none"
    >
      {/* Signal Hero Header — shared visual language with TradingView setup card */}
      <div className="relative overflow-hidden border-b border-slate-800/70 bg-transparent px-0 pb-5 pt-2 sm:pb-6">
        <div className="pointer-events-none absolute -right-16 -top-24 h-56 w-56 rounded-full bg-emerald-400/[0.06] blur-3xl" />
        <div className="relative">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="font-[family-name:var(--font-mono)] text-xs font-semibold tracking-[0.28em] text-slate-300 sm:text-sm">{signal.detectedPair}</p>
              <p className="mt-1.5 text-[10px] font-medium uppercase tracking-[0.18em] text-slate-500">
                {signal.detectedTimeframe} <span className="px-1 text-slate-700">/</span> {signal.executionCategory}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-slate-400 sm:text-xs">Confidence</p>
              <p title="Model-estimated setup quality based on technical confluence; not a win-probability forecast" className={`mt-1 font-[family-name:var(--font-mono)] text-3xl font-bold leading-none tracking-tight tabular-nums sm:text-4xl ${typeof signal.signalConfidence !== 'number' ? 'text-slate-500' : signal.signalConfidence >= 80 ? 'text-emerald-400' : signal.signalConfidence >= 65 ? 'text-sky-400' : 'text-amber-400'}`}>
                {typeof signal.signalConfidence === 'number' ? `${signal.signalConfidence}%` : '—'}
              </p>
              <p className="mt-1 text-[9px] uppercase tracking-[0.16em] text-slate-600">R:R {signal.riskRewardRatio}</p>
            </div>
          </div>

          <div className="mt-3 flex items-end justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="flex items-center gap-2">
                  <DirectionIcon className={`h-7 w-7 sm:h-9 sm:w-9 ${meta.textClass}`} strokeWidth={2.4} />
                  <h2 className={`font-[family-name:var(--font-display)] font-extrabold leading-none tracking-tight ${meta.isPending ? 'text-3xl sm:text-4xl' : 'text-4xl sm:text-5xl'} ${meta.textClass}`}>{meta.headline}</h2>
                </div>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-400">{executionSubtitle}</p>
              {signal.entryTriggerNote && <p className="mt-1 text-xs leading-relaxed text-slate-500">{signal.entryTriggerNote}</p>}
            </div>
            <div className="shrink-0 self-start -translate-y-2 text-right">
              {signal.modelRoute && <span title={(signal.modelRoute === 'GS' || signal.modelRoute === 'GA') ? (signal.modelRoute === 'GA' ? 'GPT 6.3 Astra' : 'GPT 6.1 Sol') : signal.modelRoute === 'HY' ? 'Retired model (legacy signal)' : signal.modelRoute === 'GM' ? 'Gemma 4 26B A4B via Cloudflare Workers' : signal.modelRoute === 'QW' ? 'Qwen 3.8 27B via Cloudflare Workers' : signal.modelRoute === 'QM' ? 'Qwen3.8 Max via xKiro' : signal.modelRoute === 'NV1' || signal.modelRoute === 'NV2' ? 'Retired model (legacy signal)' : 'Fallback model route (Gemini)'} className={`mb-1.5 ml-auto flex h-6 w-6 items-center justify-center rounded-full border text-[9px] font-bold tracking-tight ${(signal.modelRoute === 'GS' || signal.modelRoute === 'GA') ? 'border-sky-400/45 bg-sky-400/10 text-sky-300' : signal.modelRoute === 'QM' ? 'border-emerald-400/45 bg-emerald-400/10 text-emerald-300' : signal.modelRoute === 'GM' ? 'border-violet-400/45 bg-violet-400/10 text-violet-300' : signal.modelRoute === 'HY' ? 'border-slate-500/45 bg-slate-500/10 text-slate-400' : 'border-amber-400/45 bg-amber-400/10 text-amber-300'}`} >{signal.modelRoute}</span>}

            </div>
          </div>

          <div className="mt-5 h-2 overflow-hidden rounded-full bg-slate-800/90 ring-1 ring-inset ring-white/[0.04]" role="meter" aria-label="Setup confidence" aria-valuemin={0} aria-valuemax={99} aria-valuenow={typeof signal.signalConfidence === 'number' ? signal.signalConfidence : 0}>
            <motion.div initial={{ width: 0 }} animate={{ width: `${typeof signal.signalConfidence === 'number' ? Math.min(99, Math.max(1, signal.signalConfidence)) : 0}%` }} transition={{ duration: 0.8, ease: 'easeOut' }} className={`h-full rounded-full ${signal.signalType === 'SELL' ? 'bg-gradient-to-r from-rose-500 via-rose-400 to-rose-300' : signal.signalType === 'HOLD' ? 'bg-gradient-to-r from-amber-500 via-amber-400 to-amber-300' : 'bg-gradient-to-r from-emerald-500 via-emerald-400 to-emerald-300'}`} />
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[9px] font-medium uppercase tracking-[0.14em] text-slate-600"><span>Lower confluence</span><span>Stronger confluence</span></div>

          <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-4">
            {onSaveHistory ? (
              <button
                type="button"
                onClick={onSaveHistory}
                disabled={isSavingHistory || isSavedToHistory}
                aria-label={isSavedToHistory ? 'Saved' : saveHistoryLabel}
                title={isSavedToHistory ? 'Saved' : saveHistoryLabel}
                className={`flex min-h-[36px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-all disabled:cursor-default disabled:opacity-75 ${
                  isSavedToHistory
                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                    : 'border-sky-500/35 bg-sky-500/10 text-sky-200 hover:border-sky-400/60 hover:bg-sky-500/15'
                }`}
              >
                {isSavedToHistory ? <CheckCircle2 className="h-3.5 w-3.5" /> : <BookmarkPlus className={`h-3.5 w-3.5 ${isSavingHistory ? 'animate-pulse' : ''}`} />}
                <span>{isSavingHistory ? 'Saving…' : isSavedToHistory ? 'Saved' : saveHistoryLabel}</span>
              </button>
            ) : (
              <Link href="/history" className="flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700/70 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-300 transition-all hover:border-slate-600 hover:text-white"><History className="h-3.5 w-3.5 text-sky-400" /><span>History</span></Link>
            )}
            <button type="button" onClick={() => handleCopyValue('full-ticket', fullTicketText)} className="flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700/70 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-300 transition-all hover:border-slate-600 hover:text-white">{copiedKey === 'full-ticket' ? <><ClipboardCheck className="h-3.5 w-3.5 text-emerald-400" /><span>Copied</span></> : <><Copy className="h-3.5 w-3.5 text-slate-400" /><span>Copy Ticket</span></>}</button>
            {onClearSignal && (
              <button type="button" onClick={onClearSignal} className="flex min-h-[36px] items-center gap-1.5 rounded-lg bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 transition-all hover:bg-rose-500/20 hover:text-rose-200">
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear</span>
              </button>
            )}
            <TraceFxVoice signal={signal} workspace={voiceWorkspace} autoPlay={autoNarrationPending} onAutoPlayHandled={onAutoNarrationHandled} />
          </div>
        </div>
      </div>

      {/* Primary Execution Coordinates: Current Price · Entry · Stop Loss */}
      <div className="grid grid-cols-1 divide-y divide-slate-800/80 border-t border-slate-800/80 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {/* Current Price */}
        <div className="flex flex-col justify-center gap-3 px-0 py-4 sm:col-span-1 sm:p-5">
          <div className="text-lg font-semibold text-slate-200">Current Market</div>
          {liveQuote ? (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-rose-300">Bid</div>
                  <div className="mt-1 break-all font-[family-name:var(--font-mono)] text-2xl sm:text-3xl font-bold text-slate-100 tabular-nums">{liveQuote.bid}</div>
                </div>
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-sky-300">Ask</div>
                  <div className="mt-1 break-all font-[family-name:var(--font-mono)] text-2xl sm:text-3xl font-bold text-slate-100 tabular-nums">{liveQuote.ask}</div>
                </div>
              </div>
              <div className={`mt-2 text-[10px] ${liveQuote.stale ? 'text-amber-300' : 'text-slate-500'}`}>
                {liveQuote.stale ? 'Quote may be delayed' : 'Live quote'} · {liveQuote.source}
              </div>
            </div>
          ) : (
            <div>
              <div className="font-[family-name:var(--font-mono)] text-2xl sm:text-3xl font-bold text-slate-100 tabular-nums">{signal.currentMarketPrice}</div>
              <div className="mt-1 text-[11px] text-amber-300">{quoteError || 'Waiting for live Bid/Ask quote…'} · Chart reference shown</div>
            </div>
          )}
        </div>

        {/* Entry Point */}
        <div className="flex items-center justify-between px-0 py-4 sm:p-5">
          <div>
            <div className="text-xs font-medium text-sky-400">
              {signal.signalType === 'HOLD'
                ? 'Watch Trigger'
                : isTopDownCrt
                ? `${execTfLabel} ${meta.entryFieldLabel}`
                : meta.entryFieldLabel}
            </div>
            <div className="mt-0.5 font-[family-name:var(--font-mono)] text-lg sm:text-xl font-semibold text-white tabular-nums">
              {signal.entryPrice}
            </div>
          </div>
          <button
            type="button"
            onClick={() => handleCopyValue('entry', signal.entryPrice)}
            aria-label="Copy entry price"
            className="flex min-h-[44px] min-w-[44px] -mr-2 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-800/60 hover:text-slate-100"
          >
            {copiedKey === 'entry' ? (
              <Check className="h-4 w-4 text-emerald-400" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Stop Loss Exit */}
        <div className="flex items-center justify-between px-0 py-4 sm:p-5">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-rose-400">
              <span>{isTopDownCrt ? `${execTfLabel} Tight Stop` : 'Stop Loss'}</span>
              {formatPctDelta(entryNum, slNum) && (
                <span className="font-[family-name:var(--font-mono)] text-[11px] text-slate-500 tabular-nums">
                  {formatPctDelta(entryNum, slNum)}
                </span>
              )}
            </div>
            <div className="mt-0.5 font-[family-name:var(--font-mono)] text-lg sm:text-xl font-semibold text-rose-300 tabular-nums">
              {signal.stopLoss}
            </div>
          </div>
          <button
            type="button"
            onClick={() => handleCopyValue('sl', signal.stopLoss)}
            aria-label="Copy stop loss price"
            className="flex min-h-[44px] min-w-[44px] -mr-2 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-800/60 hover:text-slate-100"
          >
            {copiedKey === 'sl' ? (
              <Check className="h-4 w-4 text-emerald-400" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>


      {/* Take-Profit Exit Targets */}
      <div className="border-t border-slate-800/80 px-0 py-5 sm:px-0 sm:py-6">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-300">{isTopDownCrt ? `${macroTfLabel} Macro Draw on Liquidity Targets` : 'Take-Profit Exit Targets'}</h3>
          <span className="text-xs text-slate-500">Tap level to copy</span>
        </div>
        <div className="divide-y divide-slate-800/70">
          {[
            { key: 'tp1', code: 'TP 1', role: isTopDownCrt ? `${macroTfLabel} CRT 50% Equilibrium / Internal Target` : 'Conservative Partial Exit', price: signal.takeProfit1, number: 1 },
            { key: 'tp2', code: 'TP 2', role: isTopDownCrt ? `Opposing ${macroTfLabel} CRT Range Extreme` : 'Primary Structural Target', price: signal.takeProfit2, number: 2 },
            { key: 'tp3', code: 'TP 3', role: isTopDownCrt ? `External ${macroTfLabel} Draw on Liquidity` : 'Extended Runner Objective', price: signal.takeProfit3, number: 3 },
          ].map((tp) => {
            const tpNum = parseNumericPrice(tp.price);
            const delta = formatPctDelta(entryNum, tpNum);
            const isPreferred = signal.preferredTakeProfit === tp.number;
            return (
              <div key={tp.key} className={`flex min-h-[52px] items-center justify-between gap-3 py-2 ${isPreferred ? 'rounded-lg bg-emerald-500/[0.06] px-2 ring-1 ring-inset ring-emerald-400/40' : ''}`}>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-[family-name:var(--font-mono)] text-xs font-semibold text-emerald-400 tabular-nums">{tp.code}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="truncate text-xs text-slate-400">{tp.role}</span>
                    {isPreferred && <span className="rounded-full bg-emerald-400/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-emerald-300">Use this</span>}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {delta && <span className="hidden sm:inline font-[family-name:var(--font-mono)] text-xs text-slate-500 tabular-nums">{delta}</span>}
                  <span className="font-[family-name:var(--font-mono)] text-base font-semibold text-emerald-300 tabular-nums">{tp.price}</span>
                  <button type="button" onClick={() => handleCopyValue(tp.key, tp.price)} aria-label={`Copy ${tp.code} price`} className="flex min-h-[44px] min-w-[44px] -mr-2 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-800/60 hover:text-slate-100">
                    {copiedKey === tp.key ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>


      {signal.visionVerification && (() => {
        const vv = signal.visionVerification;
        const items: Array<{ key: string; label: string; className?: string }> = [];
        if (vv.rulerCalibrated) items.push({ key: 'ruler', label: vv.rightEdgeZoomed ? 'Ruler + 2× Axis Calibrated' : '0..1000 Ruler Calibrated' });
        if ((vv.subPanesDetected ?? 0) > 0) items.push({ key: 'subpane', label: `${vv.subPanesDetected} Sub-Pane Split` });
        if (vv.ohlcMode === 'disabled') items.push({ key: 'ohlc-off', label: 'Screenshot Vision Only', className: 'text-slate-400' });
        else if (vv.ohlcSynced) { const ageTag = typeof vv.ohlcAgeSeconds === 'number' && vv.ohlcAgeSeconds <= 90 ? ` · ${vv.ohlcAgeSeconds}s` : ''; items.push({ key: 'ohlc', label: `${vv.ohlcMode === 'atr_spot_only' ? 'Spot + ATR Buffer' : 'Live Spot OHLC'}${ageTag}${vv.ohlcAtr ? ` (ATR ${vv.ohlcAtr})` : ''}`, className: vv.ohlcMode === 'atr_spot_only' ? 'text-amber-400/90' : 'text-sky-400/90' }); }
        if (vv.macroSynced && signal.macroContext) { const mc = signal.macroContext; const macroParts: string[] = []; if (mc.dxy) macroParts.push(`DXY ${mc.dxy.value}`); if (mc.us10y) macroParts.push(`US10Y ${mc.us10y.value}`); if (macroParts.length) items.push({ key: 'macro', label: macroParts.join(' · '), className: mc.signalAlignment === 'tailwind' ? 'text-emerald-400/90' : mc.signalAlignment === 'headwind' ? 'text-rose-400/90' : 'text-slate-300' }); }
        if (vv.selfChecked) items.push({ key: 'selfcheck', label: '2-Pass Verified', className: 'text-emerald-400/90' });
        if (!items.length) return null;
        return <div className="border-b border-slate-800/80 bg-[#0D1423]/80 px-0 py-2.5"><div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500 tabular-nums">{items.map((item, idx) => <React.Fragment key={item.key}>{idx > 0 && <span aria-hidden="true">·</span>}<span className={item.className}>{item.label}</span></React.Fragment>)}</div></div>;
      })()}

      {pairMismatch && <p className="border-b border-amber-500/20 bg-amber-500/[0.04] px-0 py-2.5 text-xs text-amber-400">Note: Chart visual displays {signal.detectedPair} while dropdown was set to {selectedPair}. Levels match the visible chart axis.</p>}
      {/* Top-Down CRT Hierarchy: H1 Dominates Bias & Targets -> M5 Executes Entry & Risk */}
      {crt && (
        <div className="border-t border-slate-800/80 px-0 py-5 sm:px-0 sm:py-6">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="font-semibold text-slate-200">
              Top-Down CRT Hierarchy
            </span>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span
              className={`font-[family-name:var(--font-mono)] font-semibold tabular-nums ${
                !crt.h1CrtValid || crt.h1Bias === 'NEUTRAL'
                  ? 'text-amber-400'
                  : crt.h1Bias === 'BULLISH'
                  ? 'text-emerald-400'
                  : 'text-rose-400'
              }`}
            >
              {crt.macroTimeframe} {crt.h1Bias}
            </span>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span
              className={
                crt.h1CrtValid ? 'text-emerald-400/90' : 'text-amber-400/95'
              }
            >
              {crt.h1CrtValid
                ? `Valid ${macroTfLabel} CRT Setup`
                : `Invalid ${macroTfLabel} CRT · ${execTfLabel} Vetoed`}
            </span>
          </div>

          {(crt.crtRangeLow || crt.crtEquilibrium || crt.crtRangeHigh) && (
            <div className="mt-3.5 grid grid-cols-3 divide-x divide-slate-800/80 border-y border-slate-800/70 py-2.5">
              <div className="pr-3">
                <div className="text-[11px] text-slate-500">
                  {macroTfLabel} CRT Low
                </div>
                <div className="mt-0.5 font-[family-name:var(--font-mono)] text-xs sm:text-sm font-semibold text-slate-200 tabular-nums">
                  {crt.crtRangeLow || '—'}
                </div>
              </div>
              <div className="px-3">
                <div className="text-[11px] text-slate-500">50% Equilibrium</div>
                <div className="mt-0.5 font-[family-name:var(--font-mono)] text-xs sm:text-sm font-semibold text-sky-300 tabular-nums">
                  {crt.crtEquilibrium || '—'}
                </div>
              </div>
              <div className="pl-3">
                <div className="text-[11px] text-slate-500">
                  {macroTfLabel} CRT High
                </div>
                <div className="mt-0.5 font-[family-name:var(--font-mono)] text-xs sm:text-sm font-semibold text-slate-200 tabular-nums">
                  {crt.crtRangeHigh || '—'}
                </div>
              </div>
            </div>
          )}

          <div className="mt-3.5 space-y-2 text-xs leading-relaxed">
            <div>
              <span className="font-semibold text-slate-200">
                {crt.macroTimeframe} Macro (Direction &amp; Targets):{' '}
              </span>
              <span className="text-slate-300">{crt.crtSweepStatus}</span>
            </div>
            <div>
              <span className="font-semibold text-slate-200">
                {crt.executionTimeframe} Execution (Trigger &amp; Tight Risk):{' '}
              </span>
              <span className="text-slate-300">{crt.m5ExecutionTrigger}</span>
            </div>
            <div>
              <span className="font-semibold text-slate-200">
                Dominance Verdict:{' '}
              </span>
              <span
                className={
                  !crt.h1CrtValid || signal.signalType === 'HOLD'
                    ? 'text-amber-300'
                    : 'text-emerald-300'
                }
              >
                {crt.alignmentVerdict}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Intermarket Macro Correlation Filter: Live DXY & US10Y Treasury Yield */}
      {signal.macroContext && (signal.macroContext.dxy || signal.macroContext.us10y) && (
        <div className="border-t border-slate-800/80 px-0 py-5 sm:px-0 sm:py-6">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="font-semibold text-slate-200">
              Intermarket Macro Filter
            </span>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="text-slate-400">
              {signal.macroContext.sensitivityLabel}
            </span>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span
              className={`font-semibold ${
                signal.macroContext.signalAlignment === 'tailwind'
                  ? 'text-emerald-400'
                  : signal.macroContext.signalAlignment === 'headwind'
                  ? 'text-rose-400'
                  : signal.macroContext.signalAlignment === 'mixed'
                  ? 'text-amber-400'
                  : 'text-slate-300'
              }`}
            >
              {signal.macroContext.alignmentLabel}
            </span>
          </div>

          <div className="mt-3.5 grid grid-cols-1 divide-y divide-slate-800/80 border-y border-slate-800/70 py-2.5 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            {/* Column 1: DXY Dollar Index */}
            <div className="pb-2.5 sm:pb-0 sm:pr-3">
              <div className="text-[11px] text-slate-500">DXY Dollar Index</div>
              {signal.macroContext.dxy ? (
                <>
                  <div className="mt-0.5 flex items-baseline gap-1.5 font-[family-name:var(--font-mono)] tabular-nums">
                    <span className="text-xs sm:text-sm font-semibold text-slate-100">
                      {signal.macroContext.dxy.value}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        signal.macroContext.dxy.changeLabel.startsWith('+')
                          ? 'text-emerald-400'
                          : signal.macroContext.dxy.changeLabel.startsWith('-')
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {signal.macroContext.dxy.changeLabel}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                    H1 {signal.macroContext.dxy.h1Bias} · M5 {signal.macroContext.dxy.m5Impulse}
                  </div>
                </>
              ) : (
                <div className="mt-0.5 text-xs text-slate-500">Unavailable</div>
              )}
            </div>

            {/* Column 2: US10Y Treasury Yield */}
            <div className="py-2.5 sm:px-3 sm:py-0">
              <div className="text-[11px] text-slate-500">US10Y Treasury Yield</div>
              {signal.macroContext.us10y ? (
                <>
                  <div className="mt-0.5 flex items-baseline gap-1.5 font-[family-name:var(--font-mono)] tabular-nums">
                    <span className="text-xs sm:text-sm font-semibold text-slate-100">
                      {signal.macroContext.us10y.value}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        signal.macroContext.us10y.changeLabel.startsWith('+')
                          ? 'text-emerald-400'
                          : signal.macroContext.us10y.changeLabel.startsWith('-')
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {signal.macroContext.us10y.changeLabel}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                    H1 {signal.macroContext.us10y.h1Bias} · M5 {signal.macroContext.us10y.m5Impulse}
                  </div>
                </>
              ) : (
                <div className="mt-0.5 text-xs text-slate-500">Unavailable</div>
              )}
            </div>

            {/* Column 3: Implied Pair Pressure */}
            <div className="pt-2.5 sm:pl-3 sm:pt-0">
              <div className="text-[11px] text-slate-500">
                {signal.detectedPair} Macro Pressure
              </div>
              <div
                className={`mt-0.5 font-[family-name:var(--font-mono)] text-xs sm:text-sm font-semibold tabular-nums ${
                  signal.macroContext.pairImpliedBias === 'BULLISH'
                    ? 'text-emerald-400'
                    : signal.macroContext.pairImpliedBias === 'BEARISH'
                    ? 'text-rose-400'
                    : 'text-slate-300'
                }`}
              >
                {signal.macroContext.sensitivityProfile === 'usd_neutral_cross'
                  ? 'USD-NEUTRAL'
                  : signal.macroContext.pairImpliedBias}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                {signal.macroContext.alignmentLabel}
              </div>
            </div>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-slate-300">
            {signal.macroContext.summary}
          </p>
        </div>
      )}

      {/* Structural Rationale & Key Levels */}
      <div className="border-t border-slate-800/80 px-0 py-5 sm:px-0 sm:py-6 space-y-5">
        <section className="py-1">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-400/10 text-sky-300">
              <ScanLine className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold tracking-wide text-slate-100 sm:text-base">Technical Confluence</h3>
                <span className="rounded-full bg-sky-400/[0.08] px-2 py-0.5 text-[9px] font-semibold uppercase tracking-[0.14em] text-sky-300">Integrated Analysis</span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">How the market evidence supports — or challenges — this setup</p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <span className="rounded-lg bg-white/[0.04] px-2.5 py-1.5 text-[10px] font-medium text-slate-300">{signal.marketStructure}</span>
            <span className="rounded-lg bg-sky-400/[0.06] px-2.5 py-1.5 text-[10px] font-medium text-sky-200">{signal.confidenceSummary}</span>
          </div>

          <div className="mt-4">
            <p className="max-w-none text-[14px] leading-[1.85] text-slate-200 whitespace-pre-line sm:text-[15px]">
              {renderTechnicalAnalysis(signal.technicalRationale.filter(Boolean).join('\n\n'), signal.signalType)}
            </p>
          </div>
        </section>

        {signal.keyLevels.length > 0 && (
          <div ref={keyLevelsRef} className="border-t border-slate-800/70 pt-4">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-300">
                Additional Key Levels
              </h3>

            </div>

            {signal.keyLevels.length > 0 && (
              <>
                <div className="divide-y divide-slate-800/60">
                  {(showAllLevels
                    ? signal.keyLevels
                    : signal.keyLevels.slice(0, 6)
                  ).map((lvl, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between py-2 text-xs"
                    >
                      <div className="min-w-0 pr-3">
                        <span className="text-slate-200">{lvl.label}</span>
                        <span className="mx-1.5 text-slate-600" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-slate-500">{lvl.role}</span>
                      </div>
                      <span className="font-[family-name:var(--font-mono)] font-medium text-slate-200 tabular-nums shrink-0">
                        {lvl.price}
                      </span>
                    </div>
                  ))}
                </div>

                {signal.keyLevels.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setShowAllLevels((prev) => !prev)}
                    className="mt-2 inline-flex min-h-[36px] items-center gap-1 text-xs font-medium text-sky-400 transition-colors hover:text-sky-300 whitespace-nowrap"
                  >
                    <span>
                      {showAllLevels
                        ? 'Show fewer levels'
                        : `Show all ${signal.keyLevels.length} mapped levels`}
                    </span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform duration-150 ${
                        showAllLevels ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {signal.invalidationCondition && (
          <div className="flex items-start gap-3 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-3.5 py-3">
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-amber-400/20 bg-amber-400/10 text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-amber-300">What invalidates this setup</p>
              <p className="mt-1 text-xs leading-relaxed text-slate-300">{signal.invalidationCondition}</p>
            </div>
          </div>
        )}

        {/* Collapsible Live Verification Log */}
        {signal.auditTrail && signal.auditTrail.length > 0 && (
          <div ref={auditTrailRef} className="border-t border-slate-800/70 pt-2">
            <button
              type="button"
              onClick={() => setAuditOpen((prev) => !prev)}
              className="flex min-h-[44px] w-full items-center justify-between text-left text-xs font-medium text-slate-400 transition-colors hover:text-slate-200"
            >
              <span>
                Verification Trail ({signal.auditTrail.length}/5 Stages Approved)
              </span>
              <ChevronDown
                className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
                  auditOpen ? 'rotate-180 text-sky-400' : ''
                }`}
              />
            </button>

            {auditOpen && (
              <div className="mt-2 space-y-2.5 pb-1">
                {signal.auditTrail.map((item) => (
                  <div key={item.step} className="flex items-start gap-2.5 text-xs">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    <div>
                      <span className="font-medium text-slate-200">
                        {item.title}:{' '}
                      </span>
                      <span className="text-slate-400">{item.finding}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </motion.div>
  );
}
