'use client';

import React, { useEffect, useState } from 'react';
import {
  RotateCcw,
  X,
} from 'lucide-react';
import {
  MacroCalendarEvent,
  formatFullDateTimeInZone,
  formatRelativeCountdown,
} from '@/lib/macro-news';
import { isSupportedNewsHighImpactEvent, getNewsEventFingerprint, type NewsPredictionRecord } from '@/lib/news-prediction';

interface NewsEventOverviewProps {
  event: MacroCalendarEvent | null;
  timezone: string;
  nowMs: number;
  fullBleed?: boolean;
  onCloseMobile?: () => void;
}

function getImpactTextClass(impact: MacroCalendarEvent['impact']): string {
  switch (impact) {
    case 'High':
      return 'text-rose-400 font-semibold';
    case 'Medium':
      return 'text-amber-400 font-semibold';
    case 'Holiday':
      return 'text-slate-300 font-medium';
    default:
      return 'text-slate-400';
  }
}

function getSurpriseTextClass(
  dir: MacroCalendarEvent['surpriseDirection']
): string {
  switch (dir) {
    case 'bullish':
      return 'text-emerald-400';
    case 'bearish':
      return 'text-rose-400';
    case 'inline':
      return 'text-sky-300';
    default:
      return 'text-slate-400';
  }
}

export function NewsEventOverview({
  event,
  timezone,
  nowMs,
  fullBleed = false,
  onCloseMobile,
}: NewsEventOverviewProps) {
  const [newsPrediction, setNewsPrediction] = useState<NewsPredictionRecord | null>(null);
  const [selectedPair, setSelectedPair] = useState('');
  const [predictionLoading, setPredictionLoading] = useState(false);
  const [predictionError, setPredictionError] = useState<string | null>(null);

  useEffect(() => {
    if (!event) { setSelectedPair(''); return; }
    const preferred = event.affectedPairs.find((pair) => pair.symbol.replace('/', '').toUpperCase() === 'XAUUSD')
      || event.affectedPairs[0];
    setSelectedPair(preferred?.symbol || '');
  }, [event?.eventId]);

  useEffect(() => {
    let active = true;
    setNewsPrediction(null);
    setPredictionError(null);
    if (!event || !selectedPair) return () => { active = false; };
    const fingerprint = getNewsEventFingerprint(event);
    fetch(`/api/news/predictions?eventFingerprint=${encodeURIComponent(fingerprint)}&pair=${encodeURIComponent(selectedPair)}`, { cache: 'no-store' })
      .then(async (response) => {
        const responseText = await response.text();
        let payload: { error?: string; predictions?: NewsPredictionRecord[] };
        try {
          payload = responseText ? JSON.parse(responseText) : {};
        } catch {
          const detail = responseText.trim().slice(0, 180);
          throw new Error(detail || `Prediction history request failed (HTTP ${response.status}).`);
        }
        if (!response.ok) throw new Error(payload.error || `Unable to load saved prediction (HTTP ${response.status}).`);
        return payload;
      })
      .then((payload) => {
        if (active && Array.isArray(payload.predictions) && payload.predictions.length) {
          const latest = payload.predictions.sort((a: NewsPredictionRecord, b: NewsPredictionRecord) => b.version - a.version)[0];
          setNewsPrediction(latest);
        }
      })
      .catch((error) => {
        if (active) setPredictionError(error instanceof Error ? error.message : 'Unable to load saved prediction.');
      });
    return () => { active = false; };
  }, [event?.eventId, selectedPair]);

  const generateNewsPrediction = async () => {
    if (!event) return;
    setPredictionLoading(true);
    setPredictionError(null);
    try {
      const response = await fetch('/api/news/predictions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: event.eventId,
          pair: selectedPair,
          currency: event.currency,
          title: event.title,
          timestampUtcMs: event.timestampUtcMs,
          selectedModel: (() => { const model = window.localStorage.getItem('tracefxlens.active-analysis-model'); return ['QM', 'GA', 'GS', 'FB', 'QW'].includes(model || '') ? model : 'FB'; })(),
        }),
      });
      const responseText = await response.text();
      let payload: { error?: string; prediction?: NewsPredictionRecord };
      try {
        payload = responseText ? JSON.parse(responseText) : {};
      } catch {
        const detail = responseText.trim().slice(0, 180);
        throw new Error(detail || `Prediction request failed (HTTP ${response.status}).`);
      }
      if (!response.ok) throw new Error(payload.error || `Unable to generate prediction (HTTP ${response.status}).`);
      if (!payload.prediction) throw new Error('The prediction service returned an empty response. Please try again.');
      setNewsPrediction(payload.prediction);
    } catch (error) {
      setPredictionError(error instanceof Error ? error.message : 'Unable to generate prediction.');
    } finally {
      setPredictionLoading(false);
    }
  };


  if (!event) {
    return (
      <div className="rounded-2xl border border-slate-800/90 bg-[#111726] p-6 text-center">
        <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold text-slate-200">
          Select a Macroeconomic Release
        </h2>
        <p className="mt-2 text-xs leading-relaxed text-slate-400">
          Click any calendar row on the left to inspect its official indicator definition, Actual vs. Forecast surprise score, affected pairs, and AI execution playbook.
        </p>
      </div>
    );
  }

  const countdown = formatRelativeCountdown(
    event.timestampUtcMs,
    nowMs,
    event.isAllDayOrTentative
  );
  const fullScheduledStr = formatFullDateTimeInZone(
    event.timestampUtcMs,
    event.isAllDayOrTentative,
    event.rawTimeLabel,
    timezone
  );

  return (
    <div className="w-full divide-y divide-slate-800/70">
      {/* Event heading and release time */}
      <div className={fullBleed ? 'py-5 space-y-3' : 'p-5 sm:p-6'}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 tabular-nums">
              <span className="font-[family-name:var(--font-mono)] font-semibold text-white">
                {event.currency}
              </span>
              <span aria-hidden="true">·</span>
              <span>{event.countryName}</span>
              <span aria-hidden="true">·</span>
              <span className={getImpactTextClass(event.impact)}>
                {event.impact === 'Holiday'
                  ? 'Bank Holiday'
                  : `${event.impact} Impact`}
              </span>
            </div>

            <h2 className="mt-2 font-[family-name:var(--font-display)] text-xl sm:text-2xl font-bold tracking-tight text-white [text-wrap:balance]">
              {event.title}
            </h2>

            <div className="mt-1 font-[family-name:var(--font-mono)] text-[10px] font-medium tracking-wide text-slate-500 tabular-nums">
              EVENT ID · {event.eventId}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 tabular-nums">
              <span className="font-[family-name:var(--font-mono)] text-slate-300">
                {fullScheduledStr}
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={`font-[family-name:var(--font-mono)] font-medium ${
                  countdown.isImminent
                    ? 'text-amber-400'
                    : countdown.isPast
                    ? 'text-slate-400'
                    : 'text-sky-400'
                }`}
              >
                {countdown.text}
              </span>
            </div>
          </div>

          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close event overview"
              className="flex min-h-[42px] min-w-[42px] shrink-0 items-center justify-center rounded-xl border border-slate-800 bg-[#0D1320] text-slate-300 transition-colors hover:border-slate-700 hover:text-white lg:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Release figures */}
      {event.impact !== 'Holiday' && (
        <div className={fullBleed ? 'py-5' : 'p-5 sm:p-6'}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-200">
              Release Figures
            </span>
            <span
              className={`font-[family-name:var(--font-mono)] font-semibold tabular-nums ${getSurpriseTextClass(
                event.surpriseDirection
              )}`}
            >
              {event.surpriseLabel}
              {event.surpriseDeltaText ? ` · ${event.surpriseDeltaText}` : ''}
            </span>
          </div>

          <div className="mt-3.5 grid grid-cols-3 divide-x divide-slate-800/80 border-y border-slate-800/70 py-3">
            <div className="pr-3">
              <div className="text-[11px] text-slate-500">Actual</div>
              <div
                className={`mt-0.5 font-[family-name:var(--font-mono)] text-base sm:text-lg font-semibold tabular-nums ${
                  !event.actual
                    ? 'text-slate-500'
                    : event.surpriseDirection === 'bullish'
                    ? 'text-emerald-400'
                    : event.surpriseDirection === 'bearish'
                    ? 'text-rose-400'
                    : 'text-white'
                }`}
              >
                {event.actual || 'Pending'}
              </div>
            </div>

            <div className="px-3">
              <div className="text-[11px] text-slate-500">Forecast</div>
              <div className="mt-0.5 font-[family-name:var(--font-mono)] text-base sm:text-lg font-semibold text-slate-200 tabular-nums">
                {event.forecast || '—'}
              </div>
            </div>

            <div className="pl-3">
              <div className="text-[11px] text-slate-500">Previous</div>
              <div className="mt-0.5 font-[family-name:var(--font-mono)] text-base sm:text-lg font-semibold text-slate-300 tabular-nums">
                {event.previous || '—'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Single-instrument Market Outlook */}
      <section className={`${fullBleed ? 'px-0' : 'px-5 sm:px-6'} py-5 space-y-4`} aria-label="AI news prediction">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">AI News Prediction</h3>
            
          </div>
          
        </div>

        <label className="block space-y-1.5">
          
          <select
            aria-label="Instrument"
            value={selectedPair}
            onChange={(e) => setSelectedPair(e.target.value)}
            disabled={predictionLoading || event.affectedPairs.length === 0}
            className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#0D1320] px-3 text-sm font-semibold text-white outline-none focus:border-sky-500"
          >
            {event.affectedPairs.map((pair) => (
              <option key={pair.symbol} value={pair.symbol}>{pair.symbol.replace('/', '')}</option>
            ))}
          </select>
        </label>

        {newsPrediction && (() => {
          const prediction = newsPrediction.prediction;
          const signal = prediction.signal || (
            prediction.marketReaction.pairBiases?.find((item) => item.symbol === selectedPair)?.bias === 'BULLISH'
              ? 'BUY'
              : prediction.marketReaction.pairBiases?.find((item) => item.symbol === selectedPair)?.bias === 'BEARISH'
                ? 'SELL'
                : 'NO_TRADE'
          );
          const pairBias = prediction.marketReaction.pairBiases?.find((item) => item.symbol === selectedPair)?.bias
            || prediction.marketReaction.pairBiases?.[0]?.bias
            || 'UNCONFIRMED';
          const isBuy = signal === 'BUY';
          const isSell = signal === 'SELL';
          const confidence = typeof prediction.confidencePercent === 'number'
            ? Math.max(0, Math.min(100, prediction.confidencePercent))
            : null;
          const outcomeLabel = prediction.outcome.primary.replace(/_/g, ' ');
          const modelCode = prediction.modelVersion.includes('qwen3.8-max') ? 'QM' : prediction.modelVersion.includes('qwen3.8-27b') ? 'QW' : prediction.modelVersion.includes('gpt-6.3') ? 'GA' : prediction.modelVersion.includes('gpt-6.1') ? 'GS' : prediction.modelVersion.includes('gemini') ? 'FB' : 'UN';
          return (
            <div className="space-y-5 py-2">
              {/* News signal hero — mirrors Smart Chart Analysis without turning this into an execution ticket */}
              <div className="relative overflow-hidden border-b border-slate-800/70 bg-transparent px-0 pb-5 pt-2 sm:pb-6">
                <div className={`pointer-events-none absolute -right-16 -top-24 h-56 w-56 rounded-full blur-3xl ${isBuy ? 'bg-emerald-400/[0.06]' : isSell ? 'bg-rose-400/[0.06]' : 'bg-amber-400/[0.06]'}`} />
                <div className="relative">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-[family-name:var(--font-mono)] text-xs font-semibold tracking-[0.28em] text-slate-300 sm:text-sm">
                        {(prediction.selectedInstrument || selectedPair).replace('/', '')}
                      </p>
                      <p className="mt-1.5 text-[10px] font-medium uppercase tracking-[0.18em] text-slate-500">
                        USD NEWS EVENT <span className="px-1 text-slate-700">/</span> H1 + M5 STRUCTURE
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-slate-400 sm:text-xs">Confidence</p>
                      <p title="Model confidence in this news-driven directional outlook; not a win-probability forecast" className={`mt-1 font-[family-name:var(--font-mono)] text-3xl font-bold leading-none tracking-tight tabular-nums sm:text-4xl ${confidence === null ? 'text-slate-500' : confidence >= 80 ? 'text-emerald-400' : confidence >= 65 ? 'text-sky-400' : 'text-amber-400'}`}>
                        {confidence === null ? '—' : `${confidence}%`}
                      </p>
                      <p className="mt-1 text-[9px] uppercase tracking-[0.16em] text-slate-600">Version {newsPrediction.version}</p>
                    </div>
                  </div>

                  <div className="mt-3 flex items-end justify-between gap-3">
                    <div className="min-w-0">
                      <h4 className={`font-[family-name:var(--font-display)] text-4xl font-extrabold leading-none tracking-tight sm:text-5xl ${isBuy ? 'text-emerald-400' : isSell ? 'text-rose-400' : 'text-amber-300'}`}>
                        {signal === 'NO_TRADE' ? 'NO TRADE' : signal}
                      </h4>
                      <p className="mt-2 text-xs leading-relaxed text-slate-400">
                        {prediction.signalReason || prediction.outcome.explanation}
                      </p>
                    </div>
                    <div className="shrink-0 self-start -translate-y-1 text-right">
                      <span className={`mb-1.5 ml-auto flex h-7 min-w-7 items-center justify-center rounded-full border px-1.5 text-[9px] font-bold tracking-tight ${isBuy ? 'border-emerald-400/45 bg-emerald-400/10 text-emerald-300' : isSell ? 'border-rose-400/45 bg-rose-400/10 text-rose-300' : 'border-amber-400/45 bg-amber-400/10 text-amber-300'}`}>
                        {modelCode}
                      </span>
                      <p className="text-[9px] text-slate-600">{new Date(newsPrediction.generatedAt).toLocaleString()}</p>
                    </div>
                  </div>

                  <div className="mt-5 h-2 overflow-hidden rounded-full bg-slate-800/90 ring-1 ring-inset ring-white/[0.04]" role="meter" aria-label="News prediction confidence" aria-valuemin={0} aria-valuemax={100} aria-valuenow={confidence ?? 0}>
                    <div className={`h-full rounded-full transition-[width] duration-700 ${isBuy ? 'bg-gradient-to-r from-emerald-500 via-emerald-400 to-emerald-300' : isSell ? 'bg-gradient-to-r from-rose-500 via-rose-400 to-rose-300' : 'bg-gradient-to-r from-amber-500 via-amber-400 to-amber-300'}`} style={{ width: `${confidence ?? 0}%` }} />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[9px] font-medium uppercase tracking-[0.14em] text-slate-600">
                    <span>Lower confidence</span><span>Higher confidence</span>
                  </div>
                </div>
              </div>

              {/* News-specific context: event outcome and instrument reaction */}
              <div className="grid grid-cols-1 divide-y divide-slate-800/70 border-y border-slate-800/70 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                <div className="py-4 sm:pr-5">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">Expected Event Outcome</p>
                  <p className="mt-1.5 font-[family-name:var(--font-mono)] text-sm font-bold text-slate-100">{outcomeLabel}</p>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{prediction.outcome.explanation}</p>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-[10px] tabular-nums">
                    <div><p className="text-slate-500">Positive</p><p className="mt-0.5 font-semibold text-emerald-300">{prediction.outcome.probabilities.positive}%</p></div>
                    <div><p className="text-slate-500">In line</p><p className="mt-0.5 font-semibold text-slate-200">{prediction.outcome.probabilities.inline}%</p></div>
                    <div><p className="text-slate-500">Negative</p><p className="mt-0.5 font-semibold text-rose-300">{prediction.outcome.probabilities.negative}%</p></div>
                  </div>
                </div>
                <div className="py-4 sm:pl-5">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">Selected Pair Reaction</p>
                  <p className={`mt-1.5 font-[family-name:var(--font-mono)] text-sm font-bold ${pairBias === 'BULLISH' ? 'text-emerald-300' : pairBias === 'BEARISH' ? 'text-rose-300' : 'text-amber-300'}`}>{pairBias.replace(/_/g, ' ')}</p>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{prediction.marketReaction.explanation}</p>
                  <p className="mt-3 text-[10px] text-slate-500">Instrument: <span className="font-semibold text-slate-300">{selectedPair.replace('/', '')}</span></p>
                </div>
              </div>

              {/* Distinct news-analysis rationale and trading conditions */}
              <div className="space-y-4 text-xs leading-relaxed">
                {prediction.signalReason && (
                  <div className="border-l-2 border-sky-400/60 pl-3">
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-300">Signal Rationale</p>
                    <p className="text-slate-200">{prediction.signalReason}</p>
                  </div>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="border-l-2 border-emerald-400/50 pl-3">
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald-300">Confirmation</p>
                    <p className="text-slate-300">{prediction.confirmation || prediction.tradingPlan.confirmationConditions?.[0] || 'Wait for post-release price action to confirm.'}</p>
                  </div>
                  <div className="border-l-2 border-rose-400/50 pl-3">
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-rose-300">Invalidation</p>
                    <p className="text-slate-300">{prediction.invalidation || prediction.marketReaction.invalidationConditions?.[0] || 'Reassess if price action contradicts the expected direction.'}</p>
                  </div>
                </div>
                <div className="border-t border-slate-800/70 pt-4">
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Post-Release Approach</p>
                  <p className="text-slate-300">{prediction.tradingPlan.entryApproach}</p>
                </div>
                {prediction.tradingPlan.risks.length > 0 && (
                  <div className="border-t border-slate-800/70 pt-4">
                    <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-amber-300">Key Risks</p>
                    <ul className="space-y-1.5 text-slate-400">
                      {prediction.tradingPlan.risks.map((risk, index) => <li key={index}>• {risk}</li>)}
                    </ul>
                  </div>
                )}
                {prediction.evidence.missingData.length > 0 && (
                  <div className="border-t border-slate-800/70 pt-4">
                    <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">Evidence Limitations</p>
                    <ul className="space-y-1.5 text-slate-500">
                      {prediction.evidence.missingData.map((item, index) => <li key={index}>• {item}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          );
        })()}
        {predictionError && <p role="alert" className="text-xs leading-relaxed text-rose-300">{predictionError}</p>}
        <div className="flex justify-center">
        <button
          type="button"
          disabled={predictionLoading || !selectedPair || !isSupportedNewsHighImpactEvent(event)}
          onClick={() => void generateNewsPrediction()}
          className="inline-flex min-h-[42px] w-fit max-w-full items-center justify-center gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs font-semibold text-sky-200 transition-colors hover:bg-sky-500/15 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RotateCcw className={`h-3.5 w-3.5 ${predictionLoading ? 'animate-spin' : ''}`} />
          {predictionLoading ? 'Analysing selected instrument...' : newsPrediction ? 'Refresh Outlook' : 'Generate Outlook'}
        </button>
        </div>
        
      </section>


      {/* Official indicator specifications */}
      <section className={fullBleed ? 'py-5 space-y-4' : 'p-5 sm:p-6 space-y-4'}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold tracking-wide text-slate-100 sm:text-base">
            Official Indicator Specifications
          </h3>
          <span className="text-[11px] text-slate-500">{event.frequency}</span>
        </div>

        <div className="space-y-3">
          <p className="text-[14px] leading-[1.85] text-slate-200 sm:text-[15px]">
            <span className="font-semibold text-slate-100">What It Measures: </span>
            {event.officialOverview}
          </p>

          <p className="text-[14px] leading-[1.85] text-slate-200 sm:text-[15px]">
            <span className="font-semibold text-slate-100">Usual Effect: </span>
            {event.usualEffect}
          </p>

          <p className="text-[14px] leading-[1.85] text-slate-200 sm:text-[15px]">
            <span className="font-semibold text-slate-100">Why Traders Care: </span>
            {event.whyTradersCare}
          </p>
 
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-3 text-[11px] text-slate-400">
          <span>Source: <span className="text-slate-300">{event.sourceAgency}</span></span>
          {event.sourceUrl && (
            <a
              href={event.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-sky-400 transition-colors hover:text-sky-300 whitespace-nowrap"
            >
              Official Agency ↗
            </a>
          )}
        </div>
      </section>

    </div>
  );
}
