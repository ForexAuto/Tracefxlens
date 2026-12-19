'use client';

import React, { useEffect, useState } from 'react';
import { Check, Loader2, X, ImagePlus, Square, ScanLine, ShieldCheck, Clock3, ChevronLeft, ChevronRight } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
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

  const elapsedSeconds = Math.floor(elapsedMs / 1000);
  const elapsedHours = Math.floor(elapsedSeconds / 3600);
  const elapsedMinutes = Math.floor((elapsedSeconds % 3600) / 60);
  const remainingSeconds = elapsedSeconds % 60;
  const formattedElapsed = elapsedHours > 0
    ? `${String(elapsedHours).padStart(2, '0')}:${String(elapsedMinutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`
    : `${String(elapsedMinutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`;

  const stepOneApproved = stages[0]?.status === 'approved' || stages[0]?.status === 'completed';
  const isActivelyRunning = !isRejected && !isStopped && !isCompleting;
  const completedCount = stages.filter((stage) => stage.status === 'approved' || stage.status === 'completed').length;
  const activeIndex = stages.findIndex((stage) => stage.status === 'active');
  const firstUnfinishedIndex = stages.findIndex((stage) => stage.status !== 'approved' && stage.status !== 'completed');
  const currentStageIndex = isCompleting
    ? Math.max(0, stages.length - 1)
    : activeIndex >= 0
      ? activeIndex
      : firstUnfinishedIndex >= 0
        ? firstUnfinishedIndex
        : Math.max(0, stages.length - 1);
  const currentStage = stages[currentStageIndex];
  const safeProgress = Math.max(0, Math.min(100, progressPct));
  const currentIsDone = currentStage?.status === 'approved' || currentStage?.status === 'completed';
  const currentIsRejected = currentStage?.status === 'rejected' || isRejected;
  const currentIsStopped = currentStage?.status === 'stopped' || isStopped;

  const stageTone = currentIsRejected
    ? 'rose'
    : currentIsStopped
      ? 'amber'
      : currentIsDone
        ? 'emerald'
        : 'sky';

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
      aria-busy={isActivelyRunning}
      aria-live="polite"
      className="w-full min-w-0 space-y-4 bg-transparent"
    >
      {/* Compact scan overview — app-native navy and cyan, intentionally borderless */}
      <section className="w-full rounded-2xl bg-[#111726] p-4 sm:p-5">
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

      {/* Full-width horizontal stage carousel. It advances only when stage state changes. */}
      <section className="w-full min-w-0 rounded-2xl bg-[#111726]/75 py-4">
        <div className="mb-4 flex items-center justify-between gap-3 px-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sky-500/10 text-sky-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <h3 className="text-sm font-semibold text-slate-100 sm:text-base">Verification &amp; Analysis Steps</h3>
          </div>
          <span className="shrink-0 font-[family-name:var(--font-mono)] text-xs tabular-nums text-sky-400">
            {isCompleting ? stages.length : Math.min(stages.length, currentStageIndex + 1)} of {stages.length}
          </span>
        </div>

        <div className="mb-4 flex w-full items-center gap-1.5 px-4 sm:px-5" aria-label="Verification stage progress">
          {stages.map((stage, index) => {
            const done = stage.status === 'approved' || stage.status === 'completed';
            const active = index === currentStageIndex && !done;
            return (
              <div key={stage.step} className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[#263246]">
                <div className={`h-full rounded-full transition-all duration-300 ${done ? 'w-full bg-emerald-400' : active ? 'w-2/3 bg-sky-400' : 'w-0'}`} />
              </div>
            );
          })}
        </div>

        <div className="relative w-full overflow-hidden" aria-live="polite">
          <AnimatePresence mode="wait" initial={false}>
            {currentStage && (
              <motion.article
                key={currentStage.step}
                initial={{ x: '100%', opacity: 0.45 }}
                animate={{ x: '0%', opacity: 1 }}
                exit={{ x: '-100%', opacity: 0.35 }}
                transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1] }}
                className={`w-full min-w-0 px-4 py-5 sm:px-5 ${
                  stageTone === 'rose'
                    ? 'bg-rose-500/[0.07]'
                    : stageTone === 'amber'
                      ? 'bg-amber-500/[0.07]'
                      : stageTone === 'emerald'
                        ? 'bg-emerald-500/[0.06]'
                        : 'bg-sky-500/[0.10]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="mb-2 flex items-center gap-2">
                      {currentIsDone ? (
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-emerald-400 text-[#07111d]"><Check className="h-4 w-4 stroke-[3]" /></span>
                      ) : currentIsRejected ? (
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-rose-500/15 text-rose-400"><X className="h-4 w-4" /></span>
                      ) : currentIsStopped ? (
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-amber-500/15 text-amber-400"><Square className="h-3 w-3 fill-current" /></span>
                      ) : currentStage.status === 'active' ? (
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-sky-400 text-[#07111d]"><Loader2 className="h-4 w-4 animate-spin" /></span>
                      ) : (
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-slate-800 text-slate-500"><Clock3 className="h-4 w-4" /></span>
                      )}
                      <span className="font-[family-name:var(--font-mono)] text-[11px] font-semibold tracking-wide text-sky-400">STAGE {currentStage.step}</span>
                    </div>
                    <h4 className={`text-lg font-semibold leading-snug sm:text-xl ${
                      currentIsRejected ? 'text-rose-300' : currentIsStopped ? 'text-amber-200' : 'text-slate-100'
                    }`}>{currentStage.title}</h4>
                  </div>
                  <span className={`mt-1 shrink-0 font-[family-name:var(--font-mono)] text-[11px] font-semibold tabular-nums ${
                    currentIsDone ? 'text-emerald-400' : currentIsRejected ? 'text-rose-400' : currentIsStopped ? 'text-amber-400' : currentStage.status === 'active' ? 'text-sky-400' : 'text-slate-500'
                  }`}>
                    {currentStage.status === 'approved' ? 'Approved' : currentStage.status === 'completed' ? 'Verified' : currentIsRejected ? 'Declined' : currentIsStopped ? 'Stopped' : currentStage.status === 'active' ? (currentStage.step === 1 ? 'Verifying' : 'Scanning') : 'Queued'}
                  </span>
                </div>
                <p className="mt-3 max-w-none text-sm leading-relaxed text-slate-300 sm:text-base">
                  {currentStage.finding
                    ? currentStage.finding
                    : isRejected
                      ? 'Halted — chart verification was not approved.'
                      : isStopped
                        ? 'Scan stopped before this stage could run.'
                        : currentStage.waitingText}
                </p>
                <div className="mt-5 flex items-center justify-between gap-3 text-xs text-slate-500">
                  <span className="font-[family-name:var(--font-mono)] tabular-nums">{completedCount} of {stages.length} verified</span>
                  <span>{currentStage.status === 'active' ? 'Live stage updates' : currentIsDone ? 'Stage complete' : 'Waiting for previous stage'}</span>
                </div>
              </motion.article>
            )}
          </AnimatePresence>
        </div>

        <div className="mt-4 flex items-center justify-between px-4 sm:px-5">
          <span className="text-[11px] text-slate-500">Automatic stage progression</span>
          <div className="flex items-center gap-1.5 text-[11px] font-[family-name:var(--font-mono)] text-slate-500">
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>{Math.min(stages.length, currentStageIndex + 1)} / {stages.length}</span>
            <ChevronRight className="h-3.5 w-3.5 text-sky-400" />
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
