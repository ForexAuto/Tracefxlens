import type { DetectedCandleBar } from '@/lib/trading-data';
import { SmartMoneyConcepts } from 'smart-money-concepts';
import { scanChartOpticalGeometry } from '@/lib/chart-optical-scanner';
import { scanChartOpticalGeometry, type ChartOpticalGeometry } from '@/lib/chart-optical-scanner';

export type ChartAnnotationLayer = 'fvg' | 'structure' | 'liquidity' | 'order-blocks';

export interface ChartAnnotation {
  id: string;
  kind: 'FVG' | 'SWING' | 'BOS' | 'CHoCH' | 'EQH' | 'EQL' | 'SWEEP' | 'ORDER_BLOCK';
  label: string;
  tone: 'bullish' | 'bearish' | 'neutral';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  confidence: 'optical' | 'candidate';
  mitigated?: boolean;
}

export interface ChartAnnotationResult {
  plotBox: ChartOpticalGeometry['detectedPlotBox'];
  annotations: ChartAnnotation[];
  candleCount: number;
  pivotCount: number;
  fvgCount: number;
  structureCount: number;
  liquidityCount: number;
  orderBlockCount: number;
}

function candleCloseY(candle: DetectedCandleBar): number {
  if (candle.polarity === 'bullish') return candle.bodyTopY;
  if (candle.polarity === 'bearish') return candle.bodyBottomY;
  return (candle.bodyTopY + candle.bodyBottomY) / 2;
}

function addAnnotation(
  annotations: ChartAnnotation[],
  annotation: ChartAnnotation
): void {
  if (annotations.some((item) => item.id === annotation.id)) return;
  annotations.push(annotation);
}

/**
 * Converts optical chart measurements into conservative, explicitly labelled
 * annotation candidates. It does not ask a language model to invent pixel positions.
 */
export function buildChartAnnotations(geo: ChartOpticalGeometry): ChartAnnotationResult {
  const annotations: ChartAnnotation[] = [];
  const candles = geo.candles;
  const pivots = geo.detectedPivots;

  for (const gap of geo.detectedFvgCandidates) {
    addAnnotation(annotations, {
      id: 'fvg-' + gap.id,
      kind: 'FVG',
      label: (gap.tone === 'bullish' ? 'Bullish' : 'Bearish') + ' FVG' + (gap.mitigatedEndX ? ' · mitigated' : ''),
      tone: gap.tone,
      x1: gap.startX,
      y1: gap.topY,
      x2: gap.mitigatedEndX ?? geo.detectedPlotBox.rightX,
      y2: gap.bottomY,
      confidence: 'optical',
      mitigated: Boolean(gap.mitigatedEndX),
    });
  }

  // Reduce optical pivots to a simple alternating swing sequence. Consecutive
  // same-side pivots collapse to the more extreme point; shallow zigzags are
  // removed using a minimum vertical excursion relative to the visible plot.
  const sortedPivots = [...pivots].sort((a, b) => a.x - b.x);
  const plotHeight = Math.max(1, geo.detectedPlotBox.bottomY - geo.detectedPlotBox.topY);
  const swingThreshold = Math.max(18, plotHeight * 0.045);
  const alternating: typeof sortedPivots = [];
  for (const pivot of sortedPivots) {
    const last = alternating[alternating.length - 1];
    if (!last) {
      alternating.push(pivot);
      continue;
    }
    if (last.kind === pivot.kind) {
      const moreExtreme = pivot.kind === 'high' ? pivot.y < last.y : pivot.y > last.y;
      if (moreExtreme) alternating[alternating.length - 1] = pivot;
      continue;
    }
    if (Math.abs(pivot.y - last.y) < swingThreshold) continue;
    alternating.push(pivot);
  }

  // A second pass removes weak middle turns while preserving alternating highs
  // and lows. This is a display filter only; all raw pivots remain for structure.
  const majorPivots = alternating.filter((pivot, index, list) => {
    const previous = list[index - 1];
    const next = list[index + 1];
    const previousMove = previous ? Math.abs(pivot.y - previous.y) : plotHeight;
    const nextMove = next ? Math.abs(pivot.y - next.y) : plotHeight;
    return Math.max(previousMove, nextMove) >= swingThreshold * 1.35;
  });

  for (const pivot of majorPivots) {
    addAnnotation(annotations, {
      id: 'swing-' + pivot.id,
      kind: 'SWING',
      label: pivot.kind === 'high' ? 'SH' : 'SL',
      tone: pivot.kind === 'high' ? 'bearish' : 'bullish',
      x1: pivot.x,
      y1: pivot.y,
      x2: pivot.x,
      y2: pivot.y,
      confidence: 'optical',
    });
  }

  // Group nearby same-side pivots into a single pool level, and retain the
  // groups for sweep detection so one pool cannot generate repeated sweep tags.
  const liquidityPools: Array<{ kind: 'high' | 'low'; pivots: typeof sortedPivots; level: number; left: number; right: number }> = [];
  for (const kind of ['high', 'low'] as const) {
    const sameKind = sortedPivots
      .filter((pivot) => pivot.kind === kind)
      .sort((a, b) => a.y - b.y);
    const clusters: typeof sameKind[] = [];
    for (const pivot of sameKind) {
      const cluster = clusters.find((items) => {
        const center = items.reduce((sum, item) => sum + item.y, 0) / items.length;
        return Math.abs(pivot.y - center) <= 7;
      });
      if (cluster) cluster.push(pivot);
      else clusters.push([pivot]);
    }

    for (const cluster of clusters) {
      if (cluster.length < 2) continue;
      const left = Math.min(...cluster.map((pivot) => pivot.x));
      const right = Math.max(...cluster.map((pivot) => pivot.x));
      if (right - left < 38) continue;
      const level = cluster.reduce((sum, pivot) => sum + pivot.y, 0) / cluster.length;
      liquidityPools.push({ kind, pivots: cluster, level, left, right });
      const ids = cluster.map((pivot) => pivot.id).sort().join('-');
      addAnnotation(annotations, {
        id: 'pool-' + kind + '-' + ids,
        kind: kind === 'high' ? 'EQH' : 'EQL',
        label: (kind === 'high' ? 'EQH · BSL' : 'EQL · SSL') + ' ×' + cluster.length,
        tone: 'neutral',
        x1: left,
        y1: level,
        x2: right,
        y2: level,
        confidence: 'candidate',
      });
    }
  }
  // Breaks are confirmed only when a later candle's wick AND body close clear
  // the previously detected swing level. The label is classified relative to the
  // preceding detected break direction; this remains a visual candidate, not a trade call.
  const breaks: Array<{ direction: 'bullish' | 'bearish'; pivotX: number; pivotY: number; breakX: number; candleIndex: number }> = [];
  for (const pivot of pivots) {
    const pivotIndex = pivot.candleIndex;
    for (let i = pivotIndex + 1; i < candles.length; i++) {
      const candle = candles[i];
      const closeY = candleCloseY(candle);
      const crossed = pivot.kind === 'high'
        ? candle.highY < pivot.y - 2 && closeY < pivot.y - 2
        : candle.lowY > pivot.y + 2 && closeY > pivot.y + 2;
      if (!crossed) continue;
      breaks.push({
        direction: pivot.kind === 'high' ? 'bullish' : 'bearish',
        pivotX: pivot.x,
        pivotY: pivot.y,
        breakX: candle.x,
        candleIndex: i,
      });
      break;
    }
  }
  breaks.sort((a, b) => a.candleIndex - b.candleIndex);

  let previousDirection: 'bullish' | 'bearish' | null = null;
  const usedBreaks = new Set<string>();
  for (const item of breaks) {
    const key = item.direction + '-' + Math.round(item.pivotX) + '-' + Math.round(item.pivotY);
    if (usedBreaks.has(key)) continue;
    usedBreaks.add(key);
    const kind = previousDirection && previousDirection !== item.direction ? 'CHoCH' : 'BOS';
    addAnnotation(annotations, {
      id: 'break-' + key,
      kind,
      label: kind + (item.direction === 'bullish' ? ' ↑' : ' ↓'),
      tone: item.direction,
      x1: item.pivotX,
      y1: item.pivotY,
      x2: item.breakX,
      y2: item.pivotY,
      confidence: 'candidate',
    });
    previousDirection = item.direction;
  }

  // Sweep detection runs once per grouped pool, not once per pivot. A valid
  // candidate must occur after the pool formed and close back inside its level.
  const usedSweepEvents = new Set<string>();
  for (const pool of liquidityPools) {
    const formedAt = Math.max(...pool.pivots.map((pivot) => pivot.candleIndex));
    for (let i = formedAt + 1; i < candles.length; i++) {
      const candle = candles[i];
      const closeY = candleCloseY(candle);
      const swept = pool.kind === 'high'
        ? candle.highY < pool.level - 3 && closeY > pool.level + 1
        : candle.lowY > pool.level + 3 && closeY < pool.level - 1;
      if (!swept) continue;
      const eventKey = pool.kind + '-' + i;
      if (usedSweepEvents.has(eventKey)) break;
      usedSweepEvents.add(eventKey);
      addAnnotation(annotations, {
        id: 'sweep-pool-' + eventKey,
        kind: 'SWEEP',
        label: pool.kind === 'high' ? 'BSL sweep' : 'SSL sweep',
        tone: 'neutral',
        x1: candle.x,
        y1: pool.level,
        x2: candle.x,
        y2: pool.level,
        confidence: 'candidate',
      });
      break;
    }
  }
  // Order blocks are not inferred from candle colour alone. Only propose the last
  // opposing candle before a detected structural break, and label it as a candidate.
  const usedOrigins = new Set<number>();
  for (const item of breaks) {
    const breakCandle = candles[item.candleIndex];
    const desiredPolarity = item.direction === 'bullish' ? 'bearish' : 'bullish';
    let origin: DetectedCandleBar | null = null;
    for (let i = item.candleIndex - 1; i >= Math.max(0, item.candleIndex - 9); i--) {
      const candidate = candles[i];
      if (candidate.polarity === desiredPolarity && !usedOrigins.has(candidate.index)) {
        origin = candidate;
        break;
      }
    }
    if (!origin || !breakCandle) continue;
    usedOrigins.add(origin.index);
    addAnnotation(annotations, {
      id: 'ob-' + origin.index + '-' + item.candleIndex,
      kind: 'ORDER_BLOCK',
      label: (item.direction === 'bullish' ? 'Bullish' : 'Bearish') + ' OB · cand.',
      tone: item.direction,
      x1: origin.x - origin.width / 2,
      y1: origin.bodyTopY,
      x2: Math.max(origin.x + origin.width, breakCandle.x),
      y2: origin.bodyBottomY,
      confidence: 'candidate',
    });
  }

  const counts = {
    candleCount: candles.length,
    pivotCount: majorPivots.length,
    fvgCount: annotations.filter((item) => item.kind === 'FVG').length,
    structureCount: annotations.filter((item) => item.kind === 'BOS' || item.kind === 'CHoCH').length,
    liquidityCount: annotations.filter((item) => item.kind === 'EQH' || item.kind === 'EQL' || item.kind === 'SWEEP').length,
    orderBlockCount: annotations.filter((item) => item.kind === 'ORDER_BLOCK').length,
  };

  return { plotBox: geo.detectedPlotBox, annotations, ...counts };
}

export function renderChartAnnotations(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  result: ChartAnnotationResult,
  visibleLayers: Set<ChartAnnotationLayer>
): void {
  const naturalWidth = image.naturalWidth || image.width;
  const naturalHeight = image.naturalHeight || image.height;
  const scale = Math.min(1.5, 2600 / Math.max(naturalWidth, naturalHeight));
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  const sx = (value: number) => (value / 1000) * width;
  const sy = (value: number) => (value / 1000) * height;
  const unit = Math.max(0.8, Math.min(width, height) / 900);

  const labelBounds: Array<{ left: number; top: number; right: number; bottom: number }> = [];
  const priority = (kind: ChartAnnotation['kind']) =>
    kind === 'FVG' || kind === 'ORDER_BLOCK' ? 0 :
    kind === 'BOS' || kind === 'CHoCH' ? 1 :
    kind === 'EQH' || kind === 'EQL' || kind === 'SWEEP' ? 2 : 3;
  const orderedAnnotations = [...result.annotations].sort(
    (a, b) => priority(a.kind) - priority(b.kind)
  );

  for (const item of orderedAnnotations) {
    const layer: ChartAnnotationLayer =
      item.kind === 'FVG' ? 'fvg' :
      item.kind === 'ORDER_BLOCK' ? 'order-blocks' :
      item.kind === 'EQH' || item.kind === 'EQL' || item.kind === 'SWEEP' ? 'liquidity' : 'structure';
    if (!visibleLayers.has(layer)) continue;

    const bullish = item.tone === 'bullish';
    const color = item.kind === 'FVG' || item.kind === 'ORDER_BLOCK'
      ? bullish ? '#34D399' : '#FB7185'
      : item.kind === 'SWING'
      ? item.tone === 'bearish' ? '#FDA4AF' : '#6EE7B7'
      : item.kind === 'EQH' || item.kind === 'EQL' || item.kind === 'SWEEP'
      ? '#FBBF24'
      : bullish ? '#34D399' : '#FB7185';
    const x1 = sx(item.x1);
    const y1 = sy(item.y1);
    const x2 = sx(item.x2);
    const y2 = sy(item.y2);

    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.6 * unit;
    ctx.setLineDash(item.confidence === 'candidate' ? [5 * unit, 4 * unit] : []);
    if (item.kind === 'FVG' || item.kind === 'ORDER_BLOCK') {
      const left = Math.min(x1, x2);
      const top = Math.min(y1, y2);
      const rectWidth = Math.max(3 * unit, Math.abs(x2 - x1));
      const rectHeight = Math.max(3 * unit, Math.abs(y2 - y1));
      ctx.globalAlpha = item.mitigated ? 0.13 : item.kind === 'FVG' ? 0.16 : 0.12;
      ctx.fillRect(left, top, rectWidth, rectHeight);
      ctx.globalAlpha = 0.92;
      ctx.strokeRect(left, top, rectWidth, rectHeight);
    } else if (item.kind === 'SWING' || item.kind === 'SWEEP') {
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x1, y1, 3.4 * unit, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 + 13 * unit, y1 - 13 * unit);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    ctx.setLineDash([]);
    const fontSize = Math.max(9, 10.5 * unit);
    ctx.font = '700 ' + fontSize + 'px ui-monospace, SFMono-Regular, monospace';
    const textWidth = ctx.measureText(item.label).width;
    const boxWidth = textWidth + 8 * unit;
    const boxHeight = fontSize + 7 * unit;
    const anchorX = item.kind === 'BOS' || item.kind === 'CHoCH' || item.kind === 'EQH' || item.kind === 'EQL'
      ? (x1 + x2) / 2
      : item.kind === 'FVG' || item.kind === 'ORDER_BLOCK'
      ? Math.min(x1, x2)
      : x1;
    const anchorY = item.kind === 'FVG' || item.kind === 'ORDER_BLOCK'
      ? Math.min(y1, y2)
      : y1;
    const gap = 4 * unit;
    const candidates = [
      [anchorX + 4 * unit, anchorY - gap - boxHeight],
      [anchorX + 4 * unit, anchorY + gap],
      [anchorX - boxWidth / 2, anchorY - gap - boxHeight],
      [anchorX - boxWidth / 2, anchorY + gap],
      [anchorX - boxWidth - gap, anchorY - gap - boxHeight],
      [anchorX - boxWidth - gap, anchorY + gap],
      [anchorX + 12 * unit, anchorY - boxHeight / 2],
      [anchorX - boxWidth - 12 * unit, anchorY - boxHeight / 2],
      [anchorX + 4 * unit, anchorY - 2 * (boxHeight + gap)],
      [anchorX + 4 * unit, anchorY + 2 * (boxHeight + gap)],
    ];
    let placed: { left: number; top: number; right: number; bottom: number } | null = null;
    for (const [candidateX, candidateY] of candidates) {
      const left = Math.max(2, Math.min(width - boxWidth - 2, candidateX));
      const top = Math.max(2, Math.min(height - boxHeight - 2, candidateY));
      const rect = { left, top, right: left + boxWidth, bottom: top + boxHeight };
      const collides = labelBounds.some((other) =>
        rect.left < other.right + 3 * unit &&
        rect.right + 3 * unit > other.left &&
        rect.top < other.bottom + 2 * unit &&
        rect.bottom + 2 * unit > other.top
      );
      if (!collides) {
        placed = rect;
        break;
      }
    }
    // Keep the chart readable: omit a lower-priority label rather than stacking it
    // over an existing label. Its actual line, zone or point remains visible.
    if (placed) {
      labelBounds.push(placed);
      ctx.globalAlpha = 0.94;
      ctx.fillStyle = 'rgba(2, 6, 23, 0.9)';
      ctx.fillRect(placed.left, placed.top, boxWidth, boxHeight);
      ctx.fillStyle = color;
      ctx.fillText(item.label, placed.left + 4 * unit, placed.top + fontSize + 2 * unit);
    }
    ctx.restore();
  }
}


/**
 * Experimental third-party engine adapter.
 * The library requires OHLCV; screenshot candles are therefore converted to
 * normalized relative OHLC values from the optical scanner. These are NOT
 * recovered market prices and the output is explicitly an approximate visual test.
 */
export function buildLibraryChartAnnotations(geo: ChartOpticalGeometry): ChartAnnotationResult {
  const candles = geo.candles;
  const annotations: ChartAnnotation[] = [];
  const plot = geo.detectedPlotBox;
  const xAt = (index: number) => candles[index]?.x ?? 0;
  const yAt = (price: number) => 1000 - price;
  const ohlc = candles.map((candle, index) => {
    const high = 1000 - candle.highY;
    const low = 1000 - candle.lowY;
    let open: number;
    let close: number;
    if (candle.polarity === 'bullish') {
      open = 1000 - candle.bodyBottomY;
      close = 1000 - candle.bodyTopY;
    } else if (candle.polarity === 'bearish') {
      open = 1000 - candle.bodyTopY;
      close = 1000 - candle.bodyBottomY;
    } else {
      open = close = 1000 - (candle.bodyTopY + candle.bodyBottomY) / 2;
    }
    return { time: (index + 1) * 3600, open, high, low, close, volume: 1 };
  });

  const smc = new SmartMoneyConcepts({
    swingsLengthInput: Math.max(3, Math.min(12, Math.round(candles.length / 14))),
    equalHighsLowsLengthInput: 3,
    equalHighsLowsThresholdInput: 0.08,
    swingOrderBlocksSizeInput: 4,
    internalOrderBlocksSizeInput: 4,
    onlyTradeFreshOBs: true,
    maxOBMitigations: 1,
    fairValueGapsThresholdInput: true,
  });
  const alerts = smc.updateBulk(ohlc);
  alerts.forEach((alert, index) => {
    const candle = candles[index];
    if (!candle) return;
    const add = (id: string, kind: ChartAnnotation['kind'], label: string, tone: ChartAnnotation['tone'], y: number) => {
      annotations.push({ id: 'smc-' + id + '-' + index, kind, label, tone, x1: candle.x, y1: y, x2: candle.x, y2: y, confidence: 'candidate' });
    };
    if (alert.swingBullishBOS || alert.internalBullishBOS) add('bull-bos', 'BOS', 'BOS ↑', 'bullish', candle.highY);
    if (alert.swingBearishBOS || alert.internalBearishBOS) add('bear-bos', 'BOS', 'BOS ↓', 'bearish', candle.lowY);
    if (alert.swingBullishCHoCH || alert.internalBullishCHoCH) add('bull-choch', 'CHoCH', 'CHoCH ↑', 'bullish', candle.highY);
    if (alert.swingBearishCHoCH || alert.internalBearishCHoCH) add('bear-choch', 'CHoCH', 'CHoCH ↓', 'bearish', candle.lowY);
    if (alert.equalHighs) add('eqh', 'EQH', 'EQH · BSL', 'neutral', candle.highY);
    if (alert.equalLows) add('eql', 'EQL', 'EQL · SSL', 'neutral', candle.lowY);
    if (alert.liquidityGrab) add('grab', 'SWEEP', 'Liquidity grab', 'neutral', candle.polarity === 'bullish' ? candle.lowY : candle.highY);
    if (alert.bullishFairValueGap && index >= 2) {
      const top = candles[index].lowY;
      const bottom = candles[index - 2].highY;
      if (bottom > top) annotations.push({ id: 'smc-fvg-bull-' + index, kind: 'FVG', label: 'Bullish FVG', tone: 'bullish', x1: xAt(index - 1), y1: top, x2: plot.rightX, y2: bottom, confidence: 'candidate' });
    }
    if (alert.bearishFairValueGap && index >= 2) {
      const top = candles[index - 2].lowY;
      const bottom = candles[index].highY;
      if (bottom > top) annotations.push({ id: 'smc-fvg-bear-' + index, kind: 'FVG', label: 'Bearish FVG', tone: 'bearish', x1: xAt(index - 1), y1: top, x2: plot.rightX, y2: bottom, confidence: 'candidate' });
    }
  });

  const orderBlocks = smc.getOrderBlocks();
  for (const [group, blocks] of [['swing', orderBlocks.swing], ['internal', orderBlocks.internal]] as const) {
    for (const block of blocks) {
      const index = Math.round(block.barTime / 3600) - 1;
      if (index < 0 || index >= candles.length) continue;
      const origin = candles[index];
      annotations.push({
        id: 'smc-ob-' + group + '-' + index,
        kind: 'ORDER_BLOCK',
        label: (block.bias === 1 ? 'Bullish' : 'Bearish') + ' OB · ' + group,
        tone: block.bias === 1 ? 'bullish' : 'bearish',
        x1: origin.x - origin.width / 2,
        y1: origin.highY,
        x2: plot.rightX,
        y2: origin.lowY,
        confidence: 'candidate',
        mitigated: block.mitigated,
      });
    }
  }

  const liquidityGrabs = smc.getLiquidityGrabs(20);
  for (const grab of liquidityGrabs) {
    const index = grab.barIndex;
    const candle = candles[index];
    if (!candle) continue;
    annotations.push({
      id: 'smc-grab-detail-' + index,
      kind: 'SWEEP',
      label: grab.type === 'HighsGrab' ? 'BSL grab' : 'SSL grab',
      tone: 'neutral',
      x1: candle.x, y1: grab.type === 'HighsGrab' ? candle.highY : candle.lowY,
      x2: candle.x, y2: grab.type === 'HighsGrab' ? candle.highY : candle.lowY,
      confidence: 'candidate',
    });
  }

  return {
    plotBox: plot,
    annotations,
    candleCount: candles.length,
    pivotCount: 0,
    fvgCount: annotations.filter((item) => item.kind === 'FVG').length,
    structureCount: annotations.filter((item) => item.kind === 'BOS' || item.kind === 'CHoCH').length,
    liquidityCount: annotations.filter((item) => item.kind === 'EQH' || item.kind === 'EQL' || item.kind === 'SWEEP').length,
    orderBlockCount: annotations.filter((item) => item.kind === 'ORDER_BLOCK').length,
  };
}

export function scanChartAnnotations(image: HTMLImageElement, engine: 'optical' | 'library' = 'optical'): ChartAnnotationResult | null {
  const geometry = scanChartOpticalGeometry(image);
  return geometry ? (engine === 'library' ? buildLibraryChartAnnotations(geometry) : buildChartAnnotations(geometry)) : null;
}

export async function scanChartAnnotationsPython(image: HTMLImageElement): Promise<ChartAnnotationResult | null> {
  const geo = scanChartOpticalGeometry(image);
  if (!geo) return null;
  const candles = geo.candles.map((candle) => {
    const high = 1000 - candle.highY;
    const low = 1000 - candle.lowY;
    let open = 1000 - (candle.bodyTopY + candle.bodyBottomY) / 2;
    let close = open;
    if (candle.polarity === 'bullish') {
      open = 1000 - candle.bodyBottomY;
      close = 1000 - candle.bodyTopY;
    } else if (candle.polarity === 'bearish') {
      open = 1000 - candle.bodyTopY;
      close = 1000 - candle.bodyBottomY;
    }
    return { open, high, low, close, volume: 1 };
  });
  const response = await fetch('/api/chart-annotation/smc-python', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ candles, swing_length: Math.max(3, Math.min(12, Math.round(candles.length / 18))), liquidity_range_percent: 0.008 }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || data.detail || 'Python SMC request failed');
  const annotations: ChartAnnotation[] = [];
  const xAt = (index: number) => geo.candles[Math.max(0, Math.min(geo.candles.length - 1, index))]?.x ?? 0;
  const yAt = (price: number) => 1000 - price;
  const add = (item: ChartAnnotation) => annotations.push(item);
  data.swings?.forEach((row: any, index: number) => {
    if (row.HighLow == null || row.Level == null) return;
    const kind = row.HighLow === 1 ? 'high' : 'low';
    add({ id: 'py-swing-' + index, kind: 'SWING', label: kind === 'high' ? 'SH' : 'SL', tone: kind === 'high' ? 'bearish' : 'bullish', x1: xAt(index), y1: yAt(row.Level), x2: xAt(index), y2: yAt(row.Level), confidence: 'candidate' });
  });
  data.structure?.forEach((row: any, index: number) => {
    if (row.BrokenIndex == null || row.Level == null) return;
    const direction = (row.BOS ?? row.CHOCH) === 1 ? 'bullish' : 'bearish';
    const kind = row.CHOCH != null ? 'CHoCH' : 'BOS';
    const broken = Number(row.BrokenIndex);
    add({ id: 'py-' + kind + '-' + index, kind, label: kind + (direction === 'bullish' ? ' ↑' : ' ↓'), tone: direction, x1: xAt(index), y1: yAt(row.Level), x2: xAt(broken), y2: yAt(row.Level), confidence: 'candidate' });
  });
  data.fvgs?.forEach((row: any, index: number) => {
    if (row.FVG == null || row.Top == null || row.Bottom == null) return;
    const end = row.MitigatedIndex == null || row.MitigatedIndex === 0 ? geo.candles.length - 1 : row.MitigatedIndex;
    add({ id: 'py-fvg-' + index, kind: 'FVG', label: (row.FVG === 1 ? 'Bullish' : 'Bearish') + ' FVG' + (row.MitigatedIndex ? ' · mitigated' : ''), tone: row.FVG === 1 ? 'bullish' : 'bearish', x1: xAt(index), y1: yAt(row.Top), x2: xAt(end), y2: yAt(row.Bottom), confidence: 'candidate', mitigated: Boolean(row.MitigatedIndex) });
  });
  data.orderBlocks?.forEach((row: any, index: number) => {
    if (row.OB == null || row.Top == null || row.Bottom == null) return;
    add({ id: 'py-ob-' + index, kind: 'ORDER_BLOCK', label: (row.OB === 1 ? 'Bullish' : 'Bearish') + ' OB · Python SMC', tone: row.OB === 1 ? 'bullish' : 'bearish', x1: xAt(index), y1: yAt(row.Top), x2: geo.detectedPlotBox.rightX, y2: yAt(row.Bottom), confidence: 'candidate' });
  });
  data.liquidity?.forEach((row: any, index: number) => {
    if (row.Liquidity == null || row.Level == null) return;
    const isHigh = row.Liquidity === 1;
    const end = row.End == null ? index : row.End;
    add({ id: 'py-liq-' + index, kind: isHigh ? 'EQH' : 'EQL', label: (isHigh ? 'EQH · BSL' : 'EQL · SSL'), tone: 'neutral', x1: xAt(index), y1: yAt(row.Level), x2: xAt(end), y2: yAt(row.Level), confidence: 'candidate' });
    if (row.Swept != null && row.Swept > 0) {
      add({ id: 'py-sweep-' + index, kind: 'SWEEP', label: isHigh ? 'BSL sweep' : 'SSL sweep', tone: 'neutral', x1: xAt(row.Swept), y1: yAt(row.Level), x2: xAt(row.Swept), y2: yAt(row.Level), confidence: 'candidate' });
    }
  });
  return {
    plotBox: geo.detectedPlotBox,
    annotations,
    candleCount: candles.length,
    pivotCount: annotations.filter((item) => item.kind === 'SWING').length,
    fvgCount: annotations.filter((item) => item.kind === 'FVG').length,
    structureCount: annotations.filter((item) => item.kind === 'BOS' || item.kind === 'CHoCH').length,
    liquidityCount: annotations.filter((item) => item.kind === 'EQH' || item.kind === 'EQL' || item.kind === 'SWEEP').length,
    orderBlockCount: annotations.filter((item) => item.kind === 'ORDER_BLOCK').length,
  };
}
