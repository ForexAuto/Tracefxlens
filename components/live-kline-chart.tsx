'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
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
import {
  MarketStructurePrimitive,
  type StructureLineItem,
  type StructureOverlayScene,
  type StructureTagItem,
  type StructureZoneItem,
} from '@/lib/lightweight-structure-primitive';

const INTERVALS: Record<string, string> = {
  M1: '1m',
  M5: '5m',
  M15: '15m',
  M30: '30m',
  H1: '1h',
  H4: '4h',
  D1: '1d',
};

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
  structure,
  structureOverlayKey,
  initialBars,
}: {
  symbol: string;
  timeframe: string;
  precision: number;
  initialBars: MarketCandle[];
  onPairChange: (symbol: string) => void;
  onTimeframeChange: (timeframe: string) => void;
  onBarsChange: (bars: MarketCandle[]) => void;
  structure: MarketStructureSnapshot | null;
  structureOverlayKey: string;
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
  const [layerMenuOpen, setLayerMenuOpen] = useState(false);
  const [layers, setLayers] = useState(() => {
    const defaults = {
      swings: false,
      breaks: true,
      sweeps: false,
      fvgs: true,
      tinyFvgs: false,
      bprs: false,
      orderBlocks: true,
      liquidity: false,
    };
    try {
      const raw = window.localStorage.getItem('tracefx-live-chart-overlay-prefs-v4');
      if (!raw) return defaults;
      const saved = JSON.parse(raw) as { layers?: Partial<typeof defaults> };
      return saved.layers ? { ...defaults, ...saved.layers, bprs: false } : defaults;
    } catch {
      return defaults;
    }
  });

  const fullscreenRef = useRef(fallbackFullscreen);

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
      if (event.key === 'Escape') setFallbackFullscreen(false);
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

  const ticker = useMemo(() => symbol.replace(/[^A-Z0-9]/gi, '').toUpperCase(), [symbol]);
  const interval = useMemo(() => INTERVALS[timeframe] || '1h', [timeframe]);
  const structureRef = useRef(structure);
  const initialBarsRef = useRef(initialBars);
  const onBarsChangeRef = useRef(onBarsChange);

  useEffect(() => {
    structureRef.current = structure;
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

      const currentStructure = structureRef.current;
      if (!structureVisible || !currentStructure) {
        primitive.setScene({ zones: [], lines: [], tags: [] });
        return;
      }

      const zones: StructureZoneItem[] = [];
      const lines: StructureLineItem[] = [];
      const tags: StructureTagItem[] = [];

      const findingKey = (finding: (typeof currentStructure.findings)[number]) =>
        `${finding.kind}-${finding.timestamp ?? 0}-${finding.startTimestamp ?? 0}-${finding.price ?? 0}`.replace(
          /[^a-zA-Z0-9_-]/g,
          '_',
        );

      const addTag = (id: string, timestamp: number, price: number, label: string, color: string) => {
        tags.push({ id, time: toUtcSec(timestamp), price, label, color });
      };

      if (layers.swings) {
        currentStructure.swingPoints.forEach((point) =>
          addTag(
            `tracefx-swing-${point.kind}-${point.timestamp}`,
            point.timestamp,
            point.price,
            point.kind === 'high' ? 'SH' : 'SL',
            point.kind === 'high' ? '#F59E0B' : '#38BDF8',
          ),
        );
      }

      currentStructure.findings.forEach((finding) => {
        if (
          (finding.kind === 'BOS' || finding.kind === 'CHoCH') &&
          layers.breaks &&
          finding.price !== undefined &&
          finding.timestamp &&
          finding.startTimestamp !== undefined
        ) {
          lines.push({
            id: `tracefx-break-line-${findingKey(finding)}`,
            startTime: toUtcSec(finding.startTimestamp),
            endTime: toUtcSec(finding.timestamp),
            startPrice: finding.price,
            endPrice: finding.price,
            color: finding.direction === 'Bullish' ? '#34D399' : '#FB7185',
            label: finding.kind,
          });
        }

        if (
          finding.kind === 'Liquidity sweep' &&
          layers.sweeps &&
          finding.price !== undefined &&
          finding.timestamp &&
          finding.startTimestamp !== undefined &&
          finding.wickPrice !== undefined
        ) {
          const color = finding.direction === 'Bullish' ? '#34D399' : '#FB7185';
          const id = `tracefx-sweep-${findingKey(finding)}`;
          lines.push({
            id: `${id}-pool`,
            startTime: toUtcSec(finding.startTimestamp),
            endTime: toUtcSec(finding.timestamp),
            startPrice: finding.price,
            endPrice: finding.price,
            color,
            label: finding.direction === 'Bullish' ? 'SSL' : 'BSL',
          });
          lines.push({
            id: `${id}-wick`,
            startTime: toUtcSec(finding.timestamp),
            endTime: toUtcSec(finding.timestamp),
            startPrice: finding.price,
            endPrice: finding.wickPrice,
            color,
          });
        }

        if (
          (finding.kind === 'Equal highs' || finding.kind === 'Equal lows') &&
          layers.liquidity &&
          finding.price !== undefined &&
          finding.timestamp &&
          finding.startTimestamp !== undefined
        ) {
          lines.push({
            id: `tracefx-equal-line-${findingKey(finding)}`,
            startTime: toUtcSec(finding.startTimestamp),
            endTime: toUtcSec(finding.timestamp),
            startPrice: finding.price,
            endPrice: finding.price,
            color: finding.kind === 'Equal highs' ? '#FBBF24' : '#60A5FA',
            label: finding.kind === 'Equal highs' ? 'EQH' : 'EQL',
          });
        }

        if (
          (finding.kind === 'FVG' || finding.kind === 'IFVG') &&
          layers.fvgs &&
          !finding.mitigated &&
          finding.zoneState !== 'filled' &&
          finding.zoneState !== 'invalidated' &&
          finding.zoneHigh !== undefined &&
          finding.zoneLow !== undefined &&
          finding.startTimestamp !== undefined &&
          finding.timestamp !== undefined &&
          !(
            finding.quality === 'tiny' &&
            (finding.displacement ?? 0) < 0.72 &&
            !finding.structuralContext &&
            !layers.tinyFvgs
          )
        ) {
          const inverse = finding.kind === 'IFVG';
          const color = inverse
            ? 'rgba(250,204,21,.48)'
            : finding.direction === 'Bullish'
              ? 'rgba(52,211,153,.42)'
              : 'rgba(251,113,133,.42)';
          const fill = inverse
            ? 'rgba(250,204,21,.12)'
            : finding.direction === 'Bullish'
              ? 'rgba(52,211,153,.10)'
              : 'rgba(251,113,133,.10)';
          zones.push({
            id: `tracefx-fvg-${findingKey(finding)}`,
            startTime: toUtcSec(finding.startTimestamp),
            endTime: toUtcSec(currentStructure.lastTimestamp),
            high: finding.zoneHigh,
            low: finding.zoneLow,
            color,
            fill,
          });
          addTag(
            `tracefx-fvg-tag-${findingKey(finding)}`,
            finding.timestamp,
            finding.price ?? (finding.zoneHigh + finding.zoneLow) / 2,
            inverse ? 'IFVG' : 'FVG',
            inverse ? '#FACC15' : finding.direction === 'Bullish' ? '#34D399' : '#FB7185',
          );
        }

        if (
          finding.kind === 'Order Block' &&
          layers.orderBlocks &&
          !finding.mitigated &&
          finding.zoneState !== 'filled' &&
          finding.zoneState !== 'invalidated' &&
          finding.zoneHigh !== undefined &&
          finding.zoneLow !== undefined &&
          finding.startTimestamp !== undefined &&
          finding.timestamp !== undefined
        ) {
          const bullish = finding.direction === 'Bullish';
          zones.push({
            id: `tracefx-order-block-${findingKey(finding)}`,
            startTime: toUtcSec(finding.startTimestamp),
            endTime: toUtcSec(currentStructure.lastTimestamp),
            high: finding.zoneHigh,
            low: finding.zoneLow,
            color: bullish ? 'rgba(52,211,153,.58)' : 'rgba(251,113,133,.58)',
            fill: bullish ? 'rgba(52,211,153,.14)' : 'rgba(251,113,133,.14)',
          });
          addTag(
            `tracefx-order-block-tag-${findingKey(finding)}`,
            finding.timestamp,
            finding.price ?? (finding.zoneHigh + finding.zoneLow) / 2,
            'OB',
            bullish ? '#34D399' : '#FB7185',
          );
        }

        if (
          finding.kind === 'BPR' &&
          layers.bprs &&
          !finding.mitigated &&
          finding.zoneState !== 'filled' &&
          finding.zoneState !== 'invalidated' &&
          finding.zoneHigh !== undefined &&
          finding.zoneLow !== undefined &&
          finding.startTimestamp !== undefined &&
          finding.timestamp !== undefined
        ) {
          zones.push({
            id: `tracefx-bpr-${findingKey(finding)}`,
            startTime: toUtcSec(finding.startTimestamp),
            endTime: toUtcSec(currentStructure.lastTimestamp),
            high: finding.zoneHigh,
            low: finding.zoneLow,
            color: 'rgba(167,139,250,.55)',
            fill: 'rgba(167,139,250,.13)',
          });
          addTag(
            `tracefx-bpr-tag-${findingKey(finding)}`,
            finding.timestamp,
            finding.price ?? (finding.zoneHigh + finding.zoneLow) / 2,
            'BPR',
            '#C4B5FD',
          );
        }
      });

      const scene: StructureOverlayScene = { zones, lines, tags };
      primitive.setScene(scene);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [ticker, precision, interval, structureOverlayKey, structureVisible, layers]);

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
        <div className="min-w-0">
          <PairSelector compact value={symbol} onChange={onPairChange} />
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto scrollbar-none">
            {['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'].map((item) => (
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
          <button
            type="button"
            onClick={() => setStructureVisible((v) => !v)}
            aria-pressed={structureVisible}
            className={`shrink-0 rounded-md px-2 py-1.5 text-[10px] font-semibold transition-colors ${
              structureVisible ? 'bg-sky-500/15 text-sky-300' : 'text-slate-500 hover:bg-slate-800'
            }`}
          >
            Structure
          </button>
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setLayerMenuOpen((v) => !v)}
              aria-expanded={layerMenuOpen}
              aria-label="Structure overlay settings"
              className="rounded-md border border-slate-800 px-2 py-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <span className="text-[10px]">Layers</span>
            </button>
            {layerMenuOpen && (
              <div className="absolute right-0 top-full z-30 mt-2 w-44 rounded-lg border border-slate-700 bg-[#101827] p-2 shadow-xl">
                {(
                  [
                    { key: 'swings', label: 'Swing highs / lows' },
                    { key: 'breaks', label: 'BOS / CHoCH' },
                    { key: 'sweeps', label: 'Liquidity sweeps' },
                    { key: 'fvgs', label: 'FVGs and IFVGs' },
                    { key: 'tinyFvgs', label: 'Show tiny FVGs' },
                    { key: 'bprs', label: 'Balanced price ranges' },
                    { key: 'orderBlocks', label: 'Order Blocks' },
                    { key: 'liquidity', label: 'Equal highs / lows' },
                  ] as const
                ).map((item) => (
                  <label
                    key={item.key}
                    className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 text-[11px] text-slate-300 hover:bg-slate-800"
                  >
                    <input
                      type="checkbox"
                      checked={layers[item.key]}
                      onChange={(e) =>
                        setLayers((current) => ({ ...current, [item.key]: e.target.checked }))
                      }
                      className="accent-sky-400"
                    />
                    {item.label}
                  </label>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            aria-label={isFullscreen ? 'Exit full screen chart' : 'Open chart in full screen'}
            title={isFullscreen ? 'Exit full screen' : 'Full screen'}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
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
    </section>
  );
}

export const LiveKlineChart = React.memo(
  LiveKlineChartInner,
  (previous, next) =>
    previous.symbol === next.symbol &&
    previous.timeframe === next.timeframe &&
    previous.precision === next.precision &&
    previous.structureOverlayKey === next.structureOverlayKey &&
    previous.onPairChange === next.onPairChange &&
    previous.onTimeframeChange === next.onTimeframeChange &&
    previous.onBarsChange === next.onBarsChange,
);
