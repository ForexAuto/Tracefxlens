import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ITimeScaleApi,
  Logical,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';

export interface StructureTagItem {
  id: string;
  time: UTCTimestamp;
  price: number;
  label: string;
  color: string;
}

export interface StructureLineItem {
  id: string;
  startTime: UTCTimestamp;
  endTime: UTCTimestamp;
  startPrice: number;
  endPrice: number;
  color: string;
  label?: string;
}

export interface StructureZoneItem {
  id: string;
  startTime: UTCTimestamp;
  endTime: UTCTimestamp;
  high: number;
  low: number;
  color: string;
  fill: string;
  extendToRightEdge?: boolean;
  label?: string;
  compactLabel?: string;
  labelColor?: string;
  side?: 'demand' | 'supply';
  priority?: number;
}

export interface StructureOverlayScene {
  zones: StructureZoneItem[];
  lines: StructureLineItem[];
  tags: StructureTagItem[];
}

const EMPTY_SCENE: StructureOverlayScene = {
  zones: [],
  lines: [],
  tags: [],
};

const LABEL_FONT = '600 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

interface LabelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function rectsOverlap(a: LabelRect, b: LabelRect, pad = 2): boolean {
  return !(
    a.right + pad <= b.left ||
    a.left >= b.right + pad ||
    a.bottom + pad <= b.top ||
    a.top >= b.bottom + pad
  );
}

interface ResolvedZoneRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function resolveZoneRect(
  zone: StructureZoneItem,
  timeScale: ITimeScaleApi<Time>,
  series: ISeriesApi<SeriesType, Time>,
  barTimes: number[],
  viewW: number,
  viewH: number,
): ResolvedZoneRect | null {
  const x1 = resolveTimeX(zone.startTime, timeScale, barTimes);
  const y1 = series.priceToCoordinate(zone.high);
  const y2 = series.priceToCoordinate(zone.low);
  if (x1 === null || y1 === null || y2 === null) return null;

  let left: number;
  let right: number;
  if (zone.extendToRightEdge) {
    left = x1;
    right = viewW + 2;
  } else {
    const x2 = resolveTimeX(zone.endTime, timeScale, barTimes);
    if (x2 === null) return null;
    left = Math.min(x1, x2);
    right = Math.max(x1, x2);
  }

  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  if (right < -20 || left > viewW + 20 || bottom < -20 || top > viewH + 20) return null;
  return { left, right, top, bottom };
}

function findBarLogical(timeSec: number, barTimes: number[]): number | null {
  const len = barTimes.length;
  if (len === 0) return null;
  if (len === 1) return timeSec === barTimes[0] ? 0 : null;

  const first = barTimes[0];
  const last = barTimes[len - 1];

  if (timeSec <= first) {
    const step = Math.max(1, barTimes[1] - first);
    const offset = Math.max(-2000, (timeSec - first) / step);
    return offset;
  }

  if (timeSec >= last) {
    const step = Math.max(1, last - barTimes[len - 2]);
    const offset = Math.min(2000, (timeSec - last) / step);
    return len - 1 + offset;
  }

  let lo = 0;
  let hi = len - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const val = barTimes[mid];
    if (val === timeSec) return mid;
    if (val < timeSec) lo = mid + 1;
    else hi = mid - 1;
  }

  const leftIdx = Math.max(0, hi);
  const rightIdx = Math.min(len - 1, lo);
  if (leftIdx === rightIdx) return leftIdx;
  const span = barTimes[rightIdx] - barTimes[leftIdx];
  if (span <= 0) return leftIdx;
  return leftIdx + (timeSec - barTimes[leftIdx]) / span;
}

function resolveTimeX(
  timeSec: number,
  timeScale: ITimeScaleApi<Time>,
  barTimes: number[],
): number | null {
  const direct = timeScale.timeToCoordinate(timeSec as UTCTimestamp);
  if (direct !== null && Number.isFinite(direct)) return direct;

  const logical = findBarLogical(timeSec, barTimes);
  if (logical === null) return null;
  const coord = timeScale.logicalToCoordinate(logical as Logical);
  return coord !== null && Number.isFinite(coord) ? coord : null;
}

class ZonesPaneRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly getSource: () => MarketStructurePrimitive) {}

  draw(target: CanvasRenderingTarget2D): void {
    const source = this.getSource();
    const chart = source.chart;
    const series = source.series;
    const zones = source.scene.zones;
    if (!chart || !series || zones.length === 0) return;

    const timeScale = chart.timeScale();
    const barTimes = source.barTimes;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const viewW = mediaSize.width;
      const viewH = mediaSize.height;
      ctx.save();
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);

      for (const zone of zones) {
        const rect = resolveZoneRect(zone, timeScale, series, barTimes, viewW, viewH);
        if (!rect) continue;

        const clampedLeft = Math.max(-2, rect.left);
        const clampedRight = Math.min(viewW + 2, rect.right);
        const width = Math.max(1, clampedRight - clampedLeft);
        const height = Math.max(1, rect.bottom - rect.top);

        ctx.fillStyle = zone.fill;
        ctx.fillRect(clampedLeft, rect.top, width, height);

        ctx.strokeStyle = zone.color;
        if (zone.extendToRightEdge) {
          const strokeTop = Math.round(rect.top) + 0.5;
          const strokeBottom = Math.round(rect.top + height) + 0.5;
          const strokeLeft = Math.round(clampedLeft) + 0.5;
          ctx.beginPath();
          ctx.moveTo(strokeLeft, strokeTop);
          ctx.lineTo(clampedRight, strokeTop);
          ctx.moveTo(strokeLeft, strokeBottom);
          ctx.lineTo(clampedRight, strokeBottom);
          if (rect.left >= -1) {
            ctx.moveTo(strokeLeft, strokeTop);
            ctx.lineTo(strokeLeft, strokeBottom);
          }
          ctx.stroke();
        } else {
          ctx.strokeRect(
            Math.round(clampedLeft) + 0.5,
            Math.round(rect.top) + 0.5,
            Math.max(1, Math.round(width)),
            Math.max(1, Math.round(height)),
          );
        }
      }

      ctx.restore();
    });
  }
}

class AnnotationsPaneRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly getSource: () => MarketStructurePrimitive) {}

  draw(target: CanvasRenderingTarget2D): void {
    const source = this.getSource();
    const chart = source.chart;
    const series = source.series;
    const { lines, tags, zones } = source.scene;
    const labeledZones = zones.filter((z) => Boolean(z.label || z.compactLabel));
    if (!chart || !series || (lines.length === 0 && tags.length === 0 && labeledZones.length === 0)) {
      return;
    }

    const timeScale = chart.timeScale();
    const barTimes = source.barTimes;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const viewW = mediaSize.width;
      const viewH = mediaSize.height;
      ctx.save();
      ctx.font = LABEL_FONT;

      for (const line of lines) {
        const x1 = resolveTimeX(line.startTime, timeScale, barTimes);
        const x2 = resolveTimeX(line.endTime, timeScale, barTimes);
        const y1 = series.priceToCoordinate(line.startPrice);
        const y2 = series.priceToCoordinate(line.endPrice);
        if (x1 === null || x2 === null || y1 === null || y2 === null) continue;

        const left = Math.min(x1, x2);
        const right = Math.max(x1, x2);
        const top = Math.min(y1, y2);
        const bottom = Math.max(y1, y2);
        if (right < -40 || left > viewW + 40 || bottom < -40 || top > viewH + 40) continue;

        const clampedX1 = Math.max(-20, Math.min(viewW + 20, x1));
        const clampedX2 = Math.max(-20, Math.min(viewW + 20, x2));
        const horizontal = Math.abs(y2 - y1) < 0.75;
        const centerX = (x1 + x2) / 2;
        const centerY = (y1 + y2) / 2;
        const label = line.label || '';
        const labelWidth = label ? Math.max(18, ctx.measureText(label).width + 10) : 0;
        const halfGap = labelWidth / 2;

        ctx.strokeStyle = line.color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);

        if (label && horizontal && right - left > labelWidth + 12) {
          const leftEnd = Math.min(centerX - halfGap, right);
          const rightStart = Math.max(centerX + halfGap, left);

          if (leftEnd > clampedX1) {
            ctx.beginPath();
            ctx.moveTo(clampedX1, centerY);
            ctx.lineTo(Math.max(clampedX1, leftEnd), centerY);
            ctx.stroke();
          }
          if (clampedX2 > rightStart) {
            ctx.beginPath();
            ctx.moveTo(Math.min(clampedX2, rightStart), centerY);
            ctx.lineTo(clampedX2, centerY);
            ctx.stroke();
          }
        } else {
          ctx.beginPath();
          ctx.moveTo(clampedX1, y1);
          ctx.lineTo(clampedX2, y2);
          ctx.stroke();
        }

        if (label && centerX >= -20 && centerX <= viewW + 20 && centerY >= -20 && centerY <= viewH + 20) {
          ctx.fillStyle = line.color;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, centerX, centerY);
        }
      }

      ctx.setLineDash([]);
      for (const tag of tags) {
        const x = resolveTimeX(tag.time, timeScale, barTimes);
        const y = series.priceToCoordinate(tag.price);
        if (x === null || y === null) continue;
        if (x < -40 || x > viewW + 40 || y < -30 || y > viewH + 30) continue;

        ctx.fillStyle = tag.color;
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();

        const isSwingHigh = tag.label === 'SH';
        const isSwingLow = tag.label === 'SL';
        const labelX = isSwingHigh || isSwingLow ? x : x + 9;
        const labelY = isSwingHigh ? y - 9 : isSwingLow ? y + 9 : y;
        ctx.textAlign = isSwingHigh || isSwingLow ? 'center' : 'left';
        ctx.textBaseline = isSwingHigh ? 'bottom' : isSwingLow ? 'top' : 'middle';
        ctx.fillText(tag.label, labelX, labelY);
      }

      if (labeledZones.length > 0) {
        const sortedZones = [...labeledZones].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
        const placedRects: LabelRect[] = [];
        const labelH = 12;
        const halfH = labelH / 2;
        const step = labelH + 3;
        const marginX = 6;
        const marginY = 4;
        const insetRight = 8;

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(9, 13, 22, 0.88)';

        for (const zone of sortedZones) {
          const rect = resolveZoneRect(zone, timeScale, series, barTimes, viewW, viewH);
          if (!rect) continue;
          if (zone.extendToRightEdge && rect.left > viewW - 12) continue;

          const visibleLeft = Math.max(0, rect.left);
          const visibleRight = Math.min(viewW, rect.right);
          const visibleW = visibleRight - visibleLeft;
          const height = rect.bottom - rect.top;
          if (visibleW < 24) continue;

          const useCompact = viewW < 560 && Boolean(zone.compactLabel);
          let text = useCompact
            ? (zone.compactLabel as string)
            : zone.label || zone.compactLabel || '';
          let textW = ctx.measureText(text).width;

          if (!useCompact && zone.compactLabel && textW + 14 > visibleW) {
            text = zone.compactLabel;
            textW = ctx.measureText(text).width;
          }
          if (!text || textW + marginX * 2 > viewW) continue;

          const fitsInside = textW + 14 <= visibleW && height >= 18;
          const rightAnchor = Math.min(viewW - marginX, visibleRight - insetRight);
          const maxLeft = Math.max(marginX, viewW - marginX - textW);
          const preferredX = fitsInside
            ? Math.max(visibleLeft + marginX, rightAnchor - textW)
            : rightAnchor - textW;
          const drawX = Math.max(marginX, Math.min(maxLeft, preferredX));

          const aboveY = rect.top - 5 - halfH;
          const belowY = rect.bottom + 5 + halfH;
          const midY = (rect.top + rect.bottom) / 2;
          const isDemand = zone.side === 'demand';

          const candidates = fitsInside
            ? [
                midY,
                isDemand ? belowY : aboveY,
                isDemand ? aboveY : belowY,
                isDemand ? belowY + step : aboveY - step,
                isDemand ? aboveY - step : belowY + step,
              ]
            : isDemand
              ? [belowY, aboveY, belowY + step, aboveY - step, belowY + step * 2, aboveY - step * 2]
              : [aboveY, belowY, aboveY - step, belowY + step, aboveY - step * 2, belowY + step * 2];

          let chosenCenterY: number | null = null;
          let chosenRect: LabelRect | null = null;
          for (const cy of candidates) {
            const top = cy - halfH;
            const bottom = cy + halfH;
            if (top < marginY || bottom > viewH - marginY) continue;
            const candidateRect: LabelRect = {
              left: drawX - 2,
              top,
              right: drawX + textW + 2,
              bottom,
            };
            if (!placedRects.some((existing) => rectsOverlap(existing, candidateRect))) {
              chosenCenterY = cy;
              chosenRect = candidateRect;
              break;
            }
          }

          if (chosenCenterY === null || !chosenRect) continue;
          placedRects.push(chosenRect);

          ctx.strokeText(text, drawX, chosenCenterY);
          ctx.fillStyle = zone.labelColor || zone.color;
          ctx.fillText(text, drawX, chosenCenterY);
        }
      }

      ctx.restore();
    });
  }
}

class StructurePaneView implements IPrimitivePaneView {
  constructor(
    private readonly _zOrder: PrimitivePaneViewZOrder,
    private readonly _renderer: IPrimitivePaneRenderer,
  ) {}

  zOrder(): PrimitivePaneViewZOrder {
    return this._zOrder;
  }

  renderer(): IPrimitivePaneRenderer {
    return this._renderer;
  }
}

export class MarketStructurePrimitive implements ISeriesPrimitive<Time> {
  chart: IChartApi | null = null;
  series: ISeriesApi<SeriesType, Time> | null = null;
  scene: StructureOverlayScene = EMPTY_SCENE;
  barTimes: number[] = [];

  private _requestUpdate: (() => void) | null = null;
  private readonly _zonesView: IPrimitivePaneView;
  private readonly _annotationsView: IPrimitivePaneView;

  constructor() {
    this._zonesView = new StructurePaneView('bottom', new ZonesPaneRenderer(() => this));
    this._annotationsView = new StructurePaneView('top', new AnnotationsPaneRenderer(() => this));
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart as IChartApi;
    this.series = param.series;
    this._requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this._requestUpdate = null;
  }

  setScene(scene: StructureOverlayScene): void {
    this.scene = scene;
    this._requestUpdate?.();
  }

  setBarTimes(barTimes: number[]): void {
    this.barTimes = barTimes;
    this._requestUpdate?.();
  }

  updateAllViews(): void {
    // Coordinates are projected live against the active scales during draw().
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this._zonesView, this._annotationsView];
  }
}
