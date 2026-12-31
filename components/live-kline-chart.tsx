'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Download, LoaderCircle, Maximize2, Minimize2, Settings, X } from 'lucide-react';
import { HubConnection, HubConnectionBuilder, LogLevel } from '@microsoft/signalr';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type LogicalRange,
  type UTCTimestamp,
} from 'lightweight-charts';
import { PairSelector } from '@/components/pair-selector';
import type { MarketCandle, MarketStructureSnapshot } from '@/lib/live-market-structure';
import type { StrategyMode, SupplyDemandSnapshot } from '@/lib/live-supply-demand';
import {
  MarketStructurePrimitive,
} from '@/lib/lightweight-structure-primitive';
import {
  DEFAULT_SND_LAYERS,
  DEFAULT_STRUCTURE_LAYERS,
  OVERLAY_PREFS_STORAGE_KEY,
  SND_OVERLAY_PREFS_STORAGE_KEY,
  buildStructureOverlayScene,
  buildSupplyDemandOverlayScene,
} from '@/lib/desktop-chart-snapshot';

const INTERVALS: Record<string, string> = {
  M1: '1m',
  M5: '5m',
  M15: '15m',
  M30: '30m',
  H1: '1h',
  H4: '4h',
  D1: '1d',
};

const TIMEFRAME_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'M1', label: '1 minute' },
  { value: 'M5', label: '5 minutes' },
  { value: 'M15', label: '15 minutes' },
  { value: 'M30', label: '30 minutes' },
  { value: 'H1', label: '1 hour' },
  { value: 'H4', label: '4 hours' },
  { value: 'D1', label: '1 day' },
];

const BIQUOTE_OHLC_LIMITS: Record<string, number> = {
  '1m': 300,
  '5m': 288,
  '15m': 192,
  '30m': 192,
  '1h': 168,
  '4h': 180,
  '1d': 500,
};

const INTERVAL_MS: Record<string, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

const toUtcSec = (ms: number): UTCTimestamp => Math.floor(ms / 1000) as UTCTimestamp;

const toSeriesBar = (bar: MarketCandle): CandlestickData<UTCTimestamp> => ({
  time: toUtcSec(bar.timestamp),
  open: bar.open,
  high: bar.high,
  low: bar.low,
  close: bar.close,
});

function normalize(raw: Record<string, unknown>): MarketCandle | null {
  const timestamp =
    typeof raw.timestamp === 'number' ? raw.timestamp : Date.parse(String(raw.openTime || ''));
  const open = Number(raw.open);
  const high = Number(raw.high);
  const low = Number(raw.low);
  const close = Number(raw.close);
  if (
    !Number.isFinite(timestamp) ||
    ![open, high, low, close].every((v) => Number.isFinite(v) && v > 0) ||
    high < Math.max(open, close, low) ||
    low > Math.min(open, close, high)
  ) {
    return null;
  }
  return { timestamp, open, high, low, close, volume: Number(raw.volume ?? raw.tickVolume ?? 0) || 0 };
}

function parseMarketTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function dedupeBySecond(bars: MarketCandle[]): MarketCandle[] {
  const bySec = new Map<number, MarketCandle>();
  for (const bar of bars) {
    bySec.set(Math.floor(bar.timestamp / 1000), bar);
  }
  return Array.from(bySec.values()).sort((a, b) => a.timestamp - b.timestamp);
}

function LiveKlineChartInner({
  symbol,
  timeframe,
  precision,
  onPairChange,
  onTimeframeChange,
  onBarsChange,
  strategyMode,
  onStrategyModeChange,
  structure,
  structureOverlayKey,
  sndSnapshot,
  sndOverlayKey,
  initialBars,
  onDownloadSnapshot,
  isSnapshotting,
  barCount,
}: {
  symbol: string;
  timeframe: string;
  precision: number;
  initialBars: MarketCandle[];
  onPairChange: (symbol: string) => void;
  onTimeframeChange: (timeframe: string) => void;
  onBarsChange: (bars: MarketCandle[]) => void;
  strategyMode: StrategyMode;
  onStrategyModeChange: (next: StrategyMode) => void;
  structure: MarketStructureSnapshot | null;
  structureOverlayKey: string;
  sndSnapshot: SupplyDemandSnapshot | null;
  sndOverlayKey: string;
  onDownloadSnapshot: () => void;
  isSnapshotting: boolean;
  barCount: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<HTMLElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const primitiveRef = useRef<MarketStructurePrimitive | null>(null);

  const [fallbackFullscreen, setFallbackFullscreen] = useState(false);
  const isFullscreen = fallbackFullscreen;
  const toggleFullscreen = () => setFallbackFullscreen((value) => !value);

  const [error, setError] = useState<string | null>(null);
  const [candlesLoading, setCandlesLoading] = useState(initialBars.length < 12);
  const [, setStatus] = useState<'connecting' | 'live' | 'delayed'>('connecting');
  const [structureVisible, setStructureVisible] = useState(() => {
    try {
      const raw = window.localStorage.getItem('tracefx-live-chart-overlay-prefs-v4');
      if (!raw) return true;
      const saved = JSON.parse(raw) as { structureVisible?: boolean };
      return typeof saved.structureVisible === 'boolean' ? saved.structureVisible : true;
    } catch {
      return true;
    }
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [layers, setLayers] = useState(() => {
    const defaults = { ...DEFAULT_STRUCTURE_LAYERS };
    try {
      const raw = window.localStorage.getItem(OVERLAY_PREFS_STORAGE_KEY);
      if (!raw) return defaults;
      const saved = JSON.parse(raw) as { layers?: Partial<typeof defaults> };
      return saved.layers ? { ...defaults, ...saved.layers, bprs: false } : defaults;
    } catch {
      return defaults;
    }
  });
  const [sndZonesVisible, setSndZonesVisible] = useState(() => {
    try {
      const raw = window.localStorage.getItem(SND_OVERLAY_PREFS_STORAGE_KEY);
      if (!raw) return true;
      const saved = JSON.parse(raw) as { zonesVisible?: boolean };
      return typeof saved.zonesVisible === 'boolean' ? saved.zonesVisible : true;
    } catch {
      return true;
    }
  });
  const [sndLayers, setSndLayers] = useState(() => {
    const defaults = { ...DEFAULT_SND_LAYERS };
    try {
      const raw = window.localStorage.getItem(SND_OVERLAY_PREFS_STORAGE_KEY);
      if (!raw) return defaults;
      const saved = JSON.parse(raw) as { layers?: Partial<typeof defaults> };
      return saved.layers ? { ...defaults, ...saved.layers } : defaults;
    } catch {
      return defaults;
    }
  });
  const [tfMenuOpen, setTfMenuOpen] = useState(false);
  const [tfMenuPosition, setTfMenuPosition] = useState<{ top: number; left: number; width: number } | null>(null);
  const tfMenuOpenRef = useRef(tfMenuOpen);
  const tfMenuRef = useRef<HTMLDivElement>(null);
  const tfTriggerRef = useRef<HTMLButtonElement>(null);
  const settingsOpenRef = useRef(settingsOpen);
  const settingsCloseBtnRef = useRef<HTMLButtonElement>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);

  const fullscreenRef = useRef(fallbackFullscreen);

  useEffect(() => {
    tfMenuOpenRef.current = tfMenuOpen;
  }, [tfMenuOpen]);

  useEffect(() => {
    settingsOpenRef.current = settingsOpen;
  }, [settingsOpen]);

  useEffect(() => {
    if (!tfMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (tfMenuRef.current && target instanceof Node && !tfMenuRef.current.contains(target)) {
        setTfMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setTfMenuOpen(false);
        tfTriggerRef.current?.focus();
      }
    };
    const onResize = () => {
      if (window.innerWidth >= 640) {
        setTfMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [tfMenuOpen]);

  useEffect(() => {
    fullscreenRef.current = fallbackFullscreen;
    const rafId = window.requestAnimationFrame(() => {
      const el = host.current;
      const chart = chartRef.current;
      if (el && chart) {
        chart.applyOptions({ handleScroll: { vertTouchDrag: fallbackFullscreen } });
        chart.resize(el.clientWidth, el.clientHeight);
      }
    });
    if (!fallbackFullscreen) return () => window.cancelAnimationFrame(rafId);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !settingsOpenRef.current && !tfMenuOpenRef.current) {
        setFallbackFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [fallbackFullscreen]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'tracefx-live-chart-overlay-prefs-v4',
        JSON.stringify({ structureVisible, layers }),
      );
    } catch {
      /* Chart remains usable when storage is unavailable. */
    }
  }, [structureVisible, layers]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        SND_OVERLAY_PREFS_STORAGE_KEY,
        JSON.stringify({ zonesVisible: sndZonesVisible, layers: sndLayers }),
      );
    } catch {
      /* Chart remains usable when storage is unavailable. */
    }
  }, [sndZonesVisible, sndLayers]);

  useEffect(() => {
    if (!settingsOpen) return;
    const previousOverflow = fallbackFullscreen ? null : document.body.style.overflow;
    if (previousOverflow !== null) {
      document.body.style.overflow = 'hidden';
    }
    const rafId = window.requestAnimationFrame(() => {
      settingsCloseBtnRef.current?.focus();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setSettingsOpen(false);
        settingsTriggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown, true);
      if (previousOverflow !== null) {
        document.body.style.overflow = previousOverflow;
      }
    };
  }, [settingsOpen, fallbackFullscreen]);

  const ticker = useMemo(() => symbol.replace(/[^A-Z0-9]/gi, '').toUpperCase(), [symbol]);
  const interval = useMemo(() => INTERVALS[timeframe] || '1h', [timeframe]);
  const structureRef = useRef(structure);
  const sndSnapshotRef = useRef(sndSnapshot);
  const initialBarsRef = useRef(initialBars);
  const onBarsChangeRef = useRef(onBarsChange);

  useEffect(() => {
    structureRef.current = structure;
    sndSnapshotRef.current = sndSnapshot;
    initialBarsRef.current = initialBars;
    onBarsChangeRef.current = onBarsChange;
  });

  useEffect(() => {
    const el = host.current;
    if (!el) return;

    let dead = false;
    const loaderAbort = new AbortController();
    const seededBars = initialBarsRef.current;
    const bucket = INTERVAL_MS[interval] || 3_600_000;
    const limit = BIQUOTE_OHLC_LIMITS[interval] || 168;

    setError(null);
    setCandlesLoading(seededBars.length < 12);
    setStatus('connecting');

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#0B111D' },
        textColor: 'rgba(148, 163, 184, 0.85)',
        fontFamily: MONO_FONT,
        fontSize: 11,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.08)', style: LineStyle.Dashed },
        horzLines: { color: 'rgba(148, 163, 184, 0.10)', style: LineStyle.Dashed },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(148, 163, 184, 0.35)', width: 1, style: LineStyle.Dashed },
        horzLine: { color: 'rgba(148, 163, 184, 0.35)', width: 1, style: LineStyle.Dashed },
      },
      rightPriceScale: {
        borderColor: 'rgba(30, 41, 59, 0.85)',
        scaleMargins: { top: 0.12, bottom: 0.12 },
      },
      timeScale: {
        borderColor: 'rgba(30, 41, 59, 0.85)',
        timeVisible: interval !== '1d',
        secondsVisible: false,
        barSpacing: 7,
        minBarSpacing: 1.5,
        rightOffset: 3,
        rightOffsetPixels: 20,
        fixLeftEdge: true,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: fullscreenRef.current,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: { time: true, price: true },
      },
    });

    const minMove = Number((1 / Math.pow(10, precision)).toFixed(Math.max(0, precision)));
    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#26A69A',
      downColor: '#EF5350',
      borderVisible: true,
      borderUpColor: '#26A69A',
      borderDownColor: '#EF5350',
      wickUpColor: '#26A69A',
      wickDownColor: '#EF5350',
      priceFormat: {
        type: 'price',
        precision,
        minMove: minMove > 0 ? minMove : 0.00001,
      },
    });

    const primitive = new MarketStructurePrimitive();
    series.attachPrimitive(primitive);

    chartRef.current = chart;
    seriesRef.current = series;
    primitiveRef.current = primitive;

    let analysisBars: MarketCandle[] = dedupeBySecond(seededBars);
    let historyReady = false;
    let hasMoreForward = false;
    let loadingForward = false;
    let pendingLatest: MarketCandle | null = null;
    const requestedBeforeCursors = new Set<number>();

    const syncBarTimes = () => {
      primitive.setBarTimes(analysisBars.map((b) => Math.floor(b.timestamp / 1000)));
    };

    const loadOlderBars = async (beforeTimestamp: number) => {
      if (dead || loaderAbort.signal.aborted || loadingForward || !hasMoreForward) return;
      if (requestedBeforeCursors.has(beforeTimestamp)) return;
      requestedBeforeCursors.add(beforeTimestamp);
      loadingForward = true;

      try {
        const qs = new URLSearchParams({
          symbol: ticker,
          interval,
          limit: String(limit),
          before: String(beforeTimestamp),
        });
        const res = await fetch(`/api/live-chart/ohlc?${qs}`, {
          cache: 'no-store',
          signal: loaderAbort.signal,
        });
        const data = await res.json();
        if (dead || loaderAbort.signal.aborted) return;
        if (!res.ok) throw new Error(data.error || 'Unable to load older candles.');

        const incoming = (Array.isArray(data.bars) ? data.bars : [])
          .map((b: Record<string, unknown>) => normalize(b))
          .filter((b: MarketCandle | null): b is MarketCandle => b !== null && b.timestamp < beforeTimestamp);

        const existingSecs = new Set(analysisBars.map((b) => Math.floor(b.timestamp / 1000)));
        const olderUnique: MarketCandle[] = [];
        const seenIncoming = new Set<number>();
        for (const bar of incoming) {
          const sec = Math.floor(bar.timestamp / 1000);
          if (existingSecs.has(sec) || seenIncoming.has(sec)) continue;
          seenIncoming.add(sec);
          olderUnique.push(bar);
        }
        olderUnique.sort((a, b) => a.timestamp - b.timestamp);

        hasMoreForward = Boolean(data.more?.forward) && olderUnique.length > 0;

        if (olderUnique.length > 0) {
          const prevRange = chart.timeScale().getVisibleLogicalRange();
          analysisBars = [...olderUnique, ...analysisBars];
          series.setData(analysisBars.map(toSeriesBar));
          syncBarTimes();
          if (prevRange) {
            chart.timeScale().setVisibleLogicalRange({
              from: prevRange.from + olderUnique.length,
              to: prevRange.to + olderUnique.length,
            });
          }
        }
      } catch {
        if (dead || loaderAbort.signal.aborted) return;
        requestedBeforeCursors.delete(beforeTimestamp);
      } finally {
        loadingForward = false;
      }
    };

    const handleVisibleRangeChange = (range: LogicalRange | null) => {
      if (!range || !historyReady || loadingForward || !hasMoreForward || analysisBars.length === 0) {
        return;
      }
      if (range.from < 25) {
        const oldest = analysisBars[0]?.timestamp;
        if (oldest) void loadOlderBars(oldest);
      }
    };

    chart.timeScale().subscribeVisibleLogicalRangeChange(handleVisibleRangeChange);

    let cancelled = false;
    let connection: HubConnection | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelay = 1500;
    let connecting = false;
    let currentBar: MarketCandle | null = analysisBars.length
      ? { ...analysisBars[analysisBars.length - 1] }
      : null;
    let polling = false;
    let quoteFailures = 0;
    let lastFreshSignalRAt = 0;
    let lastSignalRTickTimestamp = 0;

    const publishLiveBar = (bar: MarketCandle) => {
      if (dead || cancelled) return;
      if (!historyReady) {
        if (!pendingLatest || bar.timestamp >= pendingLatest.timestamp) {
          pendingLatest = { ...bar };
        }
        return;
      }
      const prevBar = analysisBars.length ? analysisBars[analysisBars.length - 1] : null;
      const barSec = Math.floor(bar.timestamp / 1000);
      const prevSec = prevBar ? Math.floor(prevBar.timestamp / 1000) : -1;
      if (prevSec >= 0 && barSec < prevSec) return;

      const isNewCandle = barSec > prevSec;
      if (!isNewCandle && analysisBars.length) {
        analysisBars[analysisBars.length - 1] = { ...bar };
      } else {
        analysisBars.push({ ...bar });
        syncBarTimes();
      }
      series.update(toSeriesBar(bar));
      if (!dead && isNewCandle) {
        onBarsChangeRef.current([...analysisBars]);
      }
    };

    const loadInitial = async () => {
      if (dead) return;
      setCandlesLoading(true);
      try {
        const qs = new URLSearchParams({
          symbol: ticker,
          interval,
          limit: String(limit),
        });
        const res = await fetch(`/api/live-chart/ohlc?${qs}`, {
          cache: 'no-store',
          signal: loaderAbort.signal,
        });
        const data = await res.json();
        if (dead || loaderAbort.signal.aborted) return;
        if (!res.ok) throw new Error(data.error || 'Unable to load candles.');

        const incoming = (Array.isArray(data.bars) ? data.bars : [])
          .map((b: Record<string, unknown>) => normalize(b))
          .filter((b: MarketCandle | null): b is MarketCandle => b !== null);

        const merged = dedupeBySecond([...seededBars, ...incoming]);
        if (pendingLatest) {
          const newestSec = merged.length ? Math.floor(merged[merged.length - 1].timestamp / 1000) : 0;
          const liveSec = Math.floor(pendingLatest.timestamp / 1000);
          if (liveSec > newestSec) {
            merged.push(pendingLatest);
          } else if (liveSec === newestSec && merged.length) {
            merged[merged.length - 1] = pendingLatest;
          }
          pendingLatest = null;
        }

        if (merged.length === 0) {
          throw new Error('No valid candles returned for this market.');
        }

        analysisBars = merged;
        currentBar = { ...merged[merged.length - 1] };
        hasMoreForward = Boolean(data.more?.forward);
        series.setData(analysisBars.map(toSeriesBar));
        syncBarTimes();
        chart.timeScale().scrollToRealTime();
        historyReady = true;

        if (!dead) {
          onBarsChangeRef.current([...analysisBars]);
          setCandlesLoading(false);
        }

        // Prefetch one older window immediately if the viewport already exposes the left edge.
        const currentRange = chart.timeScale().getVisibleLogicalRange();
        if (currentRange && currentRange.from < 25 && hasMoreForward && analysisBars[0]) {
          void loadOlderBars(analysisBars[0].timestamp);
        }
      } catch (e) {
        if (dead || loaderAbort.signal.aborted) return;
        setError(e instanceof Error ? e.message : 'Unable to load chart history.');
        setStatus('delayed');
        setCandlesLoading(false);
      }
    };

    const pollQuote = async () => {
      if (dead || cancelled || polling || Date.now() - lastFreshSignalRAt < 10_000) return;
      polling = true;
      const requestStartedAt = Date.now();
      try {
        const response = await fetch(`/api/live-chart/quote?symbol=${encodeURIComponent(ticker)}`, {
          cache: 'no-store',
          signal: loaderAbort.signal,
        });
        if (dead || cancelled || loaderAbort.signal.aborted) return;
        if (!response.ok) throw new Error('Quote request failed');
        const tick = await response.json();
        const mid = Number(
          tick.mid ??
            (Number.isFinite(Number(tick.bid)) && Number.isFinite(Number(tick.ask))
              ? (Number(tick.bid) + Number(tick.ask)) / 2
              : NaN),
        );
        const timestamp = parseMarketTimestamp(tick.timestamp);
        const ageSeconds = Number(tick.quoteAgeSeconds);
        const stale =
          tick.stale === true ||
          timestamp === null ||
          !Number.isFinite(ageSeconds) ||
          ageSeconds > 15 ||
          Date.now() - timestamp > 15_000 ||
          timestamp - Date.now() > 60_000 ||
          lastFreshSignalRAt > requestStartedAt;
        if (!Number.isFinite(mid) || mid <= 0 || timestamp === null || stale) {
          throw new Error('BiQuote fallback quote is stale or has no trustworthy timestamp');
        }
        const barTime = Math.floor(timestamp / bucket) * bucket;
        if (!currentBar || barTime > currentBar.timestamp) {
          currentBar = { timestamp: barTime, open: mid, high: mid, low: mid, close: mid, volume: 0 };
        } else if (barTime === currentBar.timestamp) {
          currentBar = {
            ...currentBar,
            high: Math.max(currentBar.high, mid),
            low: Math.min(currentBar.low, mid),
            close: mid,
          };
        }
        if (currentBar && barTime >= currentBar.timestamp) {
          publishLiveBar({ ...currentBar });
        }
        quoteFailures = 0;
        if (!dead && !cancelled) setStatus('live');
      } catch {
        if (dead || cancelled || loaderAbort.signal.aborted) return;
        quoteFailures++;
        if (quoteFailures >= 1 && !dead && Date.now() - lastFreshSignalRAt >= 10_000) {
          setStatus('delayed');
        }
      } finally {
        polling = false;
      }
    };

    const clearRetry = () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const scheduleRetry = () => {
      if (cancelled || dead) return;
      if (!dead) setStatus('delayed');
      clearRetry();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void connect();
      }, retryDelay);
      retryDelay = Math.min(30_000, Math.round(retryDelay * 1.7));
    };

    const subscribe = async (conn: HubConnection) => {
      await conn.invoke('Subscribe', [ticker]);
      await conn.invoke('SubscribeCandles', [ticker], interval);
      retryDelay = 1500;
      if (!dead && !cancelled) setStatus('connecting');
    };

    const connect = async () => {
      if (cancelled || dead || connecting) return;
      connecting = true;
      try {
        const conn = new HubConnectionBuilder()
          .withUrl('https://biquote.io/hubs/tick')
          .withAutomaticReconnect([0, 2000, 5000, 10000, 20000, 30000])
          .configureLogging(LogLevel.Error)
          .build();
        connection = conn;

        conn.on('ReceiveTick', (tick: Record<string, unknown>) => {
          if (dead || cancelled) return;
          if (String(tick.symbol || '').toUpperCase() !== ticker.toUpperCase()) return;
          const bid = Number(tick.bid);
          const ask = Number(tick.ask);
          const mid = Number(
            tick.mid ?? (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : NaN),
          );
          const receivedAt = Date.now();
          const providerTimestamp = parseMarketTimestamp(tick.timestamp ?? tick.time);
          const timestamp = providerTimestamp ?? receivedAt;
          if (!Number.isFinite(mid) || mid <= 0) return;
          if (
            providerTimestamp !== null &&
            (receivedAt - providerTimestamp > 30_000 || providerTimestamp - receivedAt > 60_000)
          ) {
            if (!dead) setStatus('delayed');
            return;
          }
          const barTime = Math.floor(timestamp / bucket) * bucket;
          if (currentBar && barTime < currentBar.timestamp) return;
          if (providerTimestamp !== null && providerTimestamp < lastSignalRTickTimestamp) return;
          if (providerTimestamp !== null) lastSignalRTickTimestamp = providerTimestamp;
          lastFreshSignalRAt = receivedAt;
          quoteFailures = 0;

          if (!currentBar || barTime > currentBar.timestamp) {
            currentBar = { timestamp: barTime, open: mid, high: mid, low: mid, close: mid, volume: 0 };
          } else if (barTime === currentBar.timestamp) {
            currentBar = {
              ...currentBar,
              high: Math.max(currentBar.high, mid),
              low: Math.min(currentBar.low, mid),
              close: mid,
            };
          } else {
            return;
          }
          publishLiveBar({ ...currentBar });
          if (!dead) setStatus('live');
        });

        conn.on('ReceiveCandle', (raw: Record<string, unknown>) => {
          if (dead || cancelled) return;
          if (
            String(raw.symbol || '').toUpperCase() !== ticker.toUpperCase() ||
            String(raw.interval || '').toLowerCase() !== interval
          ) {
            return;
          }
          const bar = normalize(raw);
          if (!bar || (currentBar && bar.timestamp < currentBar.timestamp)) return;
          if (currentBar && bar.timestamp === currentBar.timestamp) {
            currentBar = {
              timestamp: bar.timestamp,
              open: currentBar.open,
              high: Math.max(currentBar.high, bar.high),
              low: Math.min(currentBar.low, bar.low),
              close: bar.close,
              volume: Math.max(Number(currentBar.volume ?? 0), Number(bar.volume ?? 0)),
            };
          } else {
            currentBar = bar;
          }
          lastFreshSignalRAt = Date.now();
          quoteFailures = 0;
          publishLiveBar({ ...currentBar });
          if (!dead) setStatus('live');
        });

        conn.onreconnecting(() => {
          if (!dead && !cancelled && quoteFailures >= 3) setStatus('delayed');
        });
        conn.onreconnected(async () => {
          if (cancelled || dead) return;
          if (!dead) setStatus('connecting');
          try {
            await subscribe(conn);
          } catch {
            scheduleRetry();
          }
        });
        conn.onclose(() => {
          if (!cancelled && !dead) {
            if (!dead && quoteFailures >= 3) setStatus('delayed');
            scheduleRetry();
          }
        });

        await conn.start();
        if (cancelled || dead) {
          await conn.stop();
          return;
        }
        await subscribe(conn);
      } catch {
        scheduleRetry();
      } finally {
        connecting = false;
      }
    };

    void loadInitial();
    const pollTimer = setInterval(() => {
      void pollQuote();
    }, 5_000);
    void pollQuote();
    void connect();

    return () => {
      dead = true;
      cancelled = true;
      loaderAbort.abort();
      clearRetry();
      clearInterval(pollTimer);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleVisibleRangeChange);
      if (connection) {
        connection.off('ReceiveTick');
        connection.off('ReceiveCandle');
        void connection.stop();
        connection = null;
      }
      series.detachPrimitive(primitive);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      primitiveRef.current = null;
    };
  }, [ticker, precision, interval]);

  useEffect(() => {
    const rafId = window.requestAnimationFrame(() => {
      const primitive = primitiveRef.current;
      if (!primitive) return;

      if (strategyMode === 'snd') {
        const currentSnd = sndSnapshotRef.current;
        if (!sndZonesVisible || !currentSnd) {
          primitive.setScene({ zones: [], lines: [], tags: [] });
          return;
        }
        primitive.setScene(buildSupplyDemandOverlayScene(currentSnd, sndLayers));
        return;
      }

      const currentStructure = structureRef.current;
      if (!structureVisible || !currentStructure) {
        primitive.setScene({ zones: [], lines: [], tags: [] });
        return;
      }

      primitive.setScene(buildStructureOverlayScene(currentStructure, layers));
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    ticker,
    precision,
    interval,
    strategyMode,
    structureOverlayKey,
    structureVisible,
    layers,
    sndOverlayKey,
    sndZonesVisible,
    sndLayers,
  ]);

  return (
    <section
      ref={terminalRef}
      className={`${
        isFullscreen
          ? 'fixed inset-0 z-[100] flex h-[100dvh] w-screen max-w-none flex-col overflow-hidden rounded-none border-0'
          : 'relative isolate -mx-3 w-[calc(100%+1.5rem)] min-w-0 overflow-hidden rounded-none border-y border-x-0 border-slate-800/80 sm:mx-0 sm:w-full sm:rounded-xl sm:border'
      } bg-[#0B111D]`}
    >
      <div className="relative flex min-h-[58px] items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2">
        <div className="flex min-w-0 shrink-0 items-center gap-3 sm:gap-4">
          <PairSelector compact value={symbol} onChange={onPairChange} />
          <div ref={tfMenuRef} className="relative sm:hidden">
            <button
              ref={tfTriggerRef}
              type="button"
              onClick={() => {
                if (tfMenuOpen) {
                  setTfMenuOpen(false);
                  return;
                }
                const rect = tfTriggerRef.current?.getBoundingClientRect();
                if (rect) {
                  const left = Math.max(12, rect.left);
                  setTfMenuPosition({
                    top: rect.bottom + 8,
                    left,
                    width: Math.max(0, Math.min(288, window.innerWidth - left - 12)),
                  });
                }
                setTfMenuOpen(true);
              }}
              aria-haspopup="listbox"
              aria-expanded={tfMenuOpen}
              aria-label={`Timeframe ${timeframe}, tap to change`}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-[#121B2E] px-3 font-[family-name:var(--font-mono)] text-xs font-semibold tracking-tight text-sky-300 ring-1 ring-slate-700/80 transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <span>{timeframe}</span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-slate-400 transition-transform duration-150 ${
                  tfMenuOpen ? 'rotate-180 text-sky-300' : ''
                }`}
              />
            </button>
            {tfMenuOpen && tfMenuPosition && typeof document !== 'undefined' && createPortal(
              <>
                <div
                  aria-hidden="true"
                  onClick={() => setTfMenuOpen(false)}
                  className="fixed inset-0 z-[130] bg-black/25 sm:hidden"
                />
                <div
                  ref={tfMenuRef}
                  role="listbox"
                  aria-label="Select chart timeframe"
                  style={{
                    position: 'fixed',
                    top: tfMenuPosition.top,
                    left: tfMenuPosition.left,
                    width: tfMenuPosition.width,
                  }}
                  className="z-[140] max-h-[min(360px,calc(100dvh-6rem))] overflow-y-auto rounded-xl bg-[#0D1320] p-1.5 shadow-2xl ring-1 ring-slate-700/80"
                >
                  <p className="px-3 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                    Timeframe
                  </p>
                  <div className="space-y-0.5">
                    {TIMEFRAME_OPTIONS.map((option) => {
                      const active = timeframe === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="option"
                          aria-selected={active}
                          onClick={() => {
                            onTimeframeChange(option.value);
                            setTfMenuOpen(false);
                            tfTriggerRef.current?.focus();
                          }}
                          className={`flex min-h-[42px] w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                            active
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'text-slate-200 hover:bg-slate-800/80'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <span className="w-8 font-[family-name:var(--font-mono)] text-xs font-semibold">
                              {option.value}
                            </span>
                            <span className={`text-xs ${
                              active ? 'text-sky-200/80' : 'text-slate-400'
                            }`}>
                              {option.label}
                            </span>
                          </div>
                          {active && <Check className="h-3.5 w-3.5 shrink-0 text-sky-300" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>,
              document.body,
            )}}
          </div>
          <div className="hidden min-w-0 items-center gap-0.5 overflow-x-auto scrollbar-none sm:flex">
            {TIMEFRAME_OPTIONS.map(({ value: item }) => (
              <button
                key={item}
                type="button"
                onClick={() => onTimeframeChange(item)}
                aria-pressed={timeframe === item}
                className={`shrink-0 rounded-md px-1.5 py-2 font-[family-name:var(--font-mono)] text-[11px] font-semibold transition-colors ${
                  timeframe === item
                    ? 'bg-sky-500/15 text-sky-300'
                    : 'text-slate-500 hover:bg-slate-800 hover:text-slate-200'
                }`}
              >
                {item}
              </button>
            ))}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 sm:min-w-0 sm:gap-2">
          <button
            ref={settingsTriggerRef}
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            aria-label="Chart strategy and layer settings"
            title="Chart settings"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <Settings className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onDownloadSnapshot}
            disabled={barCount < 2 || isSnapshotting}
            aria-label="Download chart snapshot"
            title={isSnapshotting ? "Capturing snapshot…" : "Download Snapshot"}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isSnapshotting ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            aria-label={isFullscreen ? 'Exit full screen chart' : 'Open chart in full screen'}
            title={isFullscreen ? 'Exit full screen' : 'Full screen'}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        </div>
      </div>
      <div
        className={
          isFullscreen
            ? 'relative min-h-0 w-full flex-1 [contain:layout_paint_style]'
            : 'relative h-[min(66svh,620px)] min-h-[390px] w-full [contain:layout_paint_style] sm:h-[620px]'
        }
      >
        <div ref={host} className="h-full min-h-0 w-full [contain:layout_paint_style]" />
        {candlesLoading && (
          <div
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[#0B111D]/85"
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-col items-center gap-3">
              <span className="relative flex h-9 w-9 items-center justify-center">
                <span className="absolute inset-0 animate-ping rounded-full bg-sky-400/20" />
                <span className="absolute inset-1 rounded-full border border-sky-400/35" />
                <span className="h-2 w-2 animate-pulse rounded-full bg-sky-300 shadow-[0_0_16px_rgba(56,189,248,0.9)]" />
              </span>
              <span className="font-[family-name:var(--font-display)] text-lg font-bold tracking-tight text-slate-100 sm:text-xl">
                TRACEFX <span className="text-cyan-300">LENS</span>
              </span>
            </div>
          </div>
        )}
      </div>
      {error && (
        <p role="status" className="border-t border-rose-500/20 bg-rose-500/5 px-3 py-2 text-xs text-rose-300">
          {error}
        </p>
      )}
      {settingsOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[120] flex items-center justify-center bg-[#04070E]/75 p-4 backdrop-blur-sm"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                setSettingsOpen(false);
                settingsTriggerRef.current?.focus();
              }
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="chart-settings-modal-title"
              className="w-full max-w-md overflow-hidden rounded-xl border border-slate-700/80 bg-[#0D1320] text-slate-100 shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
                <h2
                  id="chart-settings-modal-title"
                  className="font-[family-name:var(--font-display)] text-base font-semibold tracking-tight text-white"
                >
                  Chart Settings
                </h2>
                <button
                  ref={settingsCloseBtnRef}
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false);
                    settingsTriggerRef.current?.focus();
                  }}
                  aria-label="Close chart settings"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="max-h-[75dvh] space-y-5 overflow-y-auto px-5 py-5">
                <section className="space-y-2.5">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                    Strategy Mode
                  </p>
                  <div
                    role="radiogroup"
                    aria-label="Chart strategy mode"
                    className="grid grid-cols-2 gap-1.5 rounded-lg bg-[#090D16] p-1"
                  >
                    {(
                      [
                        { value: 'ms', label: 'Market Structure' },
                        { value: 'snd', label: 'Supply & Demand' },
                      ] as const
                    ).map((option) => {
                      const active = strategyMode === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => onStrategyModeChange(option.value)}
                          className={`min-h-[42px] rounded-md px-3 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                            active
                              ? 'bg-sky-500/20 text-sky-300'
                              : 'text-slate-400 hover:bg-slate-800/80 hover:text-slate-100'
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-2.5">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                    Overlay Visibility
                  </p>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={strategyMode === 'snd' ? sndZonesVisible : structureVisible}
                    onClick={() =>
                      strategyMode === 'snd'
                        ? setSndZonesVisible((v) => !v)
                        : setStructureVisible((v) => !v)
                    }
                    className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-lg bg-[#090D16] px-3.5 py-2.5 text-left transition-colors hover:bg-slate-800/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    <span className="text-sm font-medium text-slate-200">
                      {strategyMode === 'snd' ? 'Show S&D Zones overlay' : 'Show Structure overlay'}
                    </span>
                    <span
                      aria-hidden="true"
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                        (strategyMode === 'snd' ? sndZonesVisible : structureVisible)
                          ? 'bg-sky-500'
                          : 'bg-slate-700'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                          (strategyMode === 'snd' ? sndZonesVisible : structureVisible)
                            ? 'translate-x-6'
                            : 'translate-x-1'
                        }`}
                      />
                    </span>
                  </button>
                </section>

                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                      Visible Layers
                    </p>
                    {!(strategyMode === 'snd' ? sndZonesVisible : structureVisible) && (
                      <span className="text-[11px] text-slate-500">Overlay off</span>
                    )}
                  </div>
                  <div
                    className={`space-y-1 rounded-lg bg-[#090D16] p-1.5 transition-opacity ${
                      (strategyMode === 'snd' ? sndZonesVisible : structureVisible)
                        ? 'opacity-100'
                        : 'opacity-45'
                    }`}
                  >
                    {strategyMode === 'snd'
                      ? (
                          [
                            { key: 'demand', label: 'Demand zones' },
                            { key: 'supply', label: 'Supply zones' },
                            { key: 'freshOnly', label: 'Fresh zones only' },
                            { key: 'reversals', label: 'Reversals (DBR / RBD)' },
                            { key: 'continuations', label: 'Continuations (RBR / DBD)' },
                            { key: 'labels', label: 'Pattern & touch labels' },
                          ] as const
                        ).map((item) => (
                          <label
                            key={item.key}
                            className={`flex min-h-[40px] items-center gap-3 rounded-md px-3 py-2 text-sm text-slate-200 transition-colors ${
                              sndZonesVisible
                                ? 'cursor-pointer hover:bg-slate-800/80'
                                : 'cursor-not-allowed'
                            }`}
                          >
                            <input
                              type="checkbox"
                              disabled={!sndZonesVisible}
                              checked={sndLayers[item.key]}
                              onChange={(e) =>
                                setSndLayers((current) => ({
                                  ...current,
                                  [item.key]: e.target.checked,
                                }))
                              }
                              className="h-4 w-4 rounded accent-sky-400 disabled:cursor-not-allowed"
                            />
                            <span>{item.label}</span>
                          </label>
                        ))
                      : (
                          [
                            { key: 'swings', label: 'Swing highs / lows' },
                            { key: 'breaks', label: 'BOS / CHoCH' },
                            { key: 'sweeps', label: 'Liquidity sweeps' },
                            { key: 'fvgs', label: 'FVGs' },
                            { key: 'bprs', label: 'Balanced price ranges' },
                            { key: 'orderBlocks', label: 'Order Blocks' },
                            { key: 'liquidity', label: 'Equal highs / lows' },
                          ] as const
                        ).map((item) => (
                          <label
                            key={item.key}
                            className={`flex min-h-[40px] items-center gap-3 rounded-md px-3 py-2 text-sm text-slate-200 transition-colors ${
                              structureVisible
                                ? 'cursor-pointer hover:bg-slate-800/80'
                                : 'cursor-not-allowed'
                            }`}
                          >
                            <input
                              type="checkbox"
                              disabled={!structureVisible}
                              checked={layers[item.key]}
                              onChange={(e) =>
                                setLayers((current) => ({
                                  ...current,
                                  [item.key]: e.target.checked,
                                }))
                              }
                              className="h-4 w-4 rounded accent-sky-400 disabled:cursor-not-allowed"
                            />
                            <span>{item.label}</span>
                          </label>
                        ))}
                  </div>
                </section>
              </div>

              <div className="flex items-center justify-end border-t border-slate-800 px-5 py-3.5">
                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false);
                    settingsTriggerRef.current?.focus();
                  }}
                  className="min-h-[40px] rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                >
                  Done
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
}

export const LiveKlineChart = React.memo(
  LiveKlineChartInner,
  (previous, next) =>
    previous.symbol === next.symbol &&
    previous.timeframe === next.timeframe &&
    previous.precision === next.precision &&
    previous.strategyMode === next.strategyMode &&
    previous.onStrategyModeChange === next.onStrategyModeChange &&
    previous.structureOverlayKey === next.structureOverlayKey &&
    previous.sndOverlayKey === next.sndOverlayKey &&
    previous.onPairChange === next.onPairChange &&
    previous.onTimeframeChange === next.onTimeframeChange &&
    previous.onBarsChange === next.onBarsChange &&
    previous.onDownloadSnapshot === next.onDownloadSnapshot &&
    previous.isSnapshotting === next.isSnapshotting &&
    previous.barCount === next.barCount,
);
