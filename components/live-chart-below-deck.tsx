'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import {
  Activity,
  ChevronDown,
  Layers,
  LoaderCircle,
  Radar,
  RotateCcw,
  Sparkles,
  Square,
} from 'lucide-react';
import {
  formatStructurePrice,
  type MarketStructureSnapshot,
  type StructureFinding,
} from '@/lib/live-market-structure';
import type {
  MonitorLogEntry,
  MonitorMinConfidence,
  MonitorStatus,
  MonitorTelegramOutcome,
  MonitorThesis,
  MonitorThesisStatus,
  MonitorTriggerSource,
  MonitorWatchCondition,
} from '@/lib/live-market-monitor';
import type {
  StrategyMode,
  SupplyDemandSnapshot,
  SupplyDemandZone,
} from '@/lib/live-supply-demand';
import type { TradingSignalResponse } from '@/lib/trading-data';
import { SignalResult } from '@/components/signal-result';

type SndFilter = 'all' | 'demand' | 'supply' | 'fresh' | 'flips';
type MsFilter = 'all' | 'structure' | 'zones' | 'liquidity';

interface LiveChartBelowDeckProps {
  pair: string;
  timeframe: string;
  precision: number;
  strategyMode: StrategyMode;
  showOddsScore: boolean;
  barCount: number;
  structure: MarketStructureSnapshot | null;
  sndSnapshot: SupplyDemandSnapshot | null;
  signal: TradingSignalResponse | null;
  autoNarrationPending: boolean;
  onAutoNarrationHandled: () => void;
  generatedAt: string | null;
  onSaveHistory: () => void;
  isSavingHistory: boolean;
  isSavedToHistory: boolean;
  isGenerating: boolean;
  signalError: string | null;
  snapshotError: string | null;
  onPrimaryAction: () => void;
  onRequestClearSignal: () => void;
  onRetrySignal: () => void;
  monitorEnabled: boolean;
  monitorStatus: MonitorStatus;
  monitorLastTrigger: string | null;
  monitorCountdown: string;
  monitorEvalCount: number;
  monitorAlertsSent: number;
  monitorMinConfidence: MonitorMinConfidence;
  monitorNotice: string | null;
  monitorLog: MonitorLogEntry[];
  monitorThesis: MonitorThesis | null;
  onToggleMonitor: () => void;
  onChangeMinConfidence: (next: MonitorMinConfidence) => void;
  onClearMonitorLog: () => void;
  onResetMonitorThesis: () => void;
}

function formatDistanceLabel(
  distance: number,
  atr: number,
  precision: number,
  midPrice: number,
  lastPrice: number,
): string {
  if (!Number.isFinite(distance)) return '—';
  const abs = Math.abs(distance);
  if (abs === 0) return 'In zone';
  const prefix = midPrice < lastPrice ? 'Below' : 'Above';
  if (atr > 0) {
    return `${prefix} ${(abs / atr).toFixed(1)}× ATR`;
  }
  return `${prefix} ${formatStructurePrice(abs, precision)}`;
}

function formatRelativeTime(timestampMs: number | undefined): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const mins = String(date.getUTCMinutes()).padStart(2, '0');
  return `${month}/${day} ${hours}:${mins} UTC`;
}

function formatFindingLevel(
  finding: StructureFinding,
  precision: number,
): string {
  if (
    typeof finding.zoneLow === 'number' &&
    typeof finding.zoneHigh === 'number' &&
    finding.zoneHigh > finding.zoneLow
  ) {
    return `${formatStructurePrice(finding.zoneLow, precision)}–${formatStructurePrice(finding.zoneHigh, precision)}`;
  }
  if (typeof finding.price === 'number') {
    return formatStructurePrice(finding.price, precision);
  }
  return '—';
}

function classifyFindingGroup(kind: StructureFinding['kind']): MsFilter {
  if (kind === 'BOS' || kind === 'CHoCH') return 'structure';
  if (
    kind === 'Order Block' ||
    kind === 'Breaker Block' ||
    kind === 'FVG' ||
    kind === 'IFVG' ||
    kind === 'BPR'
  ) {
    return 'zones';
  }
  return 'liquidity';
}

function clampPct(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function FilterTabs<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<{ id: T; text: string; count?: number }>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-[#0D1320] p-1"
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.id)}
            className={`inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md px-3 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 ${
              active
                ? 'bg-slate-800 text-slate-100'
                : 'text-slate-400 hover:bg-slate-800/40 hover:text-slate-200'
            }`}
          >
            <span>{opt.text}</span>
            {typeof opt.count === 'number' && (
              <span
                className={`font-[family-name:var(--font-mono)] text-[11px] tabular-nums ${
                  active ? 'text-sky-300' : 'text-slate-500'
                }`}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function RangeBar({
  percentile,
  lowLabel,
  highLabel,
  markerLabel,
}: {
  percentile: number | null;
  lowLabel: string;
  highLabel: string;
  markerLabel: string;
}) {
  const pct = clampPct(percentile);
  if (pct === null) return null;
  return (
    <div className="mt-2.5">
      <div
        role="meter"
        aria-label={markerLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        className="relative h-1.5 w-full rounded-full bg-slate-800"
      >
        <div className="absolute inset-0 rounded-full bg-gradient-to-r from-emerald-500/70 via-sky-400/60 to-rose-500/70 opacity-35" />
        <span
          className="absolute top-1/2 h-3 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-slate-100"
          style={{ left: `${pct}%` }}
        />
      </div>
      <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
        <span>{lowLabel}</span>
        <span>{highLabel}</span>
      </div>
    </div>
  );
}

function formatLogTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss} UTC`;
}

function getMonitorStatusDisplay(status: MonitorStatus): { label: string; className: string } {
  switch (status) {
    case 'watching':
      return { label: 'Watching', className: 'text-emerald-400' };
    case 'evaluating':
      return { label: 'Evaluating…', className: 'text-sky-300' };
    case 'cooldown':
      return { label: 'Cooldown', className: 'text-amber-300' };
    case 'stale':
      return { label: 'Market stale', className: 'text-amber-300' };
    case 'paused':
      return { label: 'Paused', className: 'text-slate-300' };
    default:
      return { label: 'Off', className: 'text-slate-400' };
  }
}

function getTelegramOutcomeDisplay(outcome: MonitorTelegramOutcome): { label: string; className: string } {
  switch (outcome) {
    case 'sent':
      return { label: 'Sent', className: 'text-emerald-400' };
    case 'sent_invalidated':
      return { label: 'Sent (Invalidated)', className: 'text-rose-400' };
    case 'sent_flipped':
      return { label: 'Sent (Flipped)', className: 'text-amber-300' };
    case 'quiet':
      return { label: 'Quiet (HOLD)', className: 'text-slate-500' };
    case 'duplicate':
      return { label: 'Duplicate skipped', className: 'text-amber-300' };
    case 'below_gate':
      return { label: 'Below gate', className: 'text-amber-300' };
    case 'failed':
      return { label: 'Failed', className: 'text-rose-400' };
    default:
      return { label: 'Error', className: 'text-rose-400' };
  }
}

function getTriggerSourceLabel(source: MonitorTriggerSource): string {
  switch (source) {
    case 'initial':
      return 'Opening';
    case 'watch_level':
      return 'Watch';
    case 'event':
      return 'Event';
    default:
      return 'Close';
  }
}

function getThesisStatusDisplay(status: MonitorThesisStatus): { label: string; className: string } {
  switch (status) {
    case 'progressing':
      return { label: 'Progressing', className: 'text-emerald-400' };
    case 'fulfilled':
      return { label: 'Triggered', className: 'text-emerald-300' };
    case 'invalidated':
      return { label: 'Invalidated', className: 'text-rose-400' };
    case 'bias_flipped':
      return { label: 'Bias flipped', className: 'text-amber-300' };
    case 'holding':
      return { label: 'Holding', className: 'text-sky-300' };
    default:
      return { label: 'Waiting', className: 'text-slate-300' };
  }
}

function formatWatchCondition(condition: MonitorWatchCondition): string {
  switch (condition) {
    case 'cross_above':
      return 'Above';
    case 'cross_below':
      return 'Below';
    default:
      return 'Touch';
  }
}

const ANALYZING_STEPS_SND = [
  'Reading recent candle structure and volatility',
  'Mapping fresh and tested demand & supply bases',
  'Checking curve location and room to opposing zones',
  'Reviewing active trading session and upcoming news',
  'Finalizing entry, stop loss, and target levels',
] as const;

const ANALYZING_STEPS_MS = [
  'Reading recent candle structure and volatility',
  'Tracing swing highs, lows, BOS, and CHoCH breaks',
  'Checking liquidity sweeps, FVGs, and order blocks',
  'Reviewing active trading session and upcoming news',
  'Finalizing entry, stop loss, and target levels',
] as const;

const ANALYZING_STAGE_WIDTHS = [24, 44, 62, 78, 92] as const;
const ANALYZING_STEP_INTERVAL_MS = 2800;

function formatElapsedTime(elapsedMs: number): string {
  const totalSeconds = Math.floor(elapsedMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function LiveAnalyzingPanel({
  pair,
  timeframe,
  modeLabel,
  isSnd,
}: {
  pair: string;
  timeframe: string;
  modeLabel: string;
  isSnd: boolean;
}) {
  const prefersReducedMotion = useReducedMotion();
  const [elapsedMs, setElapsedMs] = useState(0);
  const steps = isSnd ? ANALYZING_STEPS_SND : ANALYZING_STEPS_MS;

  useEffect(() => {
    const startTime = Date.now();
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startTime);
    }, 250);
    return () => window.clearInterval(timer);
  }, []);

  const stepIndex = Math.min(
    steps.length - 1,
    Math.floor(elapsedMs / ANALYZING_STEP_INTERVAL_MS),
  );
  const progressPct = ANALYZING_STAGE_WIDTHS[stepIndex] ?? 92;

  return (
    <motion.section
      initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      aria-label={`Analyzing ${pair} ${timeframe} ${modeLabel}`}
      aria-busy="true"
      aria-live="polite"
      className="w-full bg-[#0D1320]/70 px-4 py-4 sm:px-6 sm:py-5"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
          <span className="font-[family-name:var(--font-display)] font-semibold tracking-tight text-slate-100">
            Analyzing
          </span>
          <span className="font-[family-name:var(--font-mono)] font-semibold text-sky-300 tabular-nums">
            {pair}
          </span>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <span className="font-[family-name:var(--font-mono)] text-xs text-slate-300 tabular-nums">
            {timeframe}
          </span>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <span className="text-xs text-slate-400">{modeLabel}</span>
        </div>

        <span
          aria-label={`Elapsed time ${formatElapsedTime(elapsedMs)}`}
          className="shrink-0 font-[family-name:var(--font-mono)] text-sm font-semibold tabular-nums text-sky-300"
        >
          {formatElapsedTime(elapsedMs)}
        </span>
      </div>

      <div
        role="progressbar"
        aria-label="Chart analysis progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressPct}
        className="relative mt-3.5 h-1 w-full overflow-hidden rounded-full bg-slate-800/90"
      >
        <motion.div
          className="relative h-full overflow-hidden rounded-full bg-sky-400"
          initial={{ width: prefersReducedMotion ? `${progressPct}%` : '12%' }}
          animate={{ width: `${progressPct}%` }}
          transition={
            prefersReducedMotion
              ? { duration: 0 }
              : { duration: 0.75, ease: [0.22, 1, 0.36, 1] }
          }
        >
          {!prefersReducedMotion && (
            <motion.span
              aria-hidden="true"
              className="absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-sky-100/70 to-transparent"
              initial={{ x: '-120%' }}
              animate={{ x: '420%' }}
              transition={{
                duration: 1.6,
                repeat: Infinity,
                ease: 'easeInOut',
              }}
            />
          )}
        </motion.div>
      </div>

      <div className="mt-3 min-h-[20px] overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          <motion.p
            key={`${isSnd ? 'snd' : 'ms'}-${stepIndex}`}
            initial={prefersReducedMotion ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="text-xs leading-relaxed text-slate-300"
          >
            {steps[stepIndex]}
          </motion.p>
        </AnimatePresence>
      </div>
    </motion.section>
  );
}

export function LiveChartBelowDeck({
  pair,
  timeframe,
  precision,
  strategyMode,
  showOddsScore,
  barCount,
  structure,
  sndSnapshot,
  signal,
  autoNarrationPending,
  onAutoNarrationHandled,
  generatedAt,
  onSaveHistory,
  isSavingHistory,
  isSavedToHistory,
  isGenerating,
  signalError,
  snapshotError,
  onPrimaryAction,
  onRequestClearSignal,
  onRetrySignal,
  monitorEnabled,
  monitorStatus,
  monitorLastTrigger,
  monitorCountdown,
  monitorEvalCount,
  monitorAlertsSent,
  monitorMinConfidence,
  monitorNotice,
  monitorLog,
  monitorThesis,
  onToggleMonitor,
  onChangeMinConfidence,
  onClearMonitorLog,
  onResetMonitorThesis,
}: LiveChartBelowDeckProps) {
  const [deckOpen, setDeckOpen] = useState(true);
  const strategyDeckRef = useRef<HTMLElement>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [stopMonitorConfirmOpen, setStopMonitorConfirmOpen] = useState(false);
  const [resetThesisConfirmOpen, setResetThesisConfirmOpen] = useState(false);
  const [sndFilter, setSndFilter] = useState<SndFilter>('all');
  const [msFilter, setMsFilter] = useState<MsFilter>('all');

  useEffect(() => {
    if (!deckOpen) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !strategyDeckRef.current?.contains(target)) {
        setDeckOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown);
  }, [deckOpen]);

  const isSnd = strategyMode === 'snd';
  const hasEnoughBars = barCount >= 30;

  const filteredZones = useMemo<SupplyDemandZone[]>(() => {
    if (!sndSnapshot) return [];
    const compareZones = (a: SupplyDemandZone, b: SupplyDemandZone) => {
      const distanceDiff = a.distanceFromPrice - b.distanceFromPrice;
      if (distanceDiff !== 0 || !showOddsScore) return distanceDiff;
      return b.oddsScore.score - a.oddsScore.score;
    };
    const allZones = [...sndSnapshot.zones, ...sndSnapshot.flipZones].sort(compareZones);
    if (sndFilter === 'flips') return [...sndSnapshot.flipZones].sort(compareZones);
    if (sndFilter === 'demand') return allZones.filter((z) => z.kind === 'Demand');
    if (sndFilter === 'supply') return allZones.filter((z) => z.kind === 'Supply');
    if (sndFilter === 'fresh') return allZones.filter((z) => z.state === 'fresh');
    return allZones;
  }, [sndSnapshot, sndFilter, showOddsScore]);

  const msCounts = useMemo(() => {
    const counts = { all: 0, structure: 0, zones: 0, liquidity: 0 };
    if (!structure) return counts;
    counts.all = structure.findings.length;
    for (const f of structure.findings) {
      const grp = classifyFindingGroup(f.kind);
      if (grp === 'structure') counts.structure += 1;
      else if (grp === 'zones') counts.zones += 1;
      else counts.liquidity += 1;
    }
    return counts;
  }, [structure]);

  const filteredFindings = useMemo<StructureFinding[]>(() => {
    if (!structure) return [];
    if (msFilter === 'all') return structure.findings;
    return structure.findings.filter((f) => classifyFindingGroup(f.kind) === msFilter);
  }, [structure, msFilter]);

  const msRangePct = useMemo(() => {
    if (
      !structure ||
      structure.swingHigh === null ||
      structure.swingLow === null ||
      structure.swingHigh <= structure.swingLow
    ) {
      return null;
    }
    return ((structure.lastPrice - structure.swingLow) / (structure.swingHigh - structure.swingLow)) * 100;
  }, [structure]);

  const modeLabel = isSnd ? 'Supply & Demand' : 'Market Structure';

  return (
    <div className="w-full space-y-6">
      {/* 1. Full-Width Borderless Action Strip */}
      <section
        aria-label="Chart signal and snapshot actions"
        className="w-full bg-[#0D1320]/70 px-4 py-3.5 sm:px-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onPrimaryAction}
              disabled={!hasEnoughBars || monitorEnabled}
              title={monitorEnabled ? 'Stop the monitor before generating a manual signal.' : undefined}
              className={`inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:cursor-not-allowed disabled:opacity-45 ${
                isGenerating
                  ? 'bg-rose-500/20 text-rose-200 hover:bg-rose-500/30'
                  : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
              }`}
            >
              {isGenerating ? (
                <>
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>Stop</span>
                </>
              ) : signal ? (
                <>
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Re-Analyze</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Analyze Chart</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => monitorEnabled ? setStopMonitorConfirmOpen(true) : onToggleMonitor()}
              disabled={!monitorEnabled && !hasEnoughBars}
              className={`inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 disabled:cursor-not-allowed disabled:opacity-40 ${
                monitorEnabled
                  ? 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                  : 'bg-slate-800/70 text-slate-200 hover:bg-slate-700'
              }`}
            >
              {monitorEnabled ? (
                <>
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>Stop Monitor</span>
                </>
              ) : (
                <>
                  <Radar className="h-3.5 w-3.5" />
                  <span>Start Monitor</span>
                </>
              )}
            </button>
</div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
            <span className="font-[family-name:var(--font-mono)] font-medium text-slate-200 tabular-nums">
              {pair}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className="font-[family-name:var(--font-mono)] tabular-nums">{timeframe}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>{modeLabel}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className="font-[family-name:var(--font-mono)] tabular-nums">
              {barCount} bars
            </span>
          </div>
        </div>

        {signalError && (
          <p
            role="alert"
            className="mt-3 rounded-lg bg-rose-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-rose-200"
          >
            {signalError}
          </p>
        )}

        {snapshotError && (
          <p
            role="alert"
            className="mt-3 rounded-lg bg-rose-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-rose-200"
          >
            {snapshotError}
          </p>
        )}
      </section>

      {/* 1b. Full-Width Borderless Live Monitor Strip + Living Thesis */}
      {(monitorEnabled || monitorThesis || monitorLog.length > 0 || monitorNotice) && (() => {
        const statusMeta = getMonitorStatusDisplay(monitorStatus);
        const thesisMeta = monitorThesis ? getThesisStatusDisplay(monitorThesis.status) : null;
        return (
          <section
            aria-label="Continuous market monitor"
            className="w-full bg-[#0D1320]/45"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                <span className={`font-semibold whitespace-nowrap ${statusMeta.className}`}>
                  {statusMeta.label}
                </span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="font-[family-name:var(--font-mono)] text-slate-200 tabular-nums whitespace-nowrap">
                  {pair} {timeframe}
                </span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="text-slate-400 whitespace-nowrap">
                  {isSnd ? 'S&D' : 'MS'}
                </span>
                {monitorEnabled && (
                  <>
                    <span aria-hidden="true" className="text-slate-600">·</span>
                    <span className="font-[family-name:var(--font-mono)] text-slate-300 tabular-nums whitespace-nowrap">
                      Close {monitorCountdown}
                    </span>
                  </>
                )}
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="font-[family-name:var(--font-mono)] text-slate-400 tabular-nums whitespace-nowrap">
                  {monitorEvalCount} checks
                </span>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="font-[family-name:var(--font-mono)] text-slate-400 tabular-nums whitespace-nowrap">
                  {monitorAlertsSent} sent
                </span>
                {monitorLastTrigger && (
                  <>
                    <span aria-hidden="true" className="hidden text-slate-600 lg:inline">·</span>
                    <span className="hidden truncate text-slate-400 lg:inline">
                      Last: {monitorLastTrigger}
                    </span>
                  </>
                )}
                {monitorEnabled && (
                  <>
                    <span aria-hidden="true" className="hidden text-slate-600 xl:inline">·</span>
                    <span className="hidden text-slate-500 xl:inline">
                      Keep tab open · Telegram alerts
                    </span>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div className="relative inline-flex min-h-[34px] items-center rounded-lg bg-[#090D16] pl-3 pr-8">
                  <select
                    aria-label="Minimum confidence for Telegram alerts"
                    value={monitorMinConfidence}
                    onChange={(event) => onChangeMinConfidence(Number(event.target.value) as MonitorMinConfidence)}
                    className="min-h-[34px] appearance-none bg-transparent text-xs font-semibold tabular-nums text-slate-200 outline-none"
                  >
                    <option value={0}>Any</option>
                    <option value={65}>65%</option>
                    <option value={75}>75%</option>
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-slate-400" />
                </div>

                {monitorThesis && (
                  <button
                    type="button"
                    onClick={() => setResetThesisConfirmOpen(true)}
                    disabled={monitorStatus === 'evaluating'}
                    className="inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset Thesis</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setLogOpen((prev) => !prev)}
                  aria-expanded={logOpen}
                  className="inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700"
                >
                  <span className="tabular-nums">Log ({monitorLog.length})</span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform duration-150 ${
                      logOpen ? 'rotate-180 text-sky-400' : 'text-slate-400'
                    }`}
                  />
                </button>
              </div>
            </div>

            {monitorNotice && (
              <p className="px-4 pb-3 text-xs text-amber-300/90 sm:px-6">
                {monitorNotice}
              </p>
            )}

            {/* Borderless Living Thesis Band */}
            {monitorThesis && thesisMeta && (
              <div className="w-full bg-[#090D16]/45 px-4 py-3.5 sm:px-6">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium text-slate-400">Thesis</span>
                    <span aria-hidden="true" className="text-slate-600">·</span>
                    <span
                      className={`font-semibold ${
                        monitorThesis.bias === 'Bullish'
                          ? 'text-emerald-400'
                          : monitorThesis.bias === 'Bearish'
                            ? 'text-rose-400'
                            : 'text-slate-200'
                      }`}
                    >
                      {monitorThesis.bias}
                    </span>
                    <span aria-hidden="true" className="text-slate-600">·</span>
                    <span className={`font-medium ${thesisMeta.className}`}>
                      {thesisMeta.label}
                    </span>
                    <span aria-hidden="true" className="text-slate-600">·</span>
                    <span className="font-[family-name:var(--font-mono)] text-slate-400 tabular-nums">
                      Check #{monitorThesis.checkCount}
                    </span>
                  </div>
                  <span className="font-[family-name:var(--font-mono)] text-[11px] text-slate-500 tabular-nums">
                    Updated {formatLogTime(monitorThesis.updatedAt)}
                  </span>
                </div>

                <p className="mt-2 max-w-[92ch] text-xs leading-relaxed text-slate-200">
                  {monitorThesis.summary}
                </p>

                <div className="mt-2.5 grid grid-cols-1 gap-x-8 gap-y-2 text-xs md:grid-cols-3">
                  <div>
                    <span className="text-slate-500">What changed: </span>
                    <span className="text-slate-300">{monitorThesis.deltaNote}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Waiting for: </span>
                    <span className="text-sky-200">{monitorThesis.waitingFor}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Invalidation: </span>
                    <span className="text-amber-300/90 font-[family-name:var(--font-mono)] tabular-nums">
                      {monitorThesis.invalidationPrice !== null
                        ? `${formatStructurePrice(monitorThesis.invalidationPrice, precision)} · `
                        : ''}
                    </span>
                    <span className="text-slate-300">{monitorThesis.invalidationNote}</span>
                  </div>
                </div>

                {monitorThesis.watchLevels.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <span className="text-slate-500">Watch levels:</span>
                    {monitorThesis.watchLevels.map((wl, idx) => (
                      <React.Fragment key={wl.id}>
                        {idx > 0 && <span aria-hidden="true" className="text-slate-700">·</span>}
                        <span
                          className={`font-[family-name:var(--font-mono)] tabular-nums ${
                            wl.triggered ? 'text-slate-500 line-through' : 'text-slate-200'
                          }`}
                        >
                          {formatWatchCondition(wl.condition)} {formatStructurePrice(wl.price, precision)}
                          <span className="ml-1 font-sans text-slate-400">
                            ({wl.label}{wl.triggered ? ' · hit' : ''})
                          </span>
                        </span>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </div>
            )}

            {logOpen && (
              <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setLogOpen(false); }}>
                <section role="dialog" aria-modal="true" aria-labelledby="monitor-log-title" className="flex max-h-[88svh] w-full flex-col overflow-hidden rounded-t-2xl bg-[#111726] shadow-2xl sm:max-w-5xl sm:rounded-2xl">
                  <header className="flex items-center justify-between gap-3 bg-[#0D1320] px-4 py-4 sm:px-6">
                    <div className="min-w-0">
                      <h2 id="monitor-log-title" className="text-base font-semibold text-white">Monitor Activity Log</h2>
                      <p className="mt-1 text-xs text-slate-400">{pair} · {timeframe} · Latest {monitorLog.length} evaluations this session</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {monitorLog.length > 0 && (
                        <button type="button" onClick={onClearMonitorLog} className="min-h-[36px] rounded-lg bg-rose-500/10 px-3 text-xs font-medium text-rose-300 hover:bg-rose-500/20">Clear log</button>
                      )}
                      <button type="button" onClick={() => setLogOpen(false)} aria-label="Close monitor log" className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-800 text-lg text-slate-300 hover:bg-slate-700">×</button>
                    </div>
                  </header>
                  <div className="min-h-0 flex-1 overflow-auto">
                    {monitorLog.length > 0 ? (
                      <table className="w-full min-w-[680px] text-left text-xs">
                        <thead className="sticky top-0 z-10 bg-[#0D1320] text-slate-400">
                          <tr>
                            <th className="px-4 py-3 font-medium sm:px-6">Time</th>
                            <th className="px-3 py-3 font-medium">Trigger</th>
                            <th className="px-3 py-3 font-medium">Verdict</th>
                            <th className="px-3 py-3 text-right font-medium">Confidence</th>
                            <th className="px-4 py-3 font-medium sm:px-6">Telegram / Notes</th>
                          </tr>
                        </thead>
                        <tbody>
                          {monitorLog.map((entry) => {
                            const tg = getTelegramOutcomeDisplay(entry.telegram);
                            return (
                              <tr key={entry.id} className="border-b border-slate-800/60 even:bg-white/[0.02]">
                                <td className="whitespace-nowrap px-4 py-3 font-[family-name:var(--font-mono)] text-slate-400 tabular-nums sm:px-6">{formatLogTime(entry.timestamp)}</td>
                                <td className="max-w-[260px] px-3 py-3 text-slate-200">
                                  <span className="text-slate-400">{getTriggerSourceLabel(entry.source)} · </span>{entry.reason}
                                </td>
                                <td className={`whitespace-nowrap px-3 py-3 font-semibold ${entry.verdict === 'BUY' ? 'text-emerald-400' : entry.verdict === 'SELL' || entry.verdict === 'ERROR' ? 'text-rose-400' : 'text-amber-300'}`}>
                                  {entry.orderType && (entry.verdict === 'BUY' || entry.verdict === 'SELL') ? entry.orderType : entry.verdict}
                                </td>
                                <td className="whitespace-nowrap px-3 py-3 text-right font-[family-name:var(--font-mono)] text-slate-300 tabular-nums">{entry.confidence !== null ? `${entry.confidence}%` : '—'}</td>
                                <td className="min-w-[190px] px-4 py-3 sm:px-6">
                                  <span className={tg.className}>{tg.label}</span>
                                  {entry.note && <p className="mt-1 whitespace-normal leading-relaxed text-slate-400">{entry.note}</p>}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : (
                      <p className="px-5 py-12 text-center text-sm text-slate-400">No monitoring evaluations yet. Triggers fire on new strategy events or candle closes.</p>
                    )}
                  </div>
                  <footer className="bg-[#0D1320] px-4 py-3 text-[11px] text-slate-500 sm:px-6">
                    Times shown in UTC
                  </footer>
                </section>
              </div>
            )}
            <ConfirmDialog
              open={stopMonitorConfirmOpen}
              title="Stop Market Monitor?"
              description={`Monitoring for ${pair} · ${timeframe} will stop. Your saved thesis and monitoring history will remain available when you start the monitor again.`}
              confirmLabel="Stop Monitor"
              cancelLabel="Keep Monitoring"
              variant="warning"
              onConfirm={() => { setStopMonitorConfirmOpen(false); onToggleMonitor(); }}
              onCancel={() => setStopMonitorConfirmOpen(false)}
            />
            <ConfirmDialog
              open={resetThesisConfirmOpen}
              title="Reset Monitor Thesis?"
              description={`This will erase the saved ${pair} · ${timeframe} thesis and start a fresh opening analysis. Monitoring will remain active if it is currently running.`}
              confirmLabel="Reset Thesis"
              cancelLabel="Keep Thesis"
              variant="danger"
              onConfirm={() => { setResetThesisConfirmOpen(false); onResetMonitorThesis(); }}
              onCancel={() => setResetThesisConfirmOpen(false)}
            />
     </section>
        );
      })()}

      {/* 2. Full-Width Borderless Signal Area (Analyzing Panel or Execution Ticket) */}
      {isGenerating ? (
        <LiveAnalyzingPanel
          key={`${pair}-${timeframe}-${strategyMode}`}
          pair={pair}
          timeframe={timeframe}
          modeLabel={modeLabel}
          isSnd={isSnd}
        />
      ) : signal ? (
        <section
          aria-label={`${modeLabel} signal execution ticket`}
          className="w-full px-4 py-2 sm:px-6"
        >
          <SignalResult
            signal={signal}
            voiceWorkspace="live_chart"
            autoNarrationPending={autoNarrationPending}
            onAutoNarrationHandled={onAutoNarrationHandled}
            analysisMode="single"
            stages={[]}
            progressPct={100}
            isRejected={false}
            isStopped={false}
            isLoading={false}
            isCompleting={false}
            error={null}
            selectedPair={pair}
            selectedTimeframe={timeframe}
            hasChart={hasEnoughBars}
            onStopAnalysis={() => {}}
            onTriggerUpload={() => {}}
            onRetry={onRetrySignal}
            onClearSignal={onRequestClearSignal}
            onSaveHistory={onSaveHistory}
            isSavingHistory={isSavingHistory}
            isSavedToHistory={isSavedToHistory}
            saveHistoryLabel="Save"
          />
          {generatedAt && (
            <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
              <span>{modeLabel}</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="font-[family-name:var(--font-mono)] tabular-nums">
                Generated {new Date(generatedAt).toLocaleString()}
              </span>
            </div>
          )}
        </section>
      ) : null}

      {/* 3. Full-Width Borderless Strategy Audit Deck */}
      <section ref={strategyDeckRef} aria-label={`${modeLabel} overview`} className="w-full">
        <button
          type="button"
          onClick={() => setDeckOpen((prev) => !prev)}
          aria-expanded={deckOpen}
          className="flex min-h-[52px] w-full items-center justify-between gap-3 bg-[#0D1320]/60 px-4 py-3 text-left transition-colors duration-150 hover:bg-[#0D1320] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/60 sm:px-6"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {isSnd ? (
              <Layers className="h-4 w-4 shrink-0 text-sky-400" />
            ) : (
              <Activity className="h-4 w-4 shrink-0 text-sky-400" />
            )}
            <h2 className="truncate font-[family-name:var(--font-display)] text-base font-semibold tracking-tight text-slate-100">
              {modeLabel}
            </h2>
            <span className="hidden text-xs text-slate-500 sm:inline">
              · OHLC-derived · {timeframe}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-3 text-xs text-slate-400">
            {isSnd && sndSnapshot && (
              <span className="hidden font-[family-name:var(--font-mono)] tabular-nums sm:inline">
                {sndSnapshot.zoneCount} active zones
              </span>
            )}
            {!isSnd && structure && (
              <span className="hidden font-[family-name:var(--font-mono)] tabular-nums sm:inline">
                {structure.findings.length} findings
              </span>
            )}
            <span className="whitespace-nowrap">{deckOpen ? 'Hide' : 'Show'}</span>
            <ChevronDown
              className={`h-4 w-4 transition-transform duration-150 ${
                deckOpen ? 'rotate-180 text-sky-400' : 'text-slate-500'
              }`}
            />
          </div>
        </button>

        {deckOpen && (
          <div className="w-full space-y-5 py-5">
            {isSnd ? (
              !sndSnapshot ? (
                <div className="px-4 py-8 text-center sm:px-6">
                  <p className="text-sm font-medium text-slate-300">
                    Waiting for candle history
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    At least 20 valid candles are needed to detect Supply &amp; Demand bases.
                  </p>
                </div>
              ) : (
                <>
                  {/* 4-Column Seamless Metric Row */}
                  <div className="grid w-full grid-cols-1 gap-6 px-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-4 lg:gap-8">
                    <div>
                      <p className="text-xs font-medium text-slate-400">Control bias</p>
                      <p
                        className={`mt-1.5 font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight ${
                          sndSnapshot.bias === 'Demand Control'
                            ? 'text-emerald-400'
                            : sndSnapshot.bias === 'Supply Control'
                              ? 'text-rose-400'
                              : 'text-slate-100'
                        }`}
                      >
                        {sndSnapshot.bias}
                      </p>
                      <p className="mt-1 text-xs text-slate-500 tabular-nums">
                        {sndSnapshot.freshCount} fresh · {sndSnapshot.testedCount} tested
                        {sndSnapshot.flipCount > 0 ? ` · ${sndSnapshot.flipCount} ${sndSnapshot.flipCount === 1 ? 'flip' : 'flips'}` : ''}
                        {sndSnapshot.confirmedCount > 0 ? ` · ${sndSnapshot.confirmedCount} confirmed` : ''}
                      </p>
                    </div>

                    <div>
                      <p className="text-xs font-medium text-slate-400">Curve location</p>
                      <div className="mt-1.5 flex items-baseline justify-between gap-2">
                        <p className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight text-slate-100">
                          {sndSnapshot.curveLocation}
                        </p>
                        {sndSnapshot.curvePercentile !== null && (
                          <span className="font-[family-name:var(--font-mono)] text-sm font-medium text-sky-300 tabular-nums">
                            {sndSnapshot.curvePercentile}%
                          </span>
                        )}
                      </div>
                      <RangeBar
                        percentile={sndSnapshot.curvePercentile}
                        lowLabel="Demand"
                        highLabel="Supply"
                        markerLabel="Price location inside active demand-supply curve"
                      />
                    </div>

                    <div>
                      <p className="text-xs font-medium text-slate-400">Nearest demand</p>
                      <p className="mt-1.5 font-[family-name:var(--font-mono)] text-base font-semibold text-emerald-300 tabular-nums sm:text-lg">
                        {sndSnapshot.nearestDemand
                          ? `${formatStructurePrice(Math.min(sndSnapshot.nearestDemand.distal, sndSnapshot.nearestDemand.proximal), precision)}–${formatStructurePrice(Math.max(sndSnapshot.nearestDemand.distal, sndSnapshot.nearestDemand.proximal), precision)}`
                          : '—'}
                      </p>
                      <p className="mt-1 font-[family-name:var(--font-mono)] text-xs text-slate-500 tabular-nums">
                        {sndSnapshot.nearestDemand
                          ? `${sndSnapshot.nearestDemand.pattern} · ${sndSnapshot.roomToDemandAtr !== null ? `${sndSnapshot.roomToDemandAtr.toFixed(1)}× ATR room` : sndSnapshot.nearestDemand.state === 'fresh' ? 'Fresh' : `Tested ${sndSnapshot.nearestDemand.touchCount}×`}`
                          : 'No unbroken zone below'}
                      </p>
                    </div>

                    <div>
                      <p className="text-xs font-medium text-slate-400">Nearest supply</p>
                      <p className="mt-1.5 font-[family-name:var(--font-mono)] text-base font-semibold text-rose-300 tabular-nums sm:text-lg">
                        {sndSnapshot.nearestSupply
                          ? `${formatStructurePrice(Math.min(sndSnapshot.nearestSupply.proximal, sndSnapshot.nearestSupply.distal), precision)}–${formatStructurePrice(Math.max(sndSnapshot.nearestSupply.proximal, sndSnapshot.nearestSupply.distal), precision)}`
                          : '—'}
                      </p>
                      <p className="mt-1 font-[family-name:var(--font-mono)] text-xs text-slate-500 tabular-nums">
                        {sndSnapshot.nearestSupply
                          ? `${sndSnapshot.nearestSupply.pattern} · ${sndSnapshot.roomToSupplyAtr !== null ? `${sndSnapshot.roomToSupplyAtr.toFixed(1)}× ATR room` : sndSnapshot.nearestSupply.state === 'fresh' ? 'Fresh' : `Tested ${sndSnapshot.nearestSupply.touchCount}×`}`
                          : 'No unbroken zone above'}
                      </p>
                    </div>
                  </div>

                  {/* Filter Bar + Summary */}
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6">
                    <FilterTabs<SndFilter>
                      label="Filter Supply & Demand zones"
                      value={sndFilter}
                      onChange={setSndFilter}
                      options={[
                        { id: 'all', text: 'All', count: sndSnapshot.zoneCount + sndSnapshot.flipCount },
                        { id: 'demand', text: 'Demand', count: sndSnapshot.demandCount + sndSnapshot.flipZones.filter((z) => z.kind === 'Demand').length },
                        { id: 'supply', text: 'Supply', count: sndSnapshot.supplyCount + sndSnapshot.flipZones.filter((z) => z.kind === 'Supply').length },
                        { id: 'fresh', text: 'Fresh', count: sndSnapshot.freshCount + sndSnapshot.flipZones.filter((z) => z.state === 'fresh').length },
                        { id: 'flips', text: 'Flips', count: sndSnapshot.flipCount },
                      ]}
                    />

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-[family-name:var(--font-mono)] text-xs text-slate-400 tabular-nums">
                      <span>ATR(14) {formatStructurePrice(sndSnapshot.atr14, precision)}</span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span>{sndSnapshot.candleCount} bars scanned</span>
                    </div>
                  </div>

                  {/* Full-Width Borderless Active Zones Table */}
                  {filteredZones.length > 0 ? (
                    <div className="w-full overflow-x-auto">
                      <table className={`w-full text-left text-xs ${showOddsScore ? 'min-w-[910px]' : 'min-w-[820px]'}`}>
                        <thead>
                          <tr className="bg-[#0D1320]/80 text-slate-400">
                            <th className="py-2.5 pl-4 pr-3 font-medium sm:pl-6">Pattern</th>
                            <th className="py-2.5 pr-3 font-medium">Side</th>
                            <th className="py-2.5 pr-3 font-medium">Status</th>
                            <th className="py-2.5 pr-3 font-medium">Accomplishment</th>
                            <th className="py-2.5 pr-3 font-medium">Confirmation</th>
                            {showOddsScore && (
                              <th className="py-2.5 pr-3 text-right font-medium">Odds</th>
                            )}
                            <th className="py-2.5 pr-3 text-right font-medium">Zone range</th>
                            <th className="py-2.5 pr-3 text-right font-medium">Base</th>
                            <th className="py-2.5 pr-3 text-right font-medium">Departure</th>
                            <th className="py-2.5 pr-4 text-right font-medium sm:pr-6">Distance</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredZones.map((zone) => {
                            const low = Math.min(zone.distal, zone.proximal);
                            const high = Math.max(zone.distal, zone.proximal);
                            const isNearest =
                              !zone.isFlip &&
                              (zone.id === sndSnapshot.nearestDemand?.id ||
                                zone.id === sndSnapshot.nearestSupply?.id);
                            return (
                              <tr
                                key={zone.id}
                                className={`h-[44px] transition-colors duration-100 hover:bg-slate-800/40 ${
                                  zone.isFlip
                                    ? 'bg-amber-500/[0.04]'
                                    : isNearest
                                      ? 'bg-sky-500/[0.045]'
                                      : 'even:bg-white/[0.015]'
                                }`}
                              >
                                <td className="py-2 pl-4 pr-3 sm:pl-6">
                                  <span className="font-[family-name:var(--font-mono)] font-semibold text-slate-100">
                                    {zone.pattern}
                                  </span>
                                  <span className={`ml-2 capitalize ${zone.isFlip ? 'text-amber-300' : 'text-slate-500'}`}>
                                    {zone.isFlip ? 'Flip' : zone.category}
                                  </span>
                                </td>
                                <td
                                  className={`py-2 pr-3 font-medium ${
                                    zone.isFlip
                                      ? 'text-amber-300'
                                      : zone.kind === 'Demand'
                                        ? 'text-emerald-400'
                                        : 'text-rose-400'
                                  }`}
                                >
                                  {zone.isFlip ? `Flip ${zone.kind}` : zone.kind}
                                </td>
                                <td className="py-2 pr-3 text-slate-300">
                                  {zone.state === 'fresh'
                                    ? 'Fresh'
                                    : `Tested · ${zone.touchCount}×`}
                                  {zone.strength === 'strong' && (
                                    <span className="ml-1.5 text-sky-300">· Strong</span>
                                  )}
                                </td>
                                <td className="py-2 pr-3 text-slate-300">
                                  {zone.accomplishment.label ? (
                                    <span className={zone.accomplishment.brokeOpposingZone && zone.accomplishment.brokeSwing ? 'text-sky-300' : 'text-slate-200'}>
                                      {zone.accomplishment.label}
                                    </span>
                                  ) : (
                                    <span className="text-slate-600">—</span>
                                  )}
                                </td>
                                <td className="py-2 pr-3">
                                  {zone.latestConfirmation ? (
                                    <span
                                      className={
                                        zone.latestConfirmation.kind === 'micro_choch'
                                          ? 'font-medium text-emerald-300'
                                          : 'text-sky-200'
                                      }
                                    >
                                      {zone.latestConfirmation.label}
                                    </span>
                                  ) : (
                                    <span className="text-slate-600">—</span>
                                  )}
                                </td>
                                {showOddsScore && (
                                  <td
                                    className="py-2 pr-3 text-right font-[family-name:var(--font-mono)] tabular-nums"
                                    title={`Freshness ${zone.oddsScore.breakdown.freshness}/2 · Departure ${zone.oddsScore.breakdown.departure}/2 · Time at base ${zone.oddsScore.breakdown.timeAtBase}/2 · Accomplishment ${zone.oddsScore.breakdown.accomplishment}/2 · Curve ${zone.oddsScore.breakdown.curve}/1 · Room/Confirm ${zone.oddsScore.breakdown.roomOrConfirmation}/1`}
                                  >
                                    <span
                                      className={
                                        zone.oddsScore.grade === 'A'
                                          ? 'font-semibold text-emerald-400'
                                          : zone.oddsScore.grade === 'B'
                                            ? 'font-semibold text-sky-300'
                                            : 'text-slate-400'
                                      }
                                    >
                                      {zone.oddsScore.score}/{zone.oddsScore.maxScore}
                                      <span aria-hidden="true" className="mx-1 text-slate-600">·</span>
                                      {zone.oddsScore.grade}
                                    </span>
                                  </td>
                                )}
                                <td className="py-2 pr-3 text-right font-[family-name:var(--font-mono)] text-slate-200 tabular-nums">
                                  {formatStructurePrice(low, precision)}–{formatStructurePrice(high, precision)}
                                </td>
                                <td className="py-2 pr-3 text-right font-[family-name:var(--font-mono)] text-slate-400 tabular-nums">
                                  {zone.baseCandleCount} {zone.baseCandleCount === 1 ? 'bar' : 'bars'}
                                </td>
                                <td className="py-2 pr-3 text-right font-[family-name:var(--font-mono)] text-slate-300 tabular-nums">
                                  {zone.departureAtrMultiple.toFixed(2)}× ATR
                                </td>
                                <td className="py-2 pr-4 text-right font-[family-name:var(--font-mono)] text-slate-400 tabular-nums sm:pr-6">
                                  {formatDistanceLabel(
                                    zone.distanceFromPrice,
                                    sndSnapshot.atr14,
                                    precision,
                                    zone.midPrice,
                                    sndSnapshot.lastPrice,
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="px-4 py-8 text-center sm:px-6">
                      <p className="text-sm font-medium text-slate-300">
                        No matching Supply &amp; Demand zones
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {sndFilter === 'all'
                          ? 'No unbroken bases remain in the loaded candle history.'
                          : 'Try switching the filter back to All to inspect every active zone.'}
                      </p>
                      {sndFilter !== 'all' && (
                        <button
                          type="button"
                          onClick={() => setSndFilter('all')}
                          className="mt-3 inline-flex min-h-[36px] items-center rounded-lg bg-slate-800/90 px-3.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700"
                        >
                          Show all zones
                        </button>
                      )}
                    </div>
                  )}
                </>
              )
            ) : !structure ? (
              <div className="px-4 py-8 text-center sm:px-6">
                <p className="text-sm font-medium text-slate-300">
                  Waiting for candle history
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Waiting for enough confirmed candles to evaluate market structure.
                </p>
              </div>
            ) : (
              <>
                {/* 4-Column Seamless Metric Row */}
                <div className="grid w-full grid-cols-1 gap-6 px-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-4 lg:gap-8">
                  <div>
                    <p className="text-xs font-medium text-slate-400">Directional bias</p>
                    <p
                      className={`mt-1.5 font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight ${
                        structure.bias === 'Bullish'
                          ? 'text-emerald-400'
                          : structure.bias === 'Bearish'
                            ? 'text-rose-400'
                            : 'text-slate-100'
                      }`}
                    >
                      {structure.bias}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 tabular-nums">
                      Internal {structure.internalBias} · {msCounts.structure} breaks · {msCounts.zones} zones
                    </p>
                  </div>

                  <div>
                    <p className="text-xs font-medium text-slate-400">Dealing range</p>
                    <div className="mt-1.5 flex items-baseline justify-between gap-2">
                      <p className="font-[family-name:var(--font-display)] text-xl font-semibold tracking-tight text-slate-100">
                        {structure.dealingRange ? structure.dealingRange.location : '—'}
                        {structure.dealingRange?.inOte && (
                          <span className="ml-1.5 font-[family-name:var(--font-mono)] text-xs font-medium text-sky-300">
                            · OTE
                          </span>
                        )}
                      </p>
                      {(structure.dealingRange?.percentile ?? msRangePct) !== null && (
                        <span className="font-[family-name:var(--font-mono)] text-sm font-medium text-sky-300 tabular-nums">
                          {Math.round(clampPct(structure.dealingRange?.percentile ?? msRangePct) ?? 0)}%
                        </span>
                      )}
                    </div>
                    <RangeBar
                      percentile={structure.dealingRange?.percentile ?? msRangePct}
                      lowLabel="Discount"
                      highLabel="Premium"
                      markerLabel="Latest close inside active dealing range"
                    />
                  </div>

                  <div>
                    <p className="text-xs font-medium text-slate-400">
                      {structure.bias === 'Bearish' && structure.protectedHigh !== null
                        ? 'Protected high'
                        : 'Swing high'}
                    </p>
                    <p className="mt-1.5 font-[family-name:var(--font-mono)] text-base font-semibold text-slate-100 tabular-nums sm:text-lg">
                      {structure.bias === 'Bearish' && structure.protectedHigh !== null
                        ? formatStructurePrice(structure.protectedHigh, precision)
                        : structure.swingHigh === null
                          ? '—'
                          : formatStructurePrice(structure.swingHigh, precision)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {structure.bias === 'Bearish' && structure.protectedHigh !== null
                        ? 'Bearish invalidation'
                        : 'Confirmed swing high'}
                    </p>
                  </div>

                  <div>
                    <p className="text-xs font-medium text-slate-400">
                      {structure.bias === 'Bullish' && structure.protectedLow !== null
                        ? 'Protected low'
                        : 'Swing low'}
                    </p>
                    <p className="mt-1.5 font-[family-name:var(--font-mono)] text-base font-semibold text-slate-100 tabular-nums sm:text-lg">
                      {structure.bias === 'Bullish' && structure.protectedLow !== null
                        ? formatStructurePrice(structure.protectedLow, precision)
                        : structure.swingLow === null
                          ? '—'
                          : formatStructurePrice(structure.swingLow, precision)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {structure.bias === 'Bullish' && structure.protectedLow !== null
                        ? 'Bullish invalidation'
                        : 'Confirmed swing low'}
                    </p>
                  </div>
                </div>

                {/* Filter Bar + Window Summary */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6">
                  <FilterTabs<MsFilter>
                    label="Filter Market Structure findings"
                    value={msFilter}
                    onChange={setMsFilter}
                    options={[
                      { id: 'all', text: 'All', count: msCounts.all },
                      { id: 'structure', text: 'BOS & CHoCH', count: msCounts.structure },
                      { id: 'zones', text: 'OB & FVG', count: msCounts.zones },
                      { id: 'liquidity', text: 'Sweeps & EQ', count: msCounts.liquidity },
                    ]}
                  />

                  <span className="font-[family-name:var(--font-mono)] text-xs text-slate-400 tabular-nums">
                    {Math.min(structure.candleCount, 200)}-candle window
                  </span>
                </div>

                {/* Full-Width Borderless Structure Findings Table */}
                {filteredFindings.length > 0 ? (
                  <div className="w-full overflow-x-auto">
                    <table className="w-full min-w-[820px] text-left text-xs">
                      <thead>
                        <tr className="bg-[#0D1320]/80 text-slate-400">
                          <th className="py-2.5 pl-4 pr-3 font-medium sm:pl-6">Event</th>
                          <th className="py-2.5 pr-3 font-medium">Direction</th>
                          <th className="py-2.5 pr-3 font-medium">Confirmation</th>
                          <th className="py-2.5 pr-3 text-right font-medium">Score</th>
                          <th className="py-2.5 pr-3 text-right font-medium">Price / zone</th>
                          <th className="py-2.5 pr-3 font-medium">Detail</th>
                          <th className="py-2.5 pr-4 text-right font-medium sm:pr-6">Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredFindings.map((finding, index) => {
                          const isObFvg = Boolean(finding.obOverlap);
                          const isFlip = finding.kind === 'IFVG' || finding.kind === 'Breaker Block';
                          const isInternalBreak =
                            (finding.kind === 'BOS' || finding.kind === 'CHoCH') &&
                            finding.structureTier === 'internal';
                          const displayEvent = isInternalBreak ? `i${finding.kind}` : finding.kind;
                          const timeText = formatRelativeTime(finding.timestamp);
                          return (
                            <tr
                              key={`${finding.kind}-${String(finding.timestamp)}-${index}`}
                              className={`h-[44px] transition-colors duration-100 hover:bg-slate-800/40 ${
                                isObFvg
                                  ? 'bg-sky-500/[0.045]'
                                  : isFlip
                                    ? 'bg-amber-500/[0.035]'
                                    : 'even:bg-white/[0.015]'
                              }`}
                            >
                              <td className="py-2 pl-4 pr-3 whitespace-nowrap sm:pl-6">
                                <span
                                  className={`font-semibold ${
                                    isInternalBreak ? 'text-slate-300' : 'text-slate-100'
                                  }`}
                                >
                                  {displayEvent}
                                </span>
                                {isObFvg && (
                                  <span className="ml-2 font-[family-name:var(--font-mono)] text-[11px] font-medium text-sky-300">
                                    · OB+FVG
                                  </span>
                                )}
                                {finding.zoneState && finding.zoneState !== 'fresh' && (
                                  <span className="ml-2 text-slate-500 capitalize">
                                    · {finding.zoneState}
                                    {typeof finding.touchCount === 'number' && finding.touchCount > 1
                                      ? ` ${finding.touchCount}×`
                                      : ''}
                                  </span>
                                )}
                              </td>
                              <td
                                className={`py-2 pr-3 font-medium whitespace-nowrap ${
                                  finding.direction === 'Bullish'
                                    ? 'text-emerald-400'
                                    : finding.direction === 'Bearish'
                                      ? 'text-rose-400'
                                      : 'text-slate-400'
                                }`}
                              >
                                {finding.direction}
                              </td>
                              <td className="py-2 pr-3 whitespace-nowrap">
                                {finding.latestConfirmation ? (
                                  <span
                                    className={
                                      finding.latestConfirmation.kind === 'micro_choch'
                                        ? 'font-medium text-emerald-300'
                                        : 'text-sky-200'
                                    }
                                  >
                                    {finding.latestConfirmation.label}
                                  </span>
                                ) : (
                                  <span className="text-slate-600">—</span>
                                )}
                              </td>
                              <td className="py-2 pr-3 text-right font-[family-name:var(--font-mono)] tabular-nums whitespace-nowrap">
                                {typeof finding.signalScore === 'number' ? (
                                  <span
                                    className={
                                      finding.signalScore >= 70
                                        ? 'font-semibold text-emerald-400'
                                        : finding.signalScore >= 45
                                          ? 'font-semibold text-sky-300'
                                          : 'text-slate-400'
                                    }
                                  >
                                    {finding.signalScore}
                                  </span>
                                ) : (
                                  <span className="text-slate-600">—</span>
                                )}
                              </td>
                              <td className="py-2 pr-3 text-right font-[family-name:var(--font-mono)] text-slate-200 tabular-nums whitespace-nowrap">
                                {formatFindingLevel(finding, precision)}
                              </td>
                              <td className="max-w-[380px] py-2 pr-3 text-slate-400">
                                <span className="line-clamp-1">{finding.detail}</span>
                              </td>
                              <td className="py-2 pr-4 text-right font-[family-name:var(--font-mono)] text-slate-500 tabular-nums whitespace-nowrap sm:pr-6">
                                {timeText || '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="px-4 py-8 text-center sm:px-6">
                    <p className="text-sm font-medium text-slate-300">
                      No matching structure findings
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {msFilter === 'all'
                        ? 'No recent structure breaks, sweeps, imbalances, or equal-level clusters detected.'
                        : 'Try switching the filter back to All to inspect every confirmed finding.'}
                    </p>
                    {msFilter !== 'all' && (
                      <button
                        type="button"
                        onClick={() => setMsFilter('all')}
                        className="mt-3 inline-flex min-h-[36px] items-center rounded-lg bg-slate-800/90 px-3.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700"
                      >
                        Show all findings
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
