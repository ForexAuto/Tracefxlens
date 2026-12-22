'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ScanLine, X, Eye, EyeOff, Loader2, Download } from 'lucide-react';
import {
  type ChartAnnotationLayer,
  type ChartAnnotationResult,
  renderChartAnnotations,
  scanChartAnnotations,
  scanChartAnnotationsPython,
} from '@/lib/chart-annotation-engine';

interface ChartAnnotationInspectorProps {
  imageDataUrl?: string | null;
  disabled?: boolean;
}

const LAYERS: Array<{ id: ChartAnnotationLayer; label: string }> = [
  { id: 'fvg', label: 'FVGs' },
  { id: 'structure', label: 'Structure' },
  { id: 'liquidity', label: 'Liquidity' },
  { id: 'order-blocks', label: 'OB candidates' },
];

export function ChartAnnotationInspector({
  imageDataUrl,
  disabled = false,
}: ChartAnnotationInspectorProps) {
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [engineMode, setEngineMode] = useState<'optical' | 'library' | 'python'>('optical');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ChartAnnotationResult | null>(null);
  const [visibleLayers, setVisibleLayers] = useState<Set<ChartAnnotationLayer>>(
    () => new Set(['fvg', 'structure', 'liquidity', 'order-blocks'])
  );
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    if (!open || !imageDataUrl) return;
    let cancelled = false;
    setScanning(true);
    setError(null);
    setResult(null);
    const image = new window.Image();
    image.onload = async () => {
      if (cancelled) return;
      imageRef.current = image;
      try {
        const scanned = engineMode === 'python' ? await scanChartAnnotationsPython(image) : scanChartAnnotations(image, engineMode === 'library' ? 'library' : 'optical');
        if (!scanned) {
          setError('The chart geometry could not be measured reliably. Try a clearer screenshot with visible candles.');
          setScanning(false);
          return;
        }
        setResult(scanned);
        setScanning(false);
      } catch {
        setError('The chart scan could not be completed. Please try again.');
        setScanning(false);
      }
    };
    image.onerror = () => {
      if (!cancelled) {
        setError('The uploaded chart image could not be opened.');
        setScanning(false);
      }
    };
    image.src = imageDataUrl;
    return () => {
      cancelled = true;
    };
  }, [open, imageDataUrl, engineMode]);

  useEffect(() => {
    if (!open || !result || !imageRef.current || !canvasRef.current) return;
    renderChartAnnotations(canvasRef.current, imageRef.current, result, visibleLayers);
  }, [open, result, visibleLayers]);

  if (!imageDataUrl || disabled) return null;

  const toggleLayer = (layer: ChartAnnotationLayer) => {
    setVisibleLayers((current) => {
      const next = new Set(current);
      if (next.has(layer)) next.delete(layer);
      else next.add(layer);
      return next;
    });
  };

  const downloadMarkedChart = () => {
    const canvas = canvasRef.current;
    if (!canvas || !result) return;

    canvas.toBlob((blob) => {
      if (!blob) {
        setError('The marked chart could not be exported. Please try again.');
        return;
      }

      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'tracefx-marked-chart-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    }, 'image/png');
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700/70 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-300 transition-all hover:border-sky-500/50 hover:text-white"
      >
        <ScanLine className="h-3.5 w-3.5 text-sky-400" />
        <span>Inspect Structure</span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/90 p-2 backdrop-blur-sm sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-label="Chart structure inspector"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div className="flex max-h-[94dvh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-[#0D1320] shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800/80 px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <ScanLine className="h-4 w-4 shrink-0 text-sky-400" />
                  <h2 className="text-sm font-semibold text-slate-100 sm:text-base">Chart Structure Inspector</h2>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">{engineMode === 'python' ? 'Python Smart Money Concepts · Render API · screenshot-derived approximate OHLC' : engineMode === 'library' ? 'Third-party TypeScript SMC engine · screenshot-derived approximate OHLC' : 'Optical candle detection · deterministic coordinate rendering · no AI-generated pixel positions'}</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close inspector" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-b border-slate-800/70 px-4 py-3 sm:px-5">
              {LAYERS.map((layer) => {
                const active = visibleLayers.has(layer.id);
                return (
                  <button key={layer.id} type="button" onClick={() => toggleLayer(layer.id)} className={'inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ' + (active ? 'border-sky-500/35 bg-sky-500/10 text-sky-200' : 'border-slate-800 bg-transparent text-slate-500')}>
                    {active ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                    {layer.label}
                  </button>
                );
              })}
              <div className="flex items-center gap-1 rounded-lg border border-slate-800 p-1">
                <button type="button" onClick={() => setEngineMode('optical')} className={'rounded-md px-2 py-1 text-[10px] ' + (engineMode === 'optical' ? 'bg-sky-500/15 text-sky-200' : 'text-slate-500')}>Optical</button>
                <button type="button" onClick={() => setEngineMode('library')} className={'rounded-md px-2 py-1 text-[10px] ' + (engineMode === 'library' ? 'bg-emerald-500/15 text-emerald-200' : 'text-slate-500')}>TS SMC</button>
                <button type="button" onClick={() => setEngineMode('python')} className={'rounded-md px-2 py-1 text-[10px] ' + (engineMode === 'python' ? 'bg-violet-500/15 text-violet-200' : 'text-slate-500')}>Python SMC</button>
              </div>
              <span className="ml-auto text-[10px] text-slate-500">Dashed markings = candidates</span>
              <button
                type="button"
                onClick={downloadMarkedChart}
                disabled={!result || scanning}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 px-3 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/15 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" />
                Download chart
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-5">
              {scanning && (
                <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  Measuring candle geometry and structure…
                </div>
              )}
              {error && <div className="rounded-xl border border-amber-500/20 bg-amber-500/[0.06] p-4 text-sm text-amber-200">{error}</div>}
              {result && (
                <>
                  <div className="mx-auto flex w-full justify-center">
                    <canvas ref={canvasRef} className="block h-auto max-h-[66dvh] max-w-full rounded-lg border border-slate-800/80 object-contain" />
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {[
                      ['Candles', result.candleCount],
                      ['Swing points', result.pivotCount],
                      ['FVGs', result.fvgCount],
                      ['Structure breaks', result.structureCount],
                      ['Liquidity / OB', result.liquidityCount + result.orderBlockCount],
                    ].map(([label, value]) => (
                      <div key={label} className="rounded-lg bg-slate-900/70 px-3 py-2">
                        <div className="text-[10px] text-slate-500">{label}</div>
                        <div className="mt-0.5 font-[family-name:var(--font-mono)] text-lg font-semibold tabular-nums text-slate-100">{value}</div>
                      </div>
                    ))}
                  </div>
                  <p className="mt-3 text-[10px] leading-relaxed text-slate-500">
                    {engineMode !== 'optical' ? 'This engine is running on normalized OHLC approximated from detected screenshot candles, not verified market prices or broker OHLC. Volume and timestamps are synthetic. Swing points require future candles for confirmation, so the latest swings can repaint.' : 'Optical FVGs and swing anchors are measured from visible candle pixels. BOS, CHoCH, liquidity and Order Block markings are heuristic candidates and should be visually checked before use. A screenshot alone cannot establish every ICT rule or confirm an actionable setup.'}
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
