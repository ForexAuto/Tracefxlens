'use client';

import React, { useMemo, useState } from 'react';
import {
  Activity,
  ChevronDown,
  Download,
  Layers,
  LoaderCircle,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import {
  formatStructurePrice,
  type MarketStructureSnapshot,
  type StructureFinding,
} from '@/lib/live-market-structure';
import type {
  StrategyMode,
  SupplyDemandSnapshot,
  SupplyDemandZone,
} from '@/lib/live-supply-demand';
import type { TradingSignalResponse } from '@/lib/trading-data';
import { SignalResult } from '@/components/signal-result';

type SndFilter = 'all' | 'demand' | 'supply' | 'fresh';
type MsFilter = 'all' | 'structure' | 'zones' | 'liquidity';

interface LiveChartBelowDeckProps {
  pair: string;
  timeframe: string;
  precision: number;
  strategyMode: StrategyMode;
  barCount: number;
  structure: MarketStructureSnapshot | null;
  sndSnapshot: SupplyDemandSnapshot | null;
  signal: TradingSignalResponse | null;
  generatedAt: string | null;
  isGenerating: boolean;
  signalError: string | null;
  isSnapshotting: boolean;
  snapshotError: string | null;
  onPrimaryAction: () => void;
  onRequestClearSignal: () => void;
  onDownloadSnapshot: () => void;
  onRetrySignal: () => void;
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
  if (kind === 'Order Block' || kind === 'FVG' || kind === 'IFVG' || kind === 'BPR') {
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
      className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-[#090D16] p-1 border border-slate-800/80"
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
            className={`inline-flex min-h-[32px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md px-3 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 ${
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
        <div
          className="absolute inset-y-0 inset-x-0 rounded-full bg-gradient-to-r from-emerald-500/70 via-sky-400/60 to-rose-500/70 opacity-35"
        />
        <span
          className="absolute top-1/2 h-3 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-slate-100 ring-2 ring-[#0D1320]"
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

export function LiveChartBelowDeck({
  pair,
  timeframe,
  precision,
  strategyMode,
  barCount,
  structure,
  sndSnapshot,
  signal,
  generatedAt,
  isGenerating,
  signalError,
  isSnapshotting,
  snapshotError,
  onPrimaryAction,
  onRequestClearSignal,
  onDownloadSnapshot,
  onRetrySignal,
}: LiveChartBelowDeckProps) {
  const [deckOpen, setDeckOpen] = useState(true);
  const [sndFilter, setSndFilter] = useState<SndFilter>('all');
  const [msFilter, setMsFilter] = useState<MsFilter>('all');

  const isSnd = strategyMode === 'snd';
  const hasEnoughBars = barCount >= 30;

  const filteredZones = useMemo<SupplyDemandZone[]>(() => {
    if (!sndSnapshot) return [];
    const list = sndSnapshot.zones;
    if (sndFilter === 'demand') return list.filter((z) => z.kind === 'Demand');
    if (sndFilter === 'supply') return list.filter((z) => z.kind === 'Supply');
    if (sndFilter === 'fresh') return list.filter((z) => z.state === 'fresh');
    return list;
  }, [sndSnapshot, sndFilter]);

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
    <div className="space-y-4">
      {/* 1. Primary Action Bar */}
      <section
        aria-label="Chart signal and snapshot actions"
        className="rounded-xl border border-slate-800/80 bg-[#0D1320] px-4 py-3 sm:px-5 sm:py-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onPrimaryAction}
              disabled={!hasEnoughBars}
              className={`inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-xs font-semibold transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:cursor-not-allowed disabled:opacity-45 ${
                isGenerating
                  ? 'bg-rose-500/15 text-rose-200 ring-1 ring-inset ring-rose-500/35 hover:bg-rose-500/25'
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
                  <span>Regenerate</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Generate Signal</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onRequestClearSignal}
              disabled={!signal || isGenerating}
              className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-700/80 bg-transparent px-4 py-2 text-xs font-semibold text-rose-300 transition-colors duration-150 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/60 disabled:cursor-not-allowed disabled:opacity-35"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear</span>
            </button>

            <button
              type="button"
              onClick={onDownloadSnapshot}
              disabled={barCount < 2 || isSnapshotting}
              className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-700/80 bg-[#131B2C] px-4 py-2 text-xs font-semibold text-slate-100 transition-colors duration-150 hover:border-slate-600 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isSnapshotting ? (
                <>
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  <span>Capturing…</span>
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5" />
                  <span>Download Snapshot</span>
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

        {!hasEnoughBars && (
          <p className="mt-3 border-t border-slate-800/80 pt-3 text-xs text-amber-300/90">
            Waiting for at least 30 valid candles before signal generation is enabled.
          </p>
        )}

        {isGenerating && (
          <div className="mt-3 flex items-center gap-2.5 border-t border-slate-800/80 pt-3 text-xs text-sky-300">
            <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span>
              {isSnd
                ? 'Evaluating demand and supply bases, freshness, curve location, session and news…'
                : 'Evaluating price action, active structure, volatility, session and news…'}
            </span>
          </div>
        )}

        {signalError && (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/[0.06] px-3.5 py-2.5 text-xs leading-relaxed text-rose-200"
          >
            {signalError}
          </p>
        )}

        {snapshotError && (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/[0.06] px-3.5 py-2.5 text-xs leading-relaxed text-rose-200"
          >
            {snapshotError}
          </p>
        )}
      </section>

      {/* 2. Signal Execution Ticket (rendered only when a signal exists) */}
      {signal && (
        <section
          aria-label={`${modeLabel} signal execution ticket`}
          className="rounded-xl border border-slate-800/80 bg-[#0D1320] px-4 py-5 sm:px-6 sm:py-6"
        >
          <SignalResult
            signal={signal}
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
          />
          {generatedAt && (
            <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-slate-800/80 pt-3 text-xs text-slate-400">
              <span>{modeLabel}</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="font-[family-name:var(--font-mono)] tabular-nums">
                Generated {new Date(generatedAt).toLocaleString()}
              </span>
            </div>
          )}
        </section>
      )}

      {/* 3. Live Strategy Audit Deck (always accessible, collapsible) */}
      <section
        aria-label={`${modeLabel} overview`}
        className="overflow-hidden rounded-xl border border-slate-800/80 bg-[#0D1320]"
      >
        <button
          type="button"
          onClick={() => setDeckOpen((prev) => !prev)}
          aria-expanded={deckOpen}
          className="flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors duration-150 hover:bg-slate-800/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/60 sm:px-6"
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
          <div className="border-t border-slate-800/80">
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
                  {/* 4-Column Flat Metric Band */}
                  <div className="grid grid-cols-1 divide-y divide-slate-800/80 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0">
                    <div className="px-4 py-4 sm:px-6 sm:py-5">
                      <p className="text-xs font-medium text-slate-400">Control bias</p>
                      <p
                        className={`mt-1.5 font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight ${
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
                      </p>
                    </div>

                    <div className="px-4 py-4 sm:px-6 sm:py-5">
                      <p className="text-xs font-medium text-slate-400">Curve location</p>
                      <div className="mt-1.5 flex items-baseline justify-between gap-2">
                        <p className="font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight text-slate-100">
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

                    <div className="px-4 py-4 sm:px-6 sm:py-5">
                      <p className="text-xs font-medium text-slate-400">Nearest demand</p>
                      <p className="mt-1.5 font-[family-name:var(--font-mono)] text-sm font-semibold text-emerald-300 tabular-nums sm:text-base">
                        {sndSnapshot.nearestDemand
                          ? `${formatStructurePrice(Math.min(sndSnapshot.nearestDemand.distal, sndSnapshot.nearestDemand.proximal), precision)}–${formatStructurePrice(Math.max(sndSnapshot.nearestDemand.distal, sndSnapshot.nearestDemand.proximal), precision)}`
                          : '—'}
                      </p>
                      <p className="mt-1 text-xs text-slate-500 font-[family-name:var(--font-mono)] tabular-nums">
                        {sndSnapshot.nearestDemand
                          ? `${sndSnapshot.nearestDemand.pattern} · ${sndSnapshot.roomToDemandAtr !== null ? `${sndSnapshot.roomToDemandAtr.toFixed(1)}× ATR room` : sndSnapshot.nearestDemand.state === 'fresh' ? 'Fresh' : `Tested ${sndSnapshot.nearestDemand.touchCount}×`}`
                          : 'No unbroken zone below'}
                      </p>
                    </div>

                    <div className="px-4 py-4 sm:px-6 sm:py-5">
                      <p className="text-xs font-medium text-slate-400">Nearest supply</p>
                      <p className="mt-1.5 font-[family-name:var(--font-mono)] text-sm font-semibold text-rose-300 tabular-nums sm:text-base">
                        {sndSnapshot.nearestSupply
                          ? `${formatStructurePrice(Math.min(sndSnapshot.nearestSupply.proximal, sndSnapshot.nearestSupply.distal), precision)}–${formatStructurePrice(Math.max(sndSnapshot.nearestSupply.proximal, sndSnapshot.nearestSupply.distal), precision)}`
                          : '—'}
                      </p>
                      <p className="mt-1 text-xs text-slate-500 font-[family-name:var(--font-mono)] tabular-nums">
                        {sndSnapshot.nearestSupply
                          ? `${sndSnapshot.nearestSupply.pattern} · ${sndSnapshot.roomToSupplyAtr !== null ? `${sndSnapshot.roomToSupplyAtr.toFixed(1)}× ATR room` : sndSnapshot.nearestSupply.state === 'fresh' ? 'Fresh' : `Tested ${sndSnapshot.nearestSupply.touchCount}×`}`
                          : 'No unbroken zone above'}
                      </p>
                    </div>
                  </div>

                  {/* Filter Bar + Summary */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 px-4 py-3 sm:px-6">
                    <FilterTabs<SndFilter>
                      label="Filter Supply & Demand zones"
                      value={sndFilter}
                      onChange={setSndFilter}
                      options={[
                        { id: 'all', text: 'All', count: sndSnapshot.zoneCount },
                        { id: 'demand', text: 'Demand', count: sndSnapshot.demandCount },
                        { id: 'supply', text: 'Supply', count: sndSnapshot.supplyCount },
                        { id: 'fresh', text: 'Fresh', count: sndSnapshot.freshCount },
                      ]}
                    />

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 font-[family-name:var(--font-mono)] tabular-nums">
                      <span>ATR(14) {formatStructurePrice(sndSnapshot.atr14, precision)}</span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span>{sndSnapshot.candleCount} bars scanned</span>
                    </div>
                  </div>

                  {/* High-Density Active Zones Table */}
                  {filteredZones.length > 0 ? (
                    <div className="overflow-x-auto border-t border-slate-800/80">
                      <table className="w-full min-w-[680px] text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-800/80 bg-[#0A0F1A] text-slate-400">
                            <th className="py-2.5 pl-4 pr-3 font-medium sm:pl-6">Pattern</th>
                            <th className="py-2.5 pr-3 font-medium">Side</th>
                            <th className="py-2.5 pr-3 font-medium">Status</th>
                            <th className="py-2.5 pr-3 text-right font-medium">Zone range</th>
                            <th className="py-2.5 pr-3 text-right font-medium">Base</th>
                            <th className="py-2.5 pr-3 text-right font-medium">Departure</th>
                            <th className="py-2.5 pr-4 text-right font-medium sm:pr-6">Distance</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {filteredZones.map((zone) => {
                            const low = Math.min(zone.distal, zone.proximal);
                            const high = Math.max(zone.distal, zone.proximal);
                            const isNearest =
                              zone.id === sndSnapshot.nearestDemand?.id ||
                              zone.id === sndSnapshot.nearestSupply?.id;
                            return (
                              <tr
                                key={zone.id}
                                className={`h-[42px] transition-colors duration-100 hover:bg-slate-800/35 ${
                                  isNearest ? 'bg-sky-500/[0.03]' : ''
                                }`}
                              >
                                <td className="py-2 pl-4 pr-3 sm:pl-6">
                                  <span className="font-[family-name:var(--font-mono)] font-semibold text-slate-100">
                                    {zone.pattern}
                                  </span>
                                  <span className="ml-2 text-slate-500 capitalize">
                                    {zone.category}
                                  </span>
                                </td>
                                <td
                                  className={`py-2 pr-3 font-medium ${
                                    zone.kind === 'Demand' ? 'text-emerald-400' : 'text-rose-400'
                                  }`}
                                >
                                  {zone.kind}
                                </td>
                                <td className="py-2 pr-3 text-slate-300">
                                  {zone.state === 'fresh'
                                    ? 'Fresh'
                                    : `Tested · ${zone.touchCount}×`}
                                  {zone.strength === 'strong' && (
                                    <span className="ml-1.5 text-sky-300">· Strong</span>
                                  )}
                                </td>
                                <td className="py-2 pr-3 text-right font-[family-name:var(--font-mono)] tabular-nums text-slate-200">
                                  {formatStructurePrice(low, precision)}–{formatStructurePrice(high, precision)}
                                </td>
                                <td className="py-2 pr-3 text-right font-[family-name:var(--font-mono)] tabular-nums text-slate-400">
                                  {zone.baseCandleCount} {zone.baseCandleCount === 1 ? 'bar' : 'bars'}
                                </td>
                                <td className="py-2 pr-3 text-right font-[family-name:var(--font-mono)] tabular-nums text-slate-300">
                                  {zone.departureAtrMultiple.toFixed(2)}× ATR
                                </td>
                                <td className="py-2 pr-4 text-right font-[family-name:var(--font-mono)] tabular-nums text-slate-400 sm:pr-6">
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
                    <div className="border-t border-slate-800/80 px-4 py-8 text-center sm:px-6">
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
                          className="mt-3 inline-flex min-h-[34px] items-center rounded-lg border border-slate-700/80 bg-[#131B2C] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800"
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
                {/* 4-Column Flat Metric Band */}
                <div className="grid grid-cols-1 divide-y divide-slate-800/80 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0">
                  <div className="px-4 py-4 sm:px-6 sm:py-5">
                    <p className="text-xs font-medium text-slate-400">Directional bias</p>
                    <p
                      className={`mt-1.5 font-[family-name:var(--font-display)] text-lg font-semibold tracking-tight ${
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
                      {msCounts.structure} breaks · {msCounts.zones} active zones
                    </p>
                  </div>

                  <div className="px-4 py-4 sm:px-6 sm:py-5">
                    <p className="text-xs font-medium text-slate-400">Latest close</p>
                    <div className="mt-1.5 flex items-baseline justify-between gap-2">
                      <p className="font-[family-name:var(--font-mono)] text-base font-semibold text-slate-100 tabular-nums sm:text-lg">
                        {formatStructurePrice(structure.lastPrice, precision)}
                      </p>
                      {msRangePct !== null && (
                        <span className="font-[family-name:var(--font-mono)] text-xs text-sky-300 tabular-nums">
                          {Math.round(clampPct(msRangePct) ?? 0)}%
                        </span>
                      )}
                    </div>
                    <RangeBar
                      percentile={msRangePct}
                      lowLabel="Swing low"
                      highLabel="Swing high"
                      markerLabel="Latest close inside confirmed swing range"
                    />
                  </div>

                  <div className="px-4 py-4 sm:px-6 sm:py-5">
                    <p className="text-xs font-medium text-slate-400">Swing high</p>
                    <p className="mt-1.5 font-[family-name:var(--font-mono)] text-base font-semibold text-slate-100 tabular-nums sm:text-lg">
                      {structure.swingHigh === null
                        ? '—'
                        : formatStructurePrice(structure.swingHigh, precision)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">Confirmed pivot high</p>
                  </div>

                  <div className="px-4 py-4 sm:px-6 sm:py-5">
                    <p className="text-xs font-medium text-slate-400">Swing low</p>
                    <p className="mt-1.5 font-[family-name:var(--font-mono)] text-base font-semibold text-slate-100 tabular-nums sm:text-lg">
                      {structure.swingLow === null
                        ? '—'
                        : formatStructurePrice(structure.swingLow, precision)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">Confirmed pivot low</p>
                  </div>
                </div>

                {/* Filter Bar + Window Summary */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 px-4 py-3 sm:px-6">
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

                {/* High-Density Structure Findings Table */}
                {filteredFindings.length > 0 ? (
                  <div className="overflow-x-auto border-t border-slate-800/80">
                    <table className="w-full min-w-[700px] text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-800/80 bg-[#0A0F1A] text-slate-400">
                          <th className="py-2.5 pl-4 pr-3 font-medium sm:pl-6">Event</th>
                          <th className="py-2.5 pr-3 font-medium">Direction</th>
                          <th className="py-2.5 pr-3 text-right font-medium">Price / zone</th>
                          <th className="py-2.5 pr-3 font-medium">Detail</th>
                          <th className="py-2.5 pr-4 text-right font-medium sm:pr-6">Time</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {filteredFindings.map((finding, index) => {
                          const isObFvg = Boolean(finding.obOverlap);
                          const timeText = formatRelativeTime(finding.timestamp);
                          return (
                            <tr
                              key={`${finding.kind}-${String(finding.timestamp)}-${index}`}
                              className={`h-[42px] transition-colors duration-100 hover:bg-slate-800/35 ${
                                isObFvg ? 'bg-sky-500/[0.03]' : ''
                              }`}
                            >
                              <td className="py-2 pl-4 pr-3 whitespace-nowrap sm:pl-6">
                                <span className="font-semibold text-slate-100">
                                  {finding.kind}
                                </span>
                                {isObFvg && (
                                  <span className="ml-2 font-[family-name:var(--font-mono)] text-[11px] font-medium text-sky-300">
                                    · OB+FVG
                                  </span>
                                )}
                                {finding.zoneState && finding.zoneState !== 'fresh' && (
                                  <span className="ml-2 text-slate-500 capitalize">
                                    · {finding.zoneState}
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
                              <td className="py-2 pr-3 text-right font-[family-name:var(--font-mono)] tabular-nums text-slate-200 whitespace-nowrap">
                                {formatFindingLevel(finding, precision)}
                              </td>
                              <td className="py-2 pr-3 text-slate-400 max-w-[360px]">
                                <span className="line-clamp-1">{finding.detail}</span>
                              </td>
                              <td className="py-2 pr-4 text-right font-[family-name:var(--font-mono)] tabular-nums text-slate-500 whitespace-nowrap sm:pr-6">
                                {timeText || '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="border-t border-slate-800/80 px-4 py-8 text-center sm:px-6">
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
                        className="mt-3 inline-flex min-h-[34px] items-center rounded-lg border border-slate-700/80 bg-[#131B2C] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800"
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
