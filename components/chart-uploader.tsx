'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Upload,
  Maximize2,
  Trash2,
  X,
  ImagePlus,
  Download,
  Eye,
  EyeOff,
  Sparkles,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { TradingSignalResponse } from '@/lib/trading-data';
import {
  exportMarkedChartPng,
} from '@/lib/chart-markup';
import { AnnotatedChartOverlay } from '@/components/annotated-chart-overlay';
import type { ManualAxisCalibration } from '@/lib/chart-markup';
import { buildVisionEnhancementPayload } from '@/lib/chart-vision-enhancer';

interface ChartUploaderProps {
  imageDataUrl: string | null;
  signal?: TradingSignalResponse | null;
  onImageChange: (dataUrl: string | null) => void;
  disabled?: boolean;
  isAnalyzing?: boolean;
  selectedPair: string;
  selectedTimeframe: string;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  customLabel?: string;
  customMarkedPrefix?: string;
  uploadTitle?: string;
  uploadDescription?: string;
  enableGlobalPaste?: boolean;
}

/**
 * Normalizes phone and desktop screenshots while preserving razor-sharp Y-axis digits
 * and 1px candle wicks on tall portrait TradingView / MT4 / MT5 mobile screenshots
 * (e.g. 1080x2400 stays >= 960px wide instead of blurring down to ~600px).
 */
function normalizeImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const resultStr = reader.result as string;
      const img = new window.Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        let { width, height } = img;
        const isPortrait = height > width * 1.15;
        // Portrait mobile charts have tall aspect ratios (~9:20): allow up to 2240px height
        // so horizontal width stays >= ~1000px and small right-axis numerals stay sharp.
        const maxLongEdge = isPortrait ? 2240 : 1920;
        const longEdge = Math.max(width, height);
        const needsResize = longEdge > maxLongEdge;
        const isHeavyPayload = resultStr.length > 750_000;

        if (!needsResize && !isHeavyPayload) {
          resolve(resultStr);
          return;
        }

        if (needsResize) {
          let scale = maxLongEdge / longEdge;
          // Ensure short edge stays at least 960px if original short edge was >= 960px (capped at 2560px long edge)
          const minShortTarget = Math.min(960, Math.min(width, height));
          if (Math.min(width, height) * scale < minShortTarget) {
            scale = Math.min(2560 / longEdge, minShortTarget / Math.min(width, height));
          }
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(resultStr);
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = '#0B101B';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.93));
      };
      img.src = resultStr;
    };
    reader.readAsDataURL(file);
  });
}

export function ChartUploader({
  imageDataUrl,
  signal = null,
  onImageChange,
  disabled,
  isAnalyzing = false,
  selectedPair,
  selectedTimeframe,
  fileInputRef,
  customLabel,
  customMarkedPrefix,
  uploadTitle,
  uploadDescription,
  enableGlobalPaste = true,
}: ChartUploaderProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [markupViewState, setMarkupViewState] = useState<{
    signalRef: TradingSignalResponse | null;
    showMarkup: boolean;
  }>({ signalRef: signal, showMarkup: true });
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [captureTarget, setCaptureTarget] = useState<'upper' | 'lower' | null>(null);
  const [upperPriceInput, setUpperPriceInput] = useState('');
  const [lowerPriceInput, setLowerPriceInput] = useState('');
  const [upperY, setUpperY] = useState<number | null>(null);
  const [lowerY, setLowerY] = useState<number | null>(null);
  const [manualAxisCalibration, setManualAxisCalibration] = useState<ManualAxisCalibration | null>(null);
  const [isAiCalibrating, setIsAiCalibrating] = useState(false);
  const [calibrationMessage, setCalibrationMessage] = useState<string | null>(null);

  const isSameSignal = markupViewState.signalRef === signal;
  const showMarkup = isSameSignal ? markupViewState.showMarkup : true;

  const setShowMarkup = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      setMarkupViewState((prev) => {
        const base = prev.signalRef === signal
          ? prev
          : { signalRef: signal, showMarkup: true };
        return {
          ...base,
          showMarkup: typeof updater === 'function'
            ? updater(base.showMarkup)
            : updater,
        };
      });
    },
    [signal]
  );

  const hasValidSignal = Boolean(signal && signal.isValidChart && !isAnalyzing);

  const processFile = useCallback(
    async (file: File) => {
      setFileError(null);
      if (!file.type.startsWith('image/')) {
        setFileError('Please select a PNG, JPEG, or WebP chart screenshot.');
        return;
      }
      try {
        const normalized = await normalizeImageFile(file);
        setMarkupViewState({ signalRef: null, showMarkup: true });
        onImageChange(normalized);
      } catch {
        setFileError('Could not process screenshot. Please try another image.');
      }
    },
    [onImageChange]
  );

  // Support global clipboard paste (Ctrl+V / Cmd+V) of chart screenshots
  useEffect(() => {
    if (!enableGlobalPaste) return;
    const handlePaste = (e: ClipboardEvent) => {
      if (disabled) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const file = items[i].getAsFile();
          if (file) {
            e.preventDefault();
            processFile(file);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [disabled, enableGlobalPaste, processFile]);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (disabled) return;
    const file = e.dataTransfer.files?.[0];
    if (file) processFile(file);
  };

  const handleAiAxisCalibration = async () => {
    if (!imageDataUrl || isAiCalibrating) return;
    setIsAiCalibrating(true);
    setCalibrationMessage(null);
    try {
      const vision = await buildVisionEnhancementPayload(imageDataUrl);
      if (!vision?.rulerGridDataUrl || !vision.rightEdgeZoomDataUrl || !vision.detectedAxisTicks?.length) {
        throw new Error('Could not locate enough readable price-axis tick positions. Try a clearer screenshot with the right price scale visible.');
      }
      const response = await fetch('/api/analyze/calibrate-axis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl,
          rulerGridDataUrl: vision.rulerGridDataUrl,
          rightEdgeZoomDataUrl: vision.rightEdgeZoomDataUrl,
          detectedAxisTicks: vision.detectedAxisTicks,
        }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.calibration) {
        throw new Error(payload.error || 'AI could not verify the price axis.');
      }
      setManualAxisCalibration(payload.calibration as ManualAxisCalibration);
      setCalibrationMessage(
        `AI matched ${payload.matchedTickCount} price labels. Check the overlay before exporting.`
      );
      setCalibrationOpen(false);
      setCaptureTarget(null);
    } catch (error) {
      setCalibrationMessage(error instanceof Error ? error.message : 'AI axis calibration failed.');
    } finally {
      setIsAiCalibrating(false);
    }
  };

  const handleDownloadMarked = async () => {
    if (!imageDataUrl || !signal || isExporting) return;
    setIsExporting(true);
    try {
      await exportMarkedChartPng(imageDataUrl, signal, 'setup', 'all', manualAxisCalibration);
    } finally {
      setIsExporting(false);
    }
  };

  const markedPrefix = customMarkedPrefix || 'AI Marked Chart';

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label className="text-xs font-medium text-slate-400">
          {hasValidSignal && showMarkup
            ? `${markedPrefix} · Entry, SL & TP`
            : customLabel || 'Chart Screenshot'}
        </label>
        {isAnalyzing ? (
          <span className="text-xs font-medium text-sky-400">
            Preparing trade-level markings...
          </span>
        ) : hasValidSignal ? (
          <span className="text-xs text-emerald-400">
            Trade levels mapped
          </span>
        ) : null}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/*"
        disabled={disabled}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) processFile(file);
          e.target.value = '';
        }}
        className="sr-only"
      />

      {!imageDataUrl ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!disabled) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => !disabled && fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`group flex min-h-[190px] sm:min-h-[240px] cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed px-5 py-6 text-center transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
            isDragging
              ? 'border-sky-400 bg-sky-500/10'
              : 'border-slate-700/90 bg-[#0D1320] hover:border-slate-600 hover:bg-[#0F1726]'
          }`}
        >
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-slate-800 bg-[#141C2E] text-sky-400 transition-transform duration-150 group-hover:scale-105">
            <Upload className="h-5 w-5" />
          </div>
          <p className="text-sm font-semibold text-slate-100">
            {uploadTitle || 'Tap to upload chart screenshot'}
          </p>
          <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-400">
            {uploadDescription ||
              'Supports TradingView, MT4/MT5, cTrader, or exchange screenshots. Keep the price scale visible for exact levels.'}
          </p>
          <p className="mt-2.5 text-[11px] text-slate-500">
            PNG · JPG · WebP · Paste from clipboard
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-[#0B101B]">
          {/* Exact-Fit Image + Vector Drawing Viewport (Zero Letterbox Drift) */}
          <div className="relative flex w-full items-center justify-center overflow-hidden bg-[#070A12]">
            <div className="relative mx-auto w-fit max-w-full">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={imageDataUrl}
                alt={`Uploaded ${selectedPair} ${selectedTimeframe} chart screenshot`}
                referrerPolicy="no-referrer"
                className={`block w-auto max-w-full object-contain transition-opacity duration-200 ${
                  hasValidSignal
                    ? 'max-h-[480px] sm:max-h-[560px]'
                    : 'max-h-[340px] sm:max-h-[400px]'
                } ${isAnalyzing ? 'opacity-80' : 'opacity-100'}`}
              />

              {/* Live Pixel-Calibrated AI Technical Analysis Canvas */}
              {hasValidSignal && signal && (
                <AnnotatedChartOverlay
                  imageDataUrl={imageDataUrl}
                  signal={signal}
                  layerFilter="setup"
                  subLayer="all"
                  visible={showMarkup}
                  manualAxisCalibration={manualAxisCalibration}
                />
              )}

              {/* Optical GPU Scan Beam Overlay During Active Analysis */}
              {isAnalyzing && (
                <div className="pointer-events-none absolute inset-0 overflow-hidden bg-sky-950/15">
                  <motion.div
                    initial={{ y: '-10%' }}
                    animate={{ y: '1050%' }}
                    transition={{
                      duration: 2.1,
                      repeat: Infinity,
                      repeatType: 'reverse',
                      ease: 'easeInOut',
                    }}
                    className="h-[10%] w-full bg-gradient-to-b from-transparent via-sky-400/25 to-transparent border-b border-sky-400/60"
                  />
                </div>
              )}
            </div>

            {/* Pre-Analysis Floating Actions (when no markup bar is shown below) */}
            {!isAnalyzing && !hasValidSignal && (
              <>
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/80 via-black/35 to-transparent" />

                <div className="absolute right-2.5 bottom-2.5 left-2.5 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => fileInputRef.current?.click()}
                    className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-slate-900/90 px-3.5 text-xs font-medium text-slate-100 backdrop-blur-md border border-slate-700/80 transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <ImagePlus className="h-3.5 w-3.5 text-sky-400" />
                    <span>Replace</span>
                  </button>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setLightboxOpen(true)}
                      aria-label="Inspect chart fullscreen"
                      className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-slate-900/90 text-slate-200 backdrop-blur-md border border-slate-700/80 transition-colors hover:bg-slate-800"
                    >
                      <Maximize2 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onImageChange(null)}
                      aria-label="Remove chart screenshot"
                      className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-slate-900/90 text-rose-400 backdrop-blur-md border border-slate-700/80 transition-colors hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          {hasValidSignal && calibrationMessage && (
            <p className="border-t border-slate-800 bg-[#0B1220] px-3 py-2 text-[11px] leading-relaxed text-slate-300">{calibrationMessage}</p>
          )}
          {hasValidSignal && signal && calibrationOpen && (
            <div className="border-t border-slate-800 bg-[#0B1220] p-3 space-y-3">
              <div>
                <p className="text-xs font-semibold text-slate-100">Calibrate the actual price axis</p>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400">Tap two printed price labels on the chart itself. Enter their exact prices; use an upper and a lower label. This overrides automatic axis guesses for this chart.</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1 text-[11px] text-slate-400">Upper price
                  <input inputMode="decimal" value={upperPriceInput} onChange={(e) => setUpperPriceInput(e.target.value)} placeholder="e.g. 3720.70" className="h-10 w-full rounded-lg border border-slate-700 bg-[#111827] px-2 text-sm text-white outline-none focus:border-sky-500" />
                  <button type="button" onClick={() => setCaptureTarget('upper')} className={`w-full rounded-lg border px-2 py-2 text-xs ${upperY !== null ? 'border-emerald-500/40 text-emerald-300' : 'border-slate-700 text-slate-300'}`}>{upperY !== null ? 'Upper point captured ✓' : 'Tap upper label on chart'}</button>
                </label>
                <label className="space-y-1 text-[11px] text-slate-400">Lower price
                  <input inputMode="decimal" value={lowerPriceInput} onChange={(e) => setLowerPriceInput(e.target.value)} placeholder="e.g. 3569.20" className="h-10 w-full rounded-lg border border-slate-700 bg-[#111827] px-2 text-sm text-white outline-none focus:border-sky-500" />
                  <button type="button" onClick={() => setCaptureTarget('lower')} className={`w-full rounded-lg border px-2 py-2 text-xs ${lowerY !== null ? 'border-emerald-500/40 text-emerald-300' : 'border-slate-700 text-slate-300'}`}>{lowerY !== null ? 'Lower point captured ✓' : 'Tap lower label on chart'}</button>
                </label>
              </div>
              {captureTarget && <p className="text-xs font-medium text-sky-300">Now tap the {captureTarget} price label on the chart.</p>}
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => { setCalibrationOpen(false); setCaptureTarget(null); }} className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300">Cancel</button>
                <button type="button" disabled={!Number.isFinite(Number(upperPriceInput)) || !Number.isFinite(Number(lowerPriceInput)) || Number(upperPriceInput) <= Number(lowerPriceInput) || upperY === null || lowerY === null || upperY >= lowerY} onClick={() => { setManualAxisCalibration({ upperPrice: Number(upperPriceInput), upperY: upperY!, lowerPrice: Number(lowerPriceInput), lowerY: lowerY! }); setCalibrationOpen(false); setCaptureTarget(null); }} className="rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40">Apply calibration</button>
              </div>
            </div>
          )}
          {/* Minimal post-analysis controls: Entry, SL and TP only */}
          {hasValidSignal && signal && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 bg-[#0D1320] p-2.5 sm:px-3">
              <button type="button" onClick={() => setShowMarkup((prev) => !prev)} className={`flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                showMarkup ? 'border-sky-500/40 bg-sky-500/12 text-sky-300' : 'border-slate-800 bg-[#111726] text-slate-400 hover:text-slate-200'
              }`}>
                {showMarkup ? <><Eye className="h-3.5 w-3.5" /><span>Trade Levels On</span></> : <><EyeOff className="h-3.5 w-3.5" /><span>Original Chart</span></>}
              </button>
              <div className="flex items-center gap-1.5">
                <button type="button" disabled={isAiCalibrating} onClick={handleAiAxisCalibration} className="flex min-h-[40px] items-center gap-1.5 rounded-lg border border-violet-500/30 bg-violet-500/10 px-3 py-1.5 text-xs font-medium text-violet-200 hover:bg-violet-500/15 disabled:opacity-50 whitespace-nowrap">
                  <Sparkles className="h-3.5 w-3.5" /><span>{isAiCalibrating ? 'Reading axis...' : 'AI Calibrate'}</span>
                </button>
                <button type="button" onClick={() => { setCalibrationOpen((open) => !open); setCaptureTarget(null); }} className={`flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap ${manualAxisCalibration ? 'border-emerald-500/40 text-emerald-300' : 'border-slate-800 bg-[#111726] text-slate-300 hover:text-white'}`}>
                  <span>{manualAxisCalibration ? 'Axis Calibrated' : 'Calibrate Axis'}</span>
                </button>
                <button type="button" disabled={isExporting} onClick={handleDownloadMarked} className="flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#111726] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:text-white disabled:opacity-50 whitespace-nowrap">
                  <Download className="h-3.5 w-3.5 text-emerald-400" /><span>{isExporting ? 'Saving...' : 'Save PNG'}</span>
                </button>
                <button type="button" onClick={() => setLightboxOpen(true)} className="flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-800 bg-[#111726] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-700 hover:text-white whitespace-nowrap">
                  <Maximize2 className="h-3.5 w-3.5 text-sky-400" /><span>Expand</span>
                </button>
                <button type="button" disabled={disabled} onClick={() => fileInputRef.current?.click()} aria-label="Replace chart screenshot" className="flex min-h-[40px] items-center gap-1 rounded-lg border border-slate-800 bg-[#111726] px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white disabled:opacity-50 whitespace-nowrap">
                  <ImagePlus className="h-3.5 w-3.5 text-slate-400" /><span>Replace</span>
                </button>
                <button type="button" disabled={disabled} onClick={() => onImageChange(null)} aria-label="Remove chart screenshot" className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-slate-800 bg-[#111726] text-rose-400 transition-colors hover:border-slate-700 hover:bg-slate-800/60 disabled:opacity-50">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {fileError && (
        <p className="mt-2 text-xs text-rose-400" role="alert">
          {fileError}
        </p>
      )}

      {/* Fullscreen Marked Chart Lightbox */}
      <AnimatePresence>
        {lightboxOpen && imageDataUrl && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setLightboxOpen(false)}
            className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/92 p-3 sm:p-6 backdrop-blur-md"
          >
            {/* Top Fullscreen Bar */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="mb-3 flex w-full max-w-6xl flex-wrap items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2 text-xs text-slate-300">
                <span className="font-[family-name:var(--font-mono)] font-semibold text-white tabular-nums">
                  {signal?.detectedPair || selectedPair}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-[family-name:var(--font-mono)] tabular-nums">
                  {signal?.detectedTimeframe || selectedTimeframe}
                </span>
                {hasValidSignal && signal && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-semibold text-sky-400">
                      {signal.signalType}
                    </span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2">
                {hasValidSignal && signal && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowMarkup((prev) => !prev)}
                      className={`flex min-h-[42px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        showMarkup
                          ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                          : 'border-slate-700 bg-slate-900 text-slate-300'
                      }`}
                    >
                      {showMarkup ? (
                        <>
                          <Eye className="h-3.5 w-3.5" />
                          <span>Trade Levels On</span>
                        </>
                      ) : (
                        <>
                          <EyeOff className="h-3.5 w-3.5" />
                          <span>Original Chart</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={handleDownloadMarked}
                      className="flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-100 transition-colors hover:bg-slate-800 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Save PNG</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  aria-label="Close chart inspection"
                  className="flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {/* Fullscreen Aspect-Locked Annotated Chart */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative mx-auto w-fit max-w-full overflow-hidden rounded-xl border border-slate-800 bg-[#070A12]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={imageDataUrl}
                alt="Fullscreen marked trading chart"
                referrerPolicy="no-referrer"
                className="block max-h-[75vh] w-auto max-w-[95vw] sm:max-w-6xl object-contain"
              />

              {hasValidSignal && signal && (
                <AnnotatedChartOverlay
                  imageDataUrl={imageDataUrl}
                  signal={signal}
                  layerFilter="setup"
                  subLayer="all"
                  visible={showMarkup}
                />
              )}
            </div>


          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
