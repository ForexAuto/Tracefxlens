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
          selectedModel: (() => { const model = window.localStorage.getItem('tracefxlens.active-analysis-model'); return model === 'PR' ? 'GS' : model === 'GA' || model === 'GS' ? model : 'FB'; })(),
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

        {newsPrediction && (
          <div className="space-y-4 py-2">
            <div className={`relative overflow-hidden py-4 sm:py-5 ${newsPrediction.prediction.signal === 'BUY' ? 'text-emerald-300' : newsPrediction.prediction.signal === 'SELL' ? 'text-rose-300' : 'text-slate-200'}`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  
                  <div className="mt-1 font-[family-name:var(--font-mono)] text-2xl sm:text-3xl font-bold tracking-tight text-white">
                    {(newsPrediction.prediction.selectedInstrument || selectedPair).replace('/', '')}
                  </div>
                </div>
                <div className={`inline-flex min-w-[104px] items-center justify-center rounded-lg px-4 py-2.5 text-sm font-bold tracking-wide ${newsPrediction.prediction.signal === 'BUY' ? 'bg-emerald-400/10 text-emerald-300' : newsPrediction.prediction.signal === 'SELL' ? 'bg-rose-400/10 text-rose-300' : 'bg-slate-700/60 text-slate-200'}`}>
                  {newsPrediction.prediction.signal || (newsPrediction.prediction.marketReaction.pairBiases?.[0]?.bias === 'BULLISH' ? 'BUY' : newsPrediction.prediction.marketReaction.pairBiases?.[0]?.bias === 'BEARISH' ? 'SELL' : 'NO TRADE')}
                </div>
              </div>
              <div className="mt-4 flex items-end justify-between gap-3">
                <div>
                  
                  <div className="mt-0.5 font-[family-name:var(--font-mono)] text-3xl font-bold tabular-nums text-white">
                    {typeof newsPrediction.prediction.confidencePercent === 'number' ? `${newsPrediction.prediction.confidencePercent}%` : '—'}
                  </div>
                </div>
                <div className="text-right text-[10px] leading-relaxed text-slate-500">
                  <div>v{newsPrediction.version}</div>
                  <div>{new Date(newsPrediction.generatedAt).toLocaleString()}</div>
                </div>
              </div>
              <div className="mt-3 h-1 overflow-hidden rounded-full bg-slate-800">
                <div className={`h-full rounded-full ${newsPrediction.prediction.signal === 'BUY' ? 'bg-emerald-400' : newsPrediction.prediction.signal === 'SELL' ? 'bg-rose-400' : 'bg-slate-400'}`} style={{ width: `${Math.max(0, Math.min(100, newsPrediction.prediction.confidencePercent || 0))}%` }} />
              </div>
            </div>
            <div className="space-y-3 text-xs leading-relaxed">
              <div className="border-l-2 border-sky-400/60 pl-3">
                
                <p className="text-slate-200">{newsPrediction.prediction.signalReason || newsPrediction.prediction.outcome.explanation}</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="border-l-2 border-emerald-400/50 pl-3">
                  
                  <p className="text-slate-300">{newsPrediction.prediction.confirmation || newsPrediction.prediction.tradingPlan.confirmationConditions?.[0] || 'Wait for price action to confirm after release.'}</p>
                </div>
                <div className="border-l-2 border-rose-400/50 pl-3">
                  
                  <p className="text-slate-300">{newsPrediction.prediction.invalidation || newsPrediction.prediction.marketReaction.invalidationConditions?.[0] || 'Reassess if price action contradicts the expected direction.'}</p>
                </div>
              </div>
            </div>
            
          </div>
        )}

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
