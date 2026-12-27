'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { ArrowLeft, Download, Search, RefreshCw, CalendarDays, BrainCircuit, ChevronRight, ExternalLink } from 'lucide-react';
import type { MacroCalendarEvent } from '@/lib/macro-news';

type PredictionRecord = {
  id: string;
  eventFingerprint: string;
  eventId: string;
  eventTitle: string;
  eventTimestamp: string;
  version: number;
  prediction: any;
  evidenceSnapshot: Record<string, unknown>;
  generatedAt: string;
  status: string;
};
type Evaluation = { predictionId: string; brierScore: number; actual: string; forecast: string; evaluatedAt: string };
type SavedEvent = { id: number; fingerprint: string; updated_at: string; event_payload: MacroCalendarEvent };

function dateLabel(value: string | number) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}
function downloadCsv(filename: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const keys = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
  const quote = (value: unknown) => '"' + String(value ?? '').replace(/"/g, '""') + '"';
  const csv = [keys.map(quote).join(','), ...rows.map((row) => keys.map((key) => quote(row[key])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename; anchor.click();
  URL.revokeObjectURL(url);
}

export function NewsDataWorkspace() {
  const router = useRouter();
  const [tab, setTab] = useState<'events' | 'predictions'>('events');
  const [events, setEvents] = useState<SavedEvent[]>([]);
  const [page, setPage] = useState(1);
  const [eventTotal, setEventTotal] = useState(0);
  const [predictionTotal, setPredictionTotal] = useState(0);
  const pageSize = 25;
  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [evaluations, setEvaluations] = useState<Evaluation[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(pageSize), q: query });
      const response = await fetch(`/api/news/data?${params.toString()}`, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to load saved News Data.');
      setEvents(Array.isArray(data.events) ? data.events : []);
      setPredictions(Array.isArray(data.predictions) ? data.predictions : []);
      setEvaluations(Array.isArray(data.evaluations) ? data.evaluations : []);
      setEventTotal(Number(data.eventTotal || 0));
      setPredictionTotal(Number(data.predictionTotal || 0));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load News Data.');
    } finally { setLoading(false); }
  }, [page, pageSize, query]);

  useEffect(() => { void load(); }, [load]);

  const filteredEvents = useMemo(() => events, [events]);
  const filteredPredictions = useMemo(() => predictions, [predictions]);

  const exportEvents = () => downloadCsv('tracefx-saved-news-events.csv', filteredEvents.map(({ id, fingerprint, event_payload: event }) => ({
    database_id: id, fingerprint, event_id: event.eventId, title: event.title, currency: event.currency, impact: event.impact,
    scheduled_at: new Date(event.timestampUtcMs).toISOString(), actual: event.actual, forecast: event.forecast, previous: event.previous,
  })));
  const exportPredictions = () => downloadCsv('tracefx-news-predictions.csv', filteredPredictions.map((record) => ({
    prediction_id: record.id, event: record.eventTitle, event_id: record.eventId,
    instrument: record.prediction?.selectedInstrument, signal: record.prediction?.signal,
    confidence: record.prediction?.confidencePercent, model: record.prediction?.modelVersion,
    version: record.version, generated_at: record.generatedAt, status: record.status,
    evaluation_brier_score: evaluations.find((item) => item.predictionId === record.id)?.brierScore ?? '',
    prediction_json: JSON.stringify(record.prediction),
    evidence_snapshot: JSON.stringify(record.evidenceSnapshot),
  })));

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100">
      <AppHeaderWithSidebar activeRoute="news" rightAction={
        <Link href="/news" className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-800 bg-[#111726] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-700 hover:text-white">
          <ArrowLeft className="h-3.5 w-3.5 text-sky-400" /> USD Macro News
        </Link>
      } />
      <main className="w-full space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-400">News archive</p>
            <h1 className="mt-1 font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight text-white sm:text-4xl">News Data</h1>
            <p className="mt-2 text-sm text-slate-400">Browse saved calendar events and the original prediction versions generated for them.</p>
          </div>
          <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex min-h-[38px] items-center justify-center gap-2 self-start rounded-lg border border-slate-800 bg-[#111726] px-3 py-2 text-xs font-medium text-slate-200 hover:border-slate-700 disabled:opacity-50">
            <RefreshCw className={`h-3.5 w-3.5 text-sky-400 ${loading ? 'animate-spin' : ''}`} /> Refresh Data
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:max-w-md">
          <div className="border-b border-slate-800/80 pb-3">
            <div className="flex items-center gap-2 text-xs text-slate-400"><CalendarDays className="h-3.5 w-3.5" /> Saved Events</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums text-white">{eventTotal}</div>
          </div>
          <div className="border-b border-slate-800/80 pb-3">
            <div className="flex items-center gap-2 text-xs text-slate-400"><BrainCircuit className="h-3.5 w-3.5" /> Predictions</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums text-white">{predictionTotal}</div>
          </div>
        </div>

        <div className="flex flex-col gap-3 border-b border-slate-800/80 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="inline-flex w-fit items-center gap-1 rounded-lg bg-[#0D1320] p-1">
            <button type="button" onClick={() => { setTab('events'); setExpanded(null); }} className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${tab === 'events' ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-white'}`}>Saved Events</button>
            <button type="button" onClick={() => { setTab('predictions'); setExpanded(null); }} className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${tab === 'predictions' ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-white'}`}>Predictions</button>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative min-w-0 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tab === 'events' ? 'Search event or currency...' : 'Search event, pair, model...'} className="min-h-[38px] w-full rounded-lg border border-slate-800 bg-[#0D1320] pl-9 pr-3 text-xs text-white outline-none focus:border-sky-500" />
            </div>
            <button type="button" onClick={tab === 'events' ? exportEvents : exportPredictions} disabled={tab === 'events' ? filteredEvents.length === 0 : filteredPredictions.length === 0} className="inline-flex min-h-[38px] items-center justify-center gap-2 rounded-lg border border-slate-800 bg-[#111726] px-3 text-xs font-medium text-slate-200 hover:border-slate-700 disabled:opacity-40">
              <Download className="h-3.5 w-3.5 text-sky-400" /> Export CSV
            </button>
          </div>
        </div>

        {error && <div role="alert" className="border-b border-rose-500/30 py-3 text-sm text-rose-300">{error}</div>}
        {loading ? <div className="py-12 text-center text-sm text-slate-500">Loading saved news data...</div> :
          tab === 'events' ? (
            <section aria-label="Saved calendar events" className="divide-y divide-slate-800/70">
              {filteredEvents.map(({ id, event_payload: event }) => (
                <button key={id} type="button" onClick={() => router.push(`/news/${encodeURIComponent(event.eventId)}`)} className="flex w-full items-center justify-between gap-4 py-4 text-left hover:bg-white/[0.02]">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-semibold text-white">{event.title}</span>
                      <span className="text-[10px] font-semibold text-sky-300">{event.currency}</span>
                      <span className="text-[10px] text-slate-500">{event.impact}</span>
                    </div>
                    <div className="mt-1 text-xs text-slate-500">{dateLabel(event.timestampUtcMs)} · Event ID {event.eventId} · Record {id}</div>
                    <div className="mt-1 text-[11px] text-slate-500">Actual: {event.actual || '—'} · Forecast: {event.forecast || '—'} · Previous: {event.previous || '—'}</div>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
                </button>
              ))}
              {filteredEvents.length === 0 && <p className="py-12 text-center text-sm text-slate-500">No saved events match this search.</p>}
            </section>
          ) : (
            <section aria-label="Saved event predictions" className="divide-y divide-slate-800/70">
              {filteredPredictions.map((record) => {
                const prediction = record.prediction || {};
                const evaluation = evaluations.find((item) => item.predictionId === record.id);
                const open = expanded === record.id;
                const signal = prediction.signal || 'OUTLOOK';
                const signalClass = signal === 'BUY' ? 'text-emerald-400' : signal === 'SELL' ? 'text-rose-400' : 'text-slate-300';
                return <div key={record.id} className="py-4">
                  <div className="flex items-start justify-between gap-3">
                    <button type="button" onClick={() => setExpanded(open ? null : record.id)} className="min-w-0 flex-1 text-left">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`text-sm font-bold ${signalClass}`}>{signal}</span>
                        <span className="text-sm font-semibold text-white">{prediction.selectedInstrument || '—'}</span>
                        <span className="text-[10px] text-slate-500">Version {record.version}</span>
                        {evaluation && <span className="text-[10px] text-sky-300">Evaluated</span>}
                      </div>
                      <div className="mt-1 truncate text-sm text-slate-300">{record.eventTitle}</div>
                      <div className="mt-1 text-[11px] text-slate-500">{dateLabel(record.generatedAt)} · {prediction.modelVersion || 'Model unavailable'} · Confidence {prediction.confidencePercent ?? '—'}%</div>
                    </button>
                    <button type="button" onClick={() => setExpanded(open ? null : record.id)} aria-label={open ? 'Collapse prediction' : 'Expand prediction'} className="rounded-md p-2 text-slate-500 hover:text-white"><ChevronRight className={`h-4 w-4 transition-transform ${open ? 'rotate-90' : ''}`} /></button>
                  </div>
                  {open && <div className="mt-4 space-y-3 border-l border-slate-700 pl-4">
                    <p className="text-sm leading-relaxed text-slate-300">{prediction.signalReason || prediction.outcome?.explanation || 'No explanation was saved.'}</p>
                    {prediction.confirmation && <div><p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Confirmation</p><p className="mt-1 text-xs text-slate-300">{prediction.confirmation}</p></div>}
                    {prediction.invalidation && <div><p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Invalidation</p><p className="mt-1 text-xs text-slate-300">{prediction.invalidation}</p></div>}
                    {evaluation && <div className="text-xs text-sky-300">Actual {evaluation.actual} · Forecast {evaluation.forecast} · Brier score {evaluation.brierScore.toFixed(4)}</div>}
                    <div className="flex flex-wrap gap-3 pt-1">
                      <Link href={`/news/${encodeURIComponent(record.eventId)}`} className="inline-flex items-center gap-1 text-xs font-medium text-sky-300 hover:text-sky-200">Open event <ExternalLink className="h-3 w-3" /></Link>
                      <button type="button" onClick={() => downloadCsv(`tracefx-prediction-${record.id}.csv`, [{...record, prediction: JSON.stringify(record.prediction), evidenceSnapshot: JSON.stringify(record.evidenceSnapshot)}])} className="text-xs font-medium text-slate-400 hover:text-white">Export record</button>
                    </div>
                  </div>}
                </div>;
              })}
              {filteredPredictions.length === 0 && <p className="py-12 text-center text-sm text-slate-500">No saved predictions match this search.</p>}
            </section>
          )
        }
        <div className="flex items-center justify-between border-t border-slate-800/70 pt-4">
          <span className="text-xs text-slate-500">Page {page} · Showing {tab === 'events' ? filteredEvents.length : filteredPredictions.length} of {tab === 'events' ? eventTotal : predictionTotal}</span>
          <div className="flex gap-2">
            <button type="button" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page === 1 || loading} className="min-h-[36px] rounded-lg border border-slate-800 px-3 text-xs text-slate-300 disabled:opacity-35">Previous</button>
            <button type="button" onClick={() => setPage((value) => value + 1)} disabled={loading || page * pageSize >= (tab === 'events' ? eventTotal : predictionTotal)} className="min-h-[36px] rounded-lg border border-slate-800 px-3 text-xs text-slate-300 disabled:opacity-35">Next</button>
          </div>
        </div>
        <p className="border-t border-slate-800/70 pt-3 text-[11px] text-slate-600">Prediction versions are historical records. Original forecasts and evaluation results are preserved rather than edited in place.</p>
      </main>
    </div>
  );
}
