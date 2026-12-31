import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  type CandlestickData,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  formatStructurePrice,
  type MarketCandle,
  type MarketStructureSnapshot,
} from '@/lib/live-market-structure';
import {
  MarketStructurePrimitive,
  type StructureLineItem,
  type StructureOverlayScene,
  type StructureTagItem,
  type StructureZoneItem,
} from '@/lib/lightweight-structure-primitive';

export const OVERLAY_PREFS_STORAGE_KEY = 'tracefx-live-chart-overlay-prefs-v4';

export interface StructureOverlayLayers {
  swings: boolean;
  breaks: boolean;
  sweeps: boolean;
  fvgs: boolean;
  bprs: boolean;
  orderBlocks: boolean;
  liquidity: boolean;
}

export const DEFAULT_STRUCTURE_LAYERS: StructureOverlayLayers = {
  swings: false,
  breaks: true,
  sweeps: false,
  fvgs: true,
  bprs: false,
  orderBlocks: true,
  liquidity: false,
};

const INTERVAL_MAP: Record<string, string> = {
  M1: '1m',
  M5: '5m',
  M15: '15m',
  M30: '30m',
  H1: '1h',
  H4: '4h',
  D1: '1d',
};

const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
const SNAPSHOT_WIDTH = 1440;
const SNAPSHOT_CHART_HEIGHT = 810;
const SNAPSHOT_HEADER_HEIGHT = 56;

const toUtcSec = (ms: number): UTCTimestamp => Math.floor(ms / 1000) as UTCTimestamp;

const toSeriesBar = (bar: MarketCandle): CandlestickData<UTCTimestamp> => ({
  time: toUtcSec(bar.timestamp),
  open: bar.open,
  high: bar.high,
  low: bar.low,
  close: bar.close,
});

function dedupeBySecond(bars: MarketCandle[]): MarketCandle[] {
  const bySec = new Map<number, MarketCandle>();
  for (const bar of bars) {
    if (
      !Number.isFinite(bar.timestamp) ||
      ![bar.open, bar.high, bar.low, bar.close].every((v) => Number.isFinite(v) && v > 0) ||
      bar.high < Math.max(bar.open, bar.close, bar.low) ||
      bar.low > Math.min(bar.open, bar.close, bar.high)
    ) {
      continue;
    }
    bySec.set(Math.floor(bar.timestamp / 1000), bar);
  }
  return Array.from(bySec.values()).sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Shared overlay builder used by both the live Lightweight Charts terminal
 * and offscreen desktop snapshot rendering.
 */
export function buildStructureOverlayScene(
  currentStructure: MarketStructureSnapshot,
  layers: StructureOverlayLayers,
): StructureOverlayScene {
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
      finding.kind === 'FVG' &&
      finding.quality !== 'tiny' &&
      finding.quality !== 'small' &&
      layers.fvgs &&
      !finding.mitigated &&
      finding.zoneState !== 'filled' &&
      finding.zoneState !== 'invalidated' &&
      finding.zoneHigh !== undefined &&
      finding.zoneLow !== undefined &&
      finding.startTimestamp !== undefined &&
      finding.timestamp !== undefined
    ) {
      const hasObConfluence = Boolean(finding.obOverlap);
      const color =
        finding.direction === 'Bullish'
          ? hasObConfluence
            ? 'rgba(52,211,153,.72)'
            : 'rgba(52,211,153,.42)'
          : hasObConfluence
            ? 'rgba(251,113,133,.72)'
            : 'rgba(251,113,133,.42)';
      const fill =
        finding.direction === 'Bullish'
          ? hasObConfluence
            ? 'rgba(52,211,153,.18)'
            : 'rgba(52,211,153,.10)'
          : hasObConfluence
            ? 'rgba(251,113,133,.18)'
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
        hasObConfluence ? 'OB+FVG' : 'FVG',
        finding.direction === 'Bullish' ? '#34D399' : '#FB7185',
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

  return { zones, lines, tags };
}

function readOverlayPrefs(): { structureVisible: boolean; layers: StructureOverlayLayers } {
  try {
    const raw = window.localStorage.getItem(OVERLAY_PREFS_STORAGE_KEY);
    if (!raw) return { structureVisible: true, layers: { ...DEFAULT_STRUCTURE_LAYERS } };
    const saved = JSON.parse(raw) as {
      structureVisible?: unknown;
      layers?: Partial<StructureOverlayLayers>;
    };
    return {
      structureVisible: typeof saved.structureVisible === 'boolean' ? saved.structureVisible : true,
      layers: saved.layers
        ? { ...DEFAULT_STRUCTURE_LAYERS, ...saved.layers }
        : { ...DEFAULT_STRUCTURE_LAYERS },
    };
  } catch {
    return { structureVisible: true, layers: { ...DEFAULT_STRUCTURE_LAYERS } };
  }
}

function waitTwoFrames(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => resolve());
    });
  });
}

function formatSnapshotFileName(symbol: string, timeframe: string, now: Date): string {
  const safeSymbol = symbol.replace(/[^A-Z0-9]/gi, '').toUpperCase() || 'CHART';
  const safeTf = timeframe.replace(/[^A-Z0-9]/gi, '').toUpperCase() || 'H1';
  const stamp = now.toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  return `${safeSymbol}-${safeTf}-${stamp}Z.png`;
}

function triggerCanvasDownload(canvas: HTMLCanvasElement, filename: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => {
        if (!blob) {
          try {
            const url = canvas.toDataURL('image/png');
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = filename;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            resolve();
          } catch (err) {
            reject(err instanceof Error ? err : new Error('Snapshot export failed.'));
          }
          return;
        }
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        resolve();
      }, 'image/png');
      return;
    }

    try {
      const url = canvas.toDataURL('image/png');
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      resolve();
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Snapshot export failed.'));
    }
  });
}

export async function downloadDesktopChartSnapshot(params: {
  symbol: string;
  timeframe: string;
  precision: number;
  bars: MarketCandle[];
  structure: MarketStructureSnapshot | null;
}): Promise<void> {
  const { symbol, timeframe, precision, bars, structure } = params;
  const cleanBars = dedupeBySecond(bars);
  if (cleanBars.length < 2) {
    throw new Error('Wait for chart candles to load before downloading a snapshot.');
  }

  const interval = INTERVAL_MAP[timeframe] || '1h';
  const prefs = readOverlayPrefs();

  const container = document.createElement('div');
  container.setAttribute('aria-hidden', 'true');
  container.style.position = 'fixed';
  container.style.left = '-10000px';
  container.style.top = '0';
  container.style.width = `${SNAPSHOT_WIDTH}px`;
  container.style.height = `${SNAPSHOT_CHART_HEIGHT}px`;
  container.style.pointerEvents = 'none';
  container.style.opacity = '0';
  container.style.zIndex = '-1';
  document.body.appendChild(container);

  let chart: ReturnType<typeof createChart> | null = null;
  try {
    chart = createChart(container, {
      width: SNAPSHOT_WIDTH,
      height: SNAPSHOT_CHART_HEIGHT,
      layout: {
        background: { type: ColorType.Solid, color: '#0B111D' },
        textColor: 'rgba(148, 163, 184, 0.9)',
        fontFamily: MONO_FONT,
        fontSize: 12,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.08)', style: LineStyle.Dashed },
        horzLines: { color: 'rgba(148, 163, 184, 0.10)', style: LineStyle.Dashed },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
      },
      rightPriceScale: {
        borderColor: 'rgba(30, 41, 59, 0.85)',
        scaleMargins: { top: 0.12, bottom: 0.12 },
      },
      timeScale: {
        borderColor: 'rgba(30, 41, 59, 0.85)',
        timeVisible: interval !== '1d',
        secondsVisible: false,
        barSpacing: 8.5,
        minBarSpacing: 1.5,
        rightOffset: 4,
        rightOffsetPixels: 28,
        fixLeftEdge: true,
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

    series.setData(cleanBars.map(toSeriesBar));
    primitive.setBarTimes(cleanBars.map((bar) => Math.floor(bar.timestamp / 1000)));
    if (prefs.structureVisible && structure) {
      primitive.setScene(buildStructureOverlayScene(structure, prefs.layers));
    } else {
      primitive.setScene({ zones: [], lines: [], tags: [] });
    }

    chart.timeScale().scrollToRealTime();
    await waitTwoFrames();

    const chartCanvas = chart.takeScreenshot(true, false);
    const now = new Date();
    const scaleX = chartCanvas.width / SNAPSHOT_WIDTH;
    const scaleY = chartCanvas.height / SNAPSHOT_CHART_HEIGHT;
    const headerPx = Math.round(SNAPSHOT_HEADER_HEIGHT * scaleY);

    const output = document.createElement('canvas');
    output.width = chartCanvas.width;
    output.height = chartCanvas.height + headerPx;

    const ctx = output.getContext('2d');
    if (!ctx) {
      throw new Error('Could not prepare snapshot canvas.');
    }

    // Header bar
    ctx.fillStyle = '#090D16';
    ctx.fillRect(0, 0, output.width, headerPx);
    ctx.fillStyle = '#1E293B';
    ctx.fillRect(0, headerPx - Math.max(1, Math.round(scaleY)), output.width, Math.max(1, Math.round(scaleY)));

    const padX = Math.round(24 * scaleX);
    const midY = Math.round(headerPx / 2);
    ctx.textBaseline = 'middle';

    // Pair + timeframe
    ctx.fillStyle = '#F8FAFC';
    ctx.font = `700 ${Math.round(18 * scaleY)}px ${MONO_FONT}`;
    const titleText = `${symbol.toUpperCase()}  ·  ${timeframe.toUpperCase()}`;
    ctx.fillText(titleText, padX, midY);
    const titleWidth = ctx.measureText(titleText).width;

    if (structure) {
      const biasColor =
        structure.bias === 'Bullish'
          ? '#34D399'
          : structure.bias === 'Bearish'
            ? '#FB7185'
            : '#94A3B8';
      ctx.fillStyle = biasColor;
      ctx.font = `600 ${Math.round(13 * scaleY)}px ${MONO_FONT}`;
      ctx.fillText(`Structure: ${structure.bias}`, padX + titleWidth + Math.round(24 * scaleX), midY);
    }

    // Right side metadata: latest close + UTC timestamp + resolution
    const latest = cleanBars[cleanBars.length - 1];
    const metaRight = `${formatStructurePrice(latest.close, precision)}  ·  ${now
      .toISOString()
      .slice(0, 16)
      .replace('T', ' ')} UTC  ·  1440×810`;
    ctx.textAlign = 'right';
    ctx.fillStyle = '#94A3B8';
    ctx.font = `500 ${Math.round(13 * scaleY)}px ${MONO_FONT}`;
    ctx.fillText(metaRight, output.width - padX, midY);
    ctx.textAlign = 'left';

    // Chart body
    ctx.drawImage(chartCanvas, 0, headerPx);

    await triggerCanvasDownload(output, formatSnapshotFileName(symbol, timeframe, now));
  } finally {
    if (chart) chart.remove();
    container.remove();
  }
}
