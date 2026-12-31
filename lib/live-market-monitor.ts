import type {
  MarketCandle,
  MarketStructureSnapshot,
  StructureFinding,
} from '@/lib/live-market-structure';
import type {
  StrategyMode,
  SupplyDemandSnapshot,
  SupplyDemandZone,
} from '@/lib/live-supply-demand';
import type { TradingSignalResponse } from '@/lib/trading-data';

export type MonitorStatus =
  | 'idle'
  | 'watching'
  | 'evaluating'
  | 'cooldown'
  | 'stale'
  | 'paused';

export type MonitorMinConfidence = 0 | 65 | 75;
export type MonitorTriggerSource = 'event' | 'candle_close';
export type MonitorTelegramOutcome =
  | 'sent'
  | 'quiet'
  | 'duplicate'
  | 'below_gate'
  | 'failed'
  | 'error';

export interface MonitorTrigger {
  source: MonitorTriggerSource;
  reason: string;
  timestamp: number;
}

export interface MonitorLogEntry {
  id: string;
  timestamp: number;
  source: MonitorTriggerSource;
  reason: string;
  verdict: 'BUY' | 'SELL' | 'HOLD' | 'ERROR';
  orderType?: string;
  confidence: number | null;
  telegram: MonitorTelegramOutcome;
  note?: string;
}

export interface MonitorBaseline {
  strategyMode: StrategyMode;
  lastTimestamp: number;
  seenMsEvents: Set<string>;
  insideMsZones: Set<string>;
  seenSndZoneIds: Set<string>;
  insideSndZoneIds: Set<string>;
  nearestDemandId: string | null;
  nearestSupplyId: string | null;
}

export const MONITOR_TIMEFRAME_MS: Record<string, number> = {
  M1: 60_000,
  M5: 300_000,
  M15: 900_000,
  M30: 1_800_000,
  H1: 3_600_000,
  H4: 14_400_000,
  D1: 86_400_000,
};

export const EVENT_COOLDOWN_MS = 120_000;
export const CANDLE_CLOSE_MIN_GAP_MS = 30_000;
export const ALERT_DEDUP_WINDOW_MS = 30 * 60_000;
export const MAX_MONITOR_LOG_ENTRIES = 30;

function isPriceInsideZone(price: number, low: number | undefined, high: number | undefined): boolean {
  if (!Number.isFinite(price) || typeof low !== 'number' || typeof high !== 'number') return false;
  const lo = Math.min(low, high);
  const hi = Math.max(low, high);
  return hi > lo && price >= lo && price <= hi;
}

function msEventSignature(finding: StructureFinding): string {
  return `${finding.kind}|${finding.direction}|${finding.timestamp ?? 0}|${finding.price ?? ''}`;
}

function msZoneSignature(finding: StructureFinding): string {
  return `${finding.kind}|${finding.direction}|${finding.startTimestamp ?? finding.timestamp ?? 0}|${finding.zoneLow ?? ''}|${finding.zoneHigh ?? ''}`;
}

function isMsEntryZone(finding: StructureFinding): boolean {
  return (
    finding.kind === 'Order Block' ||
    finding.kind === 'FVG' ||
    finding.kind === 'BPR'
  );
}

function isMsBreakOrSweep(finding: StructureFinding): boolean {
  return (
    finding.kind === 'BOS' ||
    finding.kind === 'CHoCH' ||
    finding.kind === 'Liquidity sweep'
  );
}

function collectMsState(structure: MarketStructureSnapshot | null, lastPrice: number) {
  const seenEvents = new Set<string>();
  const insideZones = new Set<string>();
  const breakFindings: StructureFinding[] = [];
  const enteredZones: StructureFinding[] = [];

  if (!structure) return { seenEvents, insideZones, breakFindings, enteredZones };

  for (const finding of structure.findings) {
    if (isMsBreakOrSweep(finding)) {
      seenEvents.add(msEventSignature(finding));
      breakFindings.push(finding);
    } else if (isMsEntryZone(finding)) {
      const sig = msZoneSignature(finding);
      if (isPriceInsideZone(lastPrice, finding.zoneLow, finding.zoneHigh)) {
        insideZones.add(sig);
        enteredZones.push(finding);
      }
    }
  }
  return { seenEvents, insideZones, breakFindings, enteredZones };
}

function collectSndState(snd: SupplyDemandSnapshot | null, lastPrice: number) {
  const seenIds = new Set<string>();
  const insideIds = new Set<string>();
  const zoneById = new Map<string, SupplyDemandZone>();

  if (!snd) {
    return {
      seenIds,
      insideIds,
      zoneById,
      nearestDemandId: null as string | null,
      nearestSupplyId: null as string | null,
    };
  }

  for (const zone of snd.zones) {
    seenIds.add(zone.id);
    zoneById.set(zone.id, zone);
    if (isPriceInsideZone(lastPrice, zone.proximal, zone.distal)) {
      insideIds.add(zone.id);
    }
  }

  return {
    seenIds,
    insideIds,
    zoneById,
    nearestDemandId: snd.nearestDemand?.id ?? null,
    nearestSupplyId: snd.nearestSupply?.id ?? null,
  };
}

export function buildMonitorBaseline(
  strategyMode: StrategyMode,
  bars: MarketCandle[],
  structure: MarketStructureSnapshot | null,
  sndSnapshot: SupplyDemandSnapshot | null,
): MonitorBaseline {
  const last = bars[bars.length - 1];
  const lastPrice = last?.close ?? 0;
  const lastTimestamp = last?.timestamp ?? 0;
  const ms = collectMsState(structure, lastPrice);
  const snd = collectSndState(sndSnapshot, lastPrice);

  return {
    strategyMode,
    lastTimestamp,
    seenMsEvents: ms.seenEvents,
    insideMsZones: ms.insideZones,
    seenSndZoneIds: snd.seenIds,
    insideSndZoneIds: snd.insideIds,
    nearestDemandId: snd.nearestDemandId,
    nearestSupplyId: snd.nearestSupplyId,
  };
}

export function detectMonitorTrigger(
  baseline: MonitorBaseline,
  strategyMode: StrategyMode,
  timeframe: string,
  bars: MarketCandle[],
  structure: MarketStructureSnapshot | null,
  sndSnapshot: SupplyDemandSnapshot | null,
  nowMs: number,
): {
  stale: boolean;
  trigger: MonitorTrigger | null;
  nextBaseline: MonitorBaseline;
} {
  const last = bars[bars.length - 1];
  if (!last) {
    return { stale: true, trigger: null, nextBaseline: baseline };
  }

  const tfMs = MONITOR_TIMEFRAME_MS[timeframe] ?? 3_600_000;
  const ageMs = Math.max(0, nowMs - last.timestamp);
  const stale = ageMs > tfMs * 3;
  const nextBaseline = buildMonitorBaseline(strategyMode, bars, structure, sndSnapshot);

  if (stale) {
    return { stale: true, trigger: null, nextBaseline };
  }

  const candleClosed = last.timestamp > baseline.lastTimestamp && baseline.lastTimestamp > 0;
  let trigger: MonitorTrigger | null = null;

  if (strategyMode === 'ms') {
    const ms = collectMsState(structure, last.close);

    // 1. New confirmed BOS / CHoCH / Liquidity sweep
    const newBreak = ms.breakFindings.find((f) => !baseline.seenMsEvents.has(msEventSignature(f)));
    if (newBreak) {
      trigger = {
        source: 'event',
        reason: `New ${newBreak.kind} · ${newBreak.direction}`,
        timestamp: nowMs,
      };
    }

    // 2. Price entered an active OB / FVG / BPR zone
    if (!trigger) {
      const entered = ms.enteredZones
        .filter((f) => !baseline.insideMsZones.has(msZoneSignature(f)))
        .sort((a, b) => Number(Boolean(b.obOverlap)) - Number(Boolean(a.obOverlap)))[0];
      if (entered) {
        const tag = entered.obOverlap ? 'OB+FVG' : entered.kind;
        trigger = {
          source: 'event',
          reason: `Entered ${entered.direction} ${tag}`,
          timestamp: nowMs,
        };
      }
    }
  } else {
    const snd = collectSndState(sndSnapshot, last.close);

    // 1. Price tapped/entered an active Demand or Supply zone (fresh preferred)
    const newlyEntered = Array.from(snd.insideIds)
      .filter((id) => !baseline.insideSndZoneIds.has(id))
      .map((id) => snd.zoneById.get(id))
      .filter((z): z is SupplyDemandZone => Boolean(z))
      .sort((a, b) => Number(b.state === 'fresh') - Number(a.state === 'fresh'))[0];

    if (newlyEntered) {
      const freshness = newlyEntered.state === 'fresh' ? 'Fresh' : 'Tested';
      trigger = {
        source: 'event',
        reason: `Entered ${freshness} ${newlyEntered.kind} · ${newlyEntered.pattern}`,
        timestamp: nowMs,
      };
    }

    // 2. Newly confirmed RBR / DBD / RBD / DBR base
    if (!trigger) {
      const newZone = Array.from(snd.seenIds)
        .filter((id) => !baseline.seenSndZoneIds.has(id))
        .map((id) => snd.zoneById.get(id))
        .filter((z): z is SupplyDemandZone => Boolean(z))[0];
      if (newZone) {
        trigger = {
          source: 'event',
          reason: `New ${newZone.kind} base · ${newZone.pattern}`,
          timestamp: nowMs,
        };
      }
    }

    // 3. Previously active nearest zone disappeared (broken past distal)
    if (!trigger) {
      const demandBroken =
        baseline.nearestDemandId !== null && !snd.seenIds.has(baseline.nearestDemandId);
      const supplyBroken =
        baseline.nearestSupplyId !== null && !snd.seenIds.has(baseline.nearestSupplyId);
      if (demandBroken || supplyBroken) {
        trigger = {
          source: 'event',
          reason: demandBroken ? 'Nearest Demand zone broken' : 'Nearest Supply zone broken',
          timestamp: nowMs,
        };
      }
    }
  }

  // Fallback: new candle closed
  if (!trigger && candleClosed) {
    trigger = {
      source: 'candle_close',
      reason: `${timeframe} candle close`,
      timestamp: nowMs,
    };
  }

  return { stale: false, trigger, nextBaseline };
}

function parseEntryBucket(entryPrice: string, precision: number): string {
  const num = Number.parseFloat(entryPrice.replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(num) || num <= 0) return entryPrice.trim();
  const bucketDecimals = Math.max(0, precision - 1);
  return num.toFixed(bucketDecimals);
}

export function buildAlertFingerprint(
  pair: string,
  timeframe: string,
  strategyMode: StrategyMode,
  precision: number,
  signal: TradingSignalResponse,
): string {
  const entryBucket = parseEntryBucket(signal.entryPrice || '', precision);
  return [
    pair.toUpperCase(),
    timeframe.toUpperCase(),
    strategyMode,
    signal.signalType,
    signal.orderType || 'MARKET',
    entryBucket,
  ].join('|');
}

export function pruneExpiredFingerprints(
  fingerprints: Map<string, number>,
  nowMs: number,
  windowMs = ALERT_DEDUP_WINDOW_MS,
): void {
  for (const [key, ts] of fingerprints.entries()) {
    if (nowMs - ts > windowMs) fingerprints.delete(key);
  }
}

export function formatNextCandleClose(
  lastBarTimestamp: number | undefined,
  timeframe: string,
  nowMs: number,
): string {
  if (!lastBarTimestamp || !Number.isFinite(lastBarTimestamp)) return '—';
  const tfMs = MONITOR_TIMEFRAME_MS[timeframe];
  if (!tfMs) return '—';
  const nextClose = lastBarTimestamp + tfMs;
  const remainingSec = Math.max(0, Math.ceil((nextClose - nowMs) / 1000));
  if (remainingSec === 0) return 'Closing';
  const hrs = Math.floor(remainingSec / 3600);
  const mins = Math.floor((remainingSec % 3600) / 60);
  const secs = remainingSec % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
