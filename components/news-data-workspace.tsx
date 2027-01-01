'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Download, Search, RefreshCw, CalendarDays, BrainCircuit, ExternalLink, Trash2, X } from 'lucide-react';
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
type NewsDataPayload = {
  events: SavedEvent[];
  predictions: PredictionRecord[];
  evaluations: Evaluation[];
  eventTotal: number;
  predictionTotal: number;
};

const NEWS_DATA_CACHE_TTL_MS = 2 * 60 * 1000;
const NEWS_DATA_CACHE_MAX_ENTRIES = 20;
const newsDataCache = new Map<string, { data: NewsDataPayload; fetchedAt: number }>();
const newsDataRequests = new Map<string, Promise<NewsDataPayload>>();

function newsDataCacheKey(page: number, pageSize: number, query: string) {
  return [page, pageSize, query.trim().toLowerCase()].join(':');
}

function invalidateNewsDataCache() {
  newsDataCache.clear();
}

function dateLabel(value: string | number) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function formatModelDisplayName(value: unknown) {
  const raw = String(value || '').trim();
  if (!raw) return 'MODEL UNAVAILABLE';
  const withoutProvider = raw.replace(/^(?:XKIRO|OPENAI|GEMINI|CLOUDFLARE|CLOUDFLARE WORKERS AI)\s*[:/|·-]\s*/i, '');
  const normalized = withoutProvider
    .replace(/\bSINGLE\s+INSTRUMENT\b/gi, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\bqwen\s*3[.]?8\s*max\b/i, 'QWEN 3.8 MAX')
    .replace(/\bqwen3[.]8\s*max\b/i, 'QWEN 3.8 MAX')
    .replace(/\bgpt\s*6[.]?3\s*astra\b/i, 'GPT 6.3 ASTRA')
    .replace(/\bgpt\s*6[.]?1\s*sol\b/i, 'GPT 6.1 SOL')
    .replace(/\bgemini\s*2[.]?5\s*flash\b/i, 'GEMINI 2.5 FLASH')
    .replace(/[|:/·-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.toUpperCase();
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
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const requestSequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activePredictionId, setActivePredictionId] = useState<string | null>(null);
  const [activeSavedEventId, setActiveSavedEventId] = useState<string | null>(null);
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [pendingDeleteIds, setPendingDeleteIds] = useState<string[] | null>(null);

  const applyPayload = useCallback((data: NewsDataPayload) => {
    setEvents(data.events);
    setPredictions(data.predictions);
    setEvaluations(data.evaluations);
    setEventTotal(data.eventTotal);
    setPredictionTotal(data.predictionTotal);
  }, []);

  const load = useCallback(async (forceRefresh = false) => {
    const key = newsDataCacheKey(page, pageSize, debouncedQuery);
    const cached = newsDataCache.get(key);
    const hasCachedData = Boolean(cached);
    const isFresh = Boolean(cached && Date.now() - cached.fetchedAt < NEWS_DATA_CACHE_TTL_MS);
    const sequence = ++requestSequence.current;

    setError('');
    if (cached) {
      applyPayload(cached.data);
      setLoading(false);
      if (isFresh && !forceRefresh) return;
    } else {
      setLoading(true);
    }

    let request = newsDataRequests.get(key);
    try {
      if (forceRefresh || !request) {
        const params = new URLSearchParams({ page: String(page), limit: String(pageSize), q: debouncedQuery });
        request = (async () => {
          const response = await fetch('/api/news/data?' + params.toString(), { cache: 'no-store' });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || 'Unable to load saved News Data.');
          return {
            events: Array.isArray(data.events) ? data.events : [],
            predictions: Array.isArray(data.predictions) ? data.predictions : [],
            evaluations: Array.isArray(data.evaluations) ? data.evaluations : [],
            eventTotal: Number(data.eventTotal || 0),
            predictionTotal: Number(data.predictionTotal || 0),
          } as NewsDataPayload;
        })();
        newsDataRequests.set(key, request);
      }
      const data = await request;
      // A forced refresh may replace an older in-flight request for this key.
      // Only the request currently registered for the key may update the cache.
      if (newsDataRequests.get(key) === request) {
        newsDataCache.set(key, { data, fetchedAt: Date.now() });
      }
      while (newsDataCache.size > NEWS_DATA_CACHE_MAX_ENTRIES) {
        const oldestKey = newsDataCache.keys().next().value;
        if (!oldestKey) break;
        newsDataCache.delete(oldestKey);
      }
      if (requestSequence.current === sequence) applyPayload(data);
    } catch (err) {
      if (requestSequence.current === sequence && !hasCachedData) {
        setError(err instanceof Error ? err.message : 'Unable to load News Data.');
      }
    } finally {
      if (newsDataRequests.get(key) === request) newsDataRequests.delete(key);
      if (requestSequence.current === sequence) setLoading(false);
    }
  }, [page, pageSize, debouncedQuery, applyPayload]);

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedQuery(query.trim()), 350);
    return () => window.clearTimeout(timeout);
  }, [query]);

  useEffect(() => { void load(); }, [load]);

  const filteredEvents = useMemo(() => events, [events]);
  const filteredPredictions = useMemo(() => predictions, [predictions]);

  const visibleIds = tab === 'events' ? filteredEvents.map((item) => String(item.id)) : filteredPredictions.map((item) => item.id);
  const toggleSelected = (id: string) => setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  const toggleAllVisible = () => setSelected(visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id)) ? [] : visibleIds);
  const deleteRecords = (ids: string[]) => {
    if (!ids.length || deleting) return;
    setPendingDeleteIds(ids);
  };
  const confirmDeleteRecords = async () => {
    if (!pendingDeleteIds?.length || deleting) return;
    const ids = pendingDeleteIds;
    setDeleting(true); setError('');
    try {
      const response = await fetch('/api/news/data/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: tab === 'events' ? 'event' : 'prediction', ids }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to delete selected records.');
      setPendingDeleteIds(null); setSelected([]); setIsSelectionMode(false); setActivePredictionId(null); invalidateNewsDataCache(); await load(true);
    } catch (err) { setPendingDeleteIds(null); setError(err instanceof Error ? err.message : 'Unable to delete selected records.'); }
    finally { setDeleting(false); }
  };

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
      <AppHeaderWithSidebar activeRoute="news" />
      <main className={`w-full space-y-6 px-4 py-6 sm:px-6 lg:px-8 ${isSelectionMode ? 'pb-32' : ''}`}>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="mt-1 font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl [text-wrap:balance]">News Data</h1>
          </div>
          <button type="button" onClick={() => void load(true)} disabled={loading} className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-800 bg-[#111726] px-3 py-2 text-xs font-medium text-slate-200 hover:border-slate-700 disabled:opacity-50">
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
            <button type="button" onClick={() => { setTab('events'); setActivePredictionId(null); setSelected([]); }} className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${tab === 'events' ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-white'}`}>Saved Events</button>
            <button type="button" onClick={() => { setTab('predictions'); setActivePredictionId(null); setSelected([]); }} className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${tab === 'predictions' ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-white'}`}>Predictions</button>
          </div>
          <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row">
            <div className="relative min-w-0 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder={tab === 'events' ? 'Search event or currency...' : 'Search event, pair, model...'} className="min-h-[38px] w-full rounded-lg border border-slate-800 bg-[#0D1320] pl-9 pr-3 text-xs text-white outline-none focus:border-sky-500" />
            </div>
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <button type="button" onClick={() => { setIsSelectionMode((value) => !value); setSelected([]); }} className={`inline-flex min-h-[36px] min-w-0 flex-1 items-center justify-center whitespace-nowrap rounded-lg border px-2.5 text-[11px] font-semibold sm:min-h-[38px] sm:flex-none sm:px-3 sm:text-xs ${isSelectionMode ? 'border-sky-500/50 bg-sky-500/10 text-sky-300' : 'border-slate-800 bg-[#111726] text-slate-200 hover:border-slate-700'}`}>{isSelectionMode ? 'Cancel selection' : 'Select'}</button>
              <button type="button" onClick={tab === 'events' ? exportEvents : exportPredictions} disabled={tab === 'events' ? filteredEvents.length === 0 : filteredPredictions.length === 0} className="inline-flex min-h-[36px] min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-800 bg-[#111726] px-2.5 text-[11px] font-medium text-slate-200 hover:border-slate-700 disabled:opacity-40 sm:min-h-[38px] sm:flex-none sm:gap-2 sm:px-3 sm:text-xs">
                <Download className="h-3.5 w-3.5 shrink-0 text-sky-400" /> Export CSV
              </button>
            </div>
          </div>
        </div>


        {error && <div role="alert" className="border-b border-rose-500/30 py-3 text-sm text-rose-300">{error}</div>}
        {loading ? <div className="py-12 text-center text-sm text-slate-500">Loading saved news data...</div> :
          tab === 'events' ? (
            <section aria-label="Saved calendar events" className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {filteredEvents.map(({ id, event_payload: event }) => (
                <article key={id} className="group min-w-0 rounded-xl border border-slate-800/80 bg-[#0D1320]/75 p-3.5 transition-colors hover:border-slate-700 sm:p-4">
                  <div className="flex min-w-0 items-start gap-3">
                    {isSelectionMode && <input aria-label="Select event" type="checkbox" checked={selected.includes(String(id))} onChange={() => toggleSelected(String(id))} className="mt-1 h-4 w-4 shrink-0 accent-sky-400" />}
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
                        <button type="button" onClick={() => { setActiveSavedEventId(String(id)); router.push('/news/' + encodeURIComponent(event.eventId)); }} className={`min-w-0 flex-1 -mx-1 rounded-md px-1 py-0.5 break-words text-left text-sm font-semibold leading-snug transition-colors active:bg-sky-500/20 active:text-sky-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 ${activeSavedEventId === String(id) ? 'bg-sky-500/15 text-sky-200' : 'text-white hover:text-sky-300'}`}>{event.title}</button>
                        <span className="shrink-0 rounded-md bg-sky-500/10 px-2 py-1 text-[10px] font-semibold text-sky-300">{event.currency}</span>
                        <span className={`shrink-0 rounded-md px-2 py-1 text-[10px] font-semibold ${String(event.impact).toLowerCase() === 'high' ? 'border border-rose-500/30 bg-rose-500/15 text-rose-300' : 'bg-slate-800/70 text-slate-400'}`}>{event.impact}</span>
                      </div>
                      <div className="mt-3 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-[11px] text-slate-400">
                        <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5 shrink-0 text-sky-400/80" />{dateLabel(event.timestampUtcMs)}</span>
                        <span className="text-slate-700" aria-hidden="true">·</span>
                        <span className="tabular-nums text-slate-500">Event ID {event.eventId}</span>
                      </div>
                      <div className="mt-3 grid grid-cols-[repeat(3,minmax(0,1fr))] items-center gap-2 rounded-lg bg-[#090F1A]/80 py-2.5 pl-2.5">
                        <div className="min-w-0"><p className="text-[9px] font-semibold uppercase tracking-wider text-slate-500">Actual</p><p className="mt-1 truncate text-xs font-medium tabular-nums text-slate-200">{event.actual || '—'}</p></div>
                        <div className="min-w-0 border-l border-slate-800 pl-2"><p className="text-[9px] font-semibold uppercase tracking-wider text-slate-500">Forecast</p><p className="mt-1 truncate text-xs font-medium tabular-nums text-slate-200">{event.forecast || '—'}</p></div>
                        <div className="min-w-0 border-l border-slate-800 pl-2"><p className="text-[9px] font-semibold uppercase tracking-wider text-slate-500">Previous</p><p className="mt-1 truncate text-xs font-medium tabular-nums text-slate-200">{event.previous || '—'}</p></div>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-center gap-3">
                      {!isSelectionMode && <button type="button" onClick={() => deleteRecords([String(id)])} disabled={deleting} aria-label="Delete saved event" className="rounded-lg bg-rose-500/10 p-2 text-rose-300 transition-colors hover:bg-rose-500/20 hover:text-rose-200 disabled:opacity-40"><Trash2 className="h-4 w-4" /></button>}
                      
                    </div>
                  </div>
                </article>
              ))}
              {filteredEvents.length === 0 && <p className="py-12 text-center text-sm text-slate-500 lg:col-span-2">No saved events match this search.</p>}
            </section>
          ) : (
            <section aria-label="Saved event predictions" className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {filteredPredictions.map((record) => {
                const prediction = record.prediction || {};
                const evaluation = evaluations.find((item) => item.predictionId === record.id);
                
                const signal = String(prediction.signal || 'OUTLOOK').toUpperCase();
                const signalClass = signal === 'BUY' ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25' : signal === 'SELL' ? 'text-rose-300 bg-rose-500/10 border-rose-500/25' : 'text-slate-300 bg-slate-500/10 border-slate-500/25';
                const confidence = prediction.confidencePercent;
                const modelName = formatModelDisplayName(prediction.modelVersion || record.prediction?.modelVersion);
                return (
                  <article key={record.id} className="min-w-0 rounded-xl border border-slate-800/90 bg-[#0D1320]/80 p-3.5 transition-colors hover:border-slate-700 sm:p-4">
                    <div className="flex min-w-0 items-start gap-3">
                      {isSelectionMode && <input aria-label="Select prediction" type="checkbox" checked={selected.includes(record.id)} onChange={() => toggleSelected(record.id)} className="mt-1 h-4 w-4 shrink-0 accent-sky-400" />}
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className={`inline-flex min-h-7 items-center rounded-md border px-2.5 text-[11px] font-bold tracking-wide ${signalClass}`}>{signal.replace('_', ' ')}</span>
                          <span className="text-sm font-bold text-white">{prediction.selectedInstrument || '—'}</span>
                          <span className="rounded-md bg-slate-800/70 px-2 py-1 text-[10px] font-semibold text-slate-400">V{record.version}</span>
                          {evaluation && <span className="rounded-md bg-sky-500/10 px-2 py-1 text-[9px] font-semibold uppercase tracking-wide text-sky-300">Evaluated</span>}
                        </div>
                        <button type="button" onClick={() => setActivePredictionId(record.id)} className={`mt-3 -mx-2 block w-full rounded-md px-2 py-1.5 break-words text-left text-sm font-semibold leading-snug transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 ${activePredictionId === record.id ? 'bg-sky-500/15 text-sky-200' : 'text-slate-100 hover:bg-sky-500/10 hover:text-sky-200'}`}>{record.eventTitle || 'Untitled event'}</button>
                        <div className="mt-1.5 text-[11px] text-slate-500">{dateLabel(record.eventTimestamp || record.generatedAt)}</div>
                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                          <div className="min-w-0 rounded-lg bg-[#090F1A] px-3 py-2.5">
                            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Model</p>
                            <p className="mt-1 break-words text-[11px] font-bold leading-snug text-sky-300">{modelName}</p>
                          </div>
                          <div className="rounded-lg bg-[#090F1A] px-3 py-2.5">
                            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Confidence</p>
                            <p className="mt-1 text-base font-bold tabular-nums text-sky-300">{confidence ?? '—'}{confidence != null ? '%' : ''}</p>
                          </div>
                          <div className="col-span-2 rounded-lg bg-[#090F1A] px-3 py-2.5 sm:col-span-1">
                            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Generated</p>
                            <p className="mt-1 text-[11px] font-semibold text-slate-200">{dateLabel(record.generatedAt)}</p>
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-center gap-2">
                        {!isSelectionMode && <button type="button" onClick={() => deleteRecords([record.id])} disabled={deleting} aria-label="Delete prediction" className="rounded-lg bg-rose-500/10 p-2 text-rose-300 transition-colors hover:bg-rose-500/20 hover:text-rose-200 disabled:opacity-40"><Trash2 className="h-4 w-4" /></button>}

                      </div>
                    </div>

                  </article>
                );
              })}
              {filteredPredictions.length === 0 && <p className="py-12 text-center text-sm text-slate-500 lg:col-span-2">No saved predictions match this search.</p>}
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
      </main>
      {activePredictionId && (() => {
        const record = filteredPredictions.find((item) => item.id === activePredictionId);
        if (!record) return null;
        const prediction = record.prediction || {};
        const evaluation = evaluations.find((item) => item.predictionId === record.id);
        return (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm" onMouseDown={(event) => { if (event.target === event.currentTarget) setActivePredictionId(null); }}>
            <section role="dialog" aria-modal="true" aria-labelledby="prediction-rationale-title" className="w-full max-w-2xl max-h-[88dvh] overflow-y-auto rounded-2xl border border-slate-700/80 bg-[#0D1422] shadow-2xl">
              <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-slate-800 bg-[#0D1422]/95 px-4 py-4 backdrop-blur sm:px-5">
                <div className="min-w-0"><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-sky-400">Prediction rationale</p><h2 id="prediction-rationale-title" className="mt-1 break-words text-base font-semibold leading-snug text-white">{record.eventTitle || 'Untitled event'}</h2><p className="mt-1 text-[11px] text-slate-500">{prediction.selectedInstrument || '—'} · {dateLabel(record.generatedAt)}</p></div>
                <button type="button" onClick={() => setActivePredictionId(null)} aria-label="Close rationale" className="shrink-0 rounded-lg bg-slate-800/70 p-2 text-slate-300 transition-colors hover:bg-slate-700 hover:text-white"><X className="h-4 w-4" /></button>
              </div>
              <div className="space-y-3 p-4 sm:p-5">
                <div className="rounded-xl bg-[#090F1A] p-3.5"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Signal rationale</p><p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-200">{prediction.signalReason || prediction.outcome?.explanation || 'No explanation was saved.'}</p></div>
                {prediction.confirmation && <div className="rounded-xl bg-[#090F1A] p-3.5"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Confirmation</p><p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-200">{prediction.confirmation}</p></div>}
                {prediction.invalidation && <div className="rounded-xl bg-[#090F1A] p-3.5"><p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Invalidation</p><p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-200">{prediction.invalidation}</p></div>}
                {evaluation && <div className="grid grid-cols-2 gap-2 sm:grid-cols-3"><div className="rounded-lg bg-sky-500/10 p-3"><p className="text-[9px] font-bold uppercase tracking-wider text-sky-300/70">Actual</p><p className="mt-1 text-sm font-bold text-sky-200">{evaluation.actual}</p></div><div className="rounded-lg bg-sky-500/10 p-3"><p className="text-[9px] font-bold uppercase tracking-wider text-sky-300/70">Forecast</p><p className="mt-1 text-sm font-bold text-sky-200">{evaluation.forecast}</p></div><div className="col-span-2 rounded-lg bg-sky-500/10 p-3 sm:col-span-1"><p className="text-[9px] font-bold uppercase tracking-wider text-sky-300/70">Brier score</p><p className="mt-1 text-sm font-bold tabular-nums text-sky-200">{evaluation.brierScore.toFixed(4)}</p></div></div>}
                <div className="flex flex-wrap items-center gap-4 pt-1"><Link href={`/news/${encodeURIComponent(record.eventId)}`} className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 hover:text-sky-200">Open event <ExternalLink className="h-3 w-3" /></Link><button type="button" onClick={() => downloadCsv(`tracefx-prediction-${record.id}.csv`, [{...record, prediction: JSON.stringify(record.prediction), evidenceSnapshot: JSON.stringify(record.evidenceSnapshot)}])} className="text-xs font-medium text-slate-400 hover:text-white">Export record</button></div>
              </div>
            </section>
          </div>
        );
      })()}
      {isSelectionMode && visibleIds.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-700/80 bg-[#0B111D]/95 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] shadow-[0_-12px_32px_rgba(0,0,0,0.35)] backdrop-blur-xl">
          <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3">
            <div className="flex shrink-0 items-center gap-2">
              <button type="button" onClick={() => { setIsSelectionMode(false); setSelected([]); }} className="min-h-[42px] rounded-xl border border-slate-700 bg-[#111827] px-3 text-xs font-semibold text-slate-300 transition-colors hover:border-slate-600 hover:text-white">Cancel</button>
              <button type="button" onClick={toggleAllVisible} className="min-h-[42px] rounded-xl border border-slate-700 bg-[#111827] px-3 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-600">{selected.length === visibleIds.length ? 'Deselect all' : 'Select all'}</button>
              <button type="button" disabled={selected.length === 0 || deleting} onClick={() => deleteRecords(selected)} className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 text-xs font-semibold text-rose-300 transition-colors hover:bg-rose-500/15 disabled:cursor-not-allowed disabled:opacity-40"><Trash2 className="h-3.5 w-3.5" /> Delete ({selected.length})</button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDeleteIds)}
        title={pendingDeleteIds?.length === 1 ? (tab === 'events' ? 'Delete saved event?' : 'Delete prediction?') : 'Delete selected records?'}
        description={pendingDeleteIds ? `Permanently delete ${pendingDeleteIds.length} selected ${tab === 'events' ? 'event' : 'prediction'} ${pendingDeleteIds.length === 1 ? 'record' : 'records'} from News Data? ${tab === 'events' ? 'Linked predictions and evaluations will also be deleted. ' : 'Associated evaluation records will also be deleted. '}This cannot be undone.` : ''}
        confirmLabel={deleting ? 'Deleting…' : pendingDeleteIds?.length === 1 ? 'Delete record' : 'Delete selected'}
        cancelLabel="Keep records"
        variant="danger"
        isLoading={deleting}
        onCancel={() => !deleting && setPendingDeleteIds(null)}
        onConfirm={confirmDeleteRecords}
      />
      <ConfirmDialog
        open={Boolean(error)}
        title="Unable to complete action"
        description={error}
        confirmLabel="Okay"
        showCancel={false}
        onConfirm={() => setError('')}
        onCancel={() => setError('')}
      />

    </div>
  );
}
