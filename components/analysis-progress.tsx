'use client';

import React, { useEffect, useState } from 'react';
import { Check, Loader2, X, Lock, ImagePlus, Square, ScanLine, ShieldCheck, Clock3, CandlestickChart } from 'lucide-react';
import { motion } from 'motion/react';
import { AnalysisStageItem } from '@/lib/trading-data';

interface AnalysisProgressProps {
  stages: AnalysisStageItem[];
  progressPct: number;
  selectedPair: string;
  selectedTimeframe: string;
  isRejected: boolean;
  isStopped: boolean;
  isCompleting?: boolean;
  onStopAnalysis: () => void;
  onResumeAnalysis: () => void;
  onReplaceChart: () => void;
}

export function AnalysisProgress({
  stages,
  progressPct,
  selectedPair,
  selectedTimeframe,
  isRejected,
  isStopped,
  isCompleting = false,
  onStopAnalysis,
  onResumeAnalysis,
  onReplaceChart,
}: AnalysisProgressProps) {
  const [elapsedMs, setElapsedMs] = useState<number>(0);

  useEffect(() => {
    if (isRejected || isStopped || isCompleting) return;
    const startTime = Date.now() - elapsedMs;
    const timer = setInterval(() => setElapsedMs(Date.now() - startTime), 250);
    return () => clearInterval(timer);
  }, [isRejected, isStopped, isCompleting]);

  const elapsedSeconds = elapsedMs / 1000;
  const formattedElapsed = elapsedSeconds >= 60
    ? `${Math.floor(elapsedSeconds / 60)}m ${String(Math.floor(elapsedSeconds % 60)).padStart(2, '0')}s`
    : `${elapsedSeconds.toFixed(1)}s`;
  const stepOneApproved = stages[0]?.status === 'approved';
  const isActivelyRunning = !isRejected && !isStopped && !isCompleting;
  const completedCount = stages.filter((stage) => stage.status === 'approved' || stage.status === 'completed').length;
  const activeStep = Math.min(stages.length, Math.max(1, completedCount + (stages.some((stage) => stage.status === 'active') ? 1 : 0)));
  const safeProgress = Math.max(0, Math.min(100, progressPct));

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
      aria-busy={isActivelyRunning}
      aria-live="polite"
      className="space-y-4 bg-transparent"
    >
      {/* Compact scan overview — app-native navy and cyan, intentionally borderless */}
      <section className="rounded-2xl bg-[#111726] p-4 sm:p-5">
        <div className="flex items-center gap-4">
          <div
            className="relative grid h-[76px] w-[76px] shrink-0 place-items-center rounded-full"
            style={{ background: `conic-gradient(#22d3ee ${safeProgress * 3.6}deg, #202b3d 0deg)` }}
            aria-label={`${safeProgress}% complete`}
          >
            <div className="grid h-[64px] w-[64px] place-items-center rounded-full bg-[#111726]">
              <span className="font-[family-name:var(--font-mono)] text-xl font-semibold tabular-nums text-slate-100">{safeProgress}%</span>
            </div>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
              <span className="font-[family-name:var(--font-mono)] font-semibold text-slate-100 tabular-nums">{selectedPair}</span>
              <span aria-hidden="true">·</span>
              <span className="font-[family-name:var(--font-mono)] tabular-nums">{selectedTimeframe}</span>
            </div>
            <div className={`mt-1 flex items-center gap-1.5 text-xs font-medium sm:text-sm ${
              isRejected ? 'text-rose-400' : isStopped ? 'text-amber-400' : stepOneApproved ? 'text-emerald-400' : 'text-sky-400'
            }`}>
              <Clock3 className="h-3.5 w-3.5 shrink-0" />
              <span>
                {isRejected ? 'Approval Declined' : isStopped ? 'Stopped by User' : isCompleting ? 'All Stages Verified' : stepOneApproved ? 'Chart Approved · Streaming' : 'Awaiting AI Gatekeeper'}
              </span>
            </div>
            <h2 className="mt-1 font-[family-name:var(--font-display)] text-base font-semibold tracking-tight text-slate-100 sm:text-lg">
              {isRejected ? 'Chart Verification Declined' : isStopped ? 'Chart Analysis Stopped' : isCompleting ? 'Signal Coordinates Confirmed' : stepOneApproved ? 'Live Model Structure Stream' : 'Verifying Uploaded Chart...'}
            </h2>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#090D16]">
              <div
                style={{ transform: `scaleX(${Math.max(0.02, safeProgress / 100)})` }}
                className={`h-full w-full origin-left rounded-full transition-transform duration-200 ease-out ${
                  isRejected ? 'bg-rose-500' : isStopped ? 'bg-amber-400' : safeProgress === 100 ? 'bg-emerald-400' : 'bg-sky-400'
                }`}
              />
            </div>
          </div>

          {isActivelyRunning && (
            <button
              type="button"
              onClick={onStopAnalysis}
              className="flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-300 transition-colors hover:bg-rose-500/20 sm:px-4"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>Stop</span>
            </button>
          )}
        </div>
        <div className="mt-3 flex items-center justify-between text-[11px] text-slate-500">
          <span className="font-[family-name:var(--font-mono)] tabular-nums">{formattedElapsed} elapsed</span>
          <span className="font-[family-name:var(--font-mono)] tabular-nums">{completedCount}/{stages.length} stages verified</span>
        </div>
      </section>

      {/* Borderless analysis timeline */}
      <section className="rounded-2xl bg-[#111726]/75 px-4 py-4 sm:px-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sky-500/10 text-sky-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <h3 className="text-sm font-semibold text-slate-100 sm:text-base">Verification &amp; Analysis Steps</h3>
          </div>
          <span className="shrink-0 font-[family-name:var(--font-mono)] text-xs tabular-nums text-sky-400">
            {isCompleting ? stages.length : activeStep} of {stages.length}
          </span>
        </div>

        <div className="relative">
          {stages.length > 1 && (
            <div className="absolute bottom-7 left-[15px] top-7 w-px bg-slate-700/80" aria-hidden="true" />
          )}
          <div className="space-y-1">
            {stages.map((stage) => {
              const isApprovedOrDone = stage.status === 'approved' || stage.status === 'completed';
              const isActive = stage.status === 'active';
              const isDeclined = stage.status === 'rejected';
              const isStageStopped = stage.status === 'stopped';

              return (
                <div key={stage.step} className="relative flex items-start gap-3 py-1.5">
                  <div className="relative z-10 mt-3 grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full bg-[#111726]">
                    {isApprovedOrDone ? (
                      <div className="grid h-6 w-6 place-items-center rounded-full bg-emerald-400 text-[#07111d]">
                        <Check className="h-3.5 w-3.5 stroke-[3]" />
                      </div>
                    ) : isDeclined ? (
                      <div className="grid h-6 w-6 place-items-center rounded-full bg-rose-500/15 text-rose-400">
                        <X className="h-3.5 w-3.5" />
                      </div>
                    ) : isStageStopped ? (
                      <div className="grid h-6 w-6 place-items-center rounded-full bg-amber-500/15 text-amber-400">
                        <Square className="h-2.5 w-2.5 fill-current" />
                      </div>
                    ) : isActive ? (
                      <div className="grid h-6 w-6 place-items-center rounded-full bg-sky-400 text-[#07111d]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      </div>
                    ) : (
                      <div className="grid h-6 w-6 place-items-center rounded-full bg-slate-800 text-slate-500">
                        <Lock className="h-3 w-3" />
                      </div>
                    )}
                  </div>

                  <div className={`min-w-0 flex-1 rounded-xl px-3 py-3 transition-colors ${
                    isActive
                      ? 'bg-sky-500/10'
                      : isApprovedOrDone
                      ? 'bg-emerald-500/[0.045]'
                      : isDeclined
                      ? 'bg-rose-500/[0.06]'
                      : isStageStopped
                      ? 'bg-amber-500/[0.06]'
                      : 'bg-[#0D1320]/55'
                  }`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className={`text-sm font-semibold leading-snug ${
                          isApprovedOrDone ? 'text-slate-100' : isDeclined ? 'text-rose-300' : isStageStopped ? 'text-amber-200' : isActive ? 'text-white' : 'text-slate-400'
                        }`}>
                          {stage.title}
                        </div>
                        <p className={`mt-1 text-xs leading-relaxed ${
                          stage.finding ? (isDeclined ? 'text-rose-200/90' : isStageStopped ? 'text-amber-200/80' : 'text-slate-300') : isActive ? 'text-slate-400' : 'text-slate-500'
                        }`}>
                          {stage.finding
                            ? stage.finding
                            : isRejected
                            ? 'Halted — chart verification was not approved'
                            : isStopped
                            ? 'Cancelled before reaching this stage'
                            : stage.waitingText}
                        </p>
                      </div>
                      <span className={`mt-0.5 shrink-0 font-[family-name:var(--font-mono)] text-[10px] tabular-nums ${
                        isApprovedOrDone ? 'text-emerald-400' : isDeclined ? 'text-rose-400' : isStageStopped ? 'text-amber-400' : isActive ? 'text-sky-400' : 'text-slate-600'
                      }`}>
                        {stage.status === 'approved' ? 'Approved' : stage.status === 'completed' ? 'Verified' : isDeclined ? 'Declined' : isStageStopped ? 'Stopped' : isActive ? (stage.step === 1 ? 'Verifying' : 'Streaming') : isRejected || isStopped ? 'Halted' : 'Locked'}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {isRejected && (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-rose-500/[0.06] p-4">
          <span className="text-xs text-slate-400">Upload a candlestick, bar, or line chart with a visible price axis.</span>
          <button type="button" onClick={onReplaceChart} className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-100 transition-colors hover:bg-slate-700 whitespace-nowrap">
            <ImagePlus className="h-3.5 w-3.5 text-sky-400" />
            <span>Replace Image</span>
          </button>
        </div>
      )}

      {isStopped && (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-sky-500/[0.06] p-4">
          <span className="text-xs text-slate-400">Scan stopped. Adjust pair or timeframe anytime, or resume analysis.</span>
          <button type="button" onClick={onResumeAnalysis} className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 whitespace-nowrap">
            <ScanLine className="h-3.5 w-3.5" />
            <span>Resume Scan</span>
          </button>
        </div>
      )}
    </motion.div>
  );
}
