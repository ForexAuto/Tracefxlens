'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, AlertTriangle, RotateCcw } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { NewsEventOverview } from '@/components/news-event-overview';
import type { EventAiMacroBrief, MacroCalendarEvent } from '@/lib/macro-news';

export function NewsEventDetailPage({ eventId }: { eventId: string }) {
  const [event, setEvent] = useState<MacroCalendarEvent | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [brief, setBrief] = useState<EventAiMacroBrief | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadEvent = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/news/events/${encodeURIComponent(eventId)}`, { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok || !payload.event) throw new Error(payload.error || 'Unable to load this event.');
      setEvent(payload.event as MacroCalendarEvent);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load this event.');
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => { void loadEvent(); }, [loadEvent]);

  const refreshBrief = async (selectedEvent: MacroCalendarEvent) => {
    const storedModel = window.localStorage.getItem('tracefxlens.active-analysis-model');
    const selectedModel = storedModel === 'PR' ? 'GS' : storedModel === 'GA' || storedModel === 'GS' ? storedModel : 'FB';
    setBriefLoading(true);
    setBriefError(null);
    try {
      const response = await fetch('/api/news/brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: selectedEvent, forceRefresh: true, selectedModel }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.brief) throw new Error(payload.error || 'Unable to generate the macro brief.');
      setBrief(payload.brief as EventAiMacroBrief);
    } catch (err) {
      setBriefError(err instanceof Error ? err.message : 'Unable to generate the macro brief.');
    } finally {
      setBriefLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100">
      <AppHeaderWithSidebar activeRoute="news" />
      <main className="w-full px-4 py-5 sm:px-6 lg:px-8">
        <Link href="/news" className="mb-5 inline-flex min-h-10 items-center gap-2 text-sm font-medium text-slate-400 transition-colors hover:text-white">
          <ArrowLeft className="h-4 w-4" />
          USD Macro News
        </Link>

        {loading ? (
          <div className="space-y-4 py-8" aria-busy="true">
            <div className="h-3 w-28 animate-pulse rounded bg-slate-800" />
            <div className="h-9 w-2/3 animate-pulse rounded bg-slate-800" />
            <div className="h-28 animate-pulse rounded bg-slate-800/70" />
            <div className="h-44 animate-pulse rounded bg-slate-800/70" />
          </div>
        ) : error ? (
          <div role="alert" className="max-w-2xl py-10">
            <AlertTriangle className="h-6 w-6 text-rose-400" />
            <h1 className="mt-3 text-lg font-semibold text-white">Event Details Unavailable</h1>
            <p className="mt-2 text-sm text-slate-400">{error}</p>
            <button type="button" onClick={() => void loadEvent()} className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-lg bg-sky-500 px-4 text-sm font-semibold text-slate-950 hover:bg-sky-400">
              <RotateCcw className="h-4 w-4" /> Retry
            </button>
          </div>
        ) : event ? (
          <div className="max-w-5xl">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-sky-400">USD Macro News · Event Details</div>
                <h1 className="mt-1 text-2xl font-bold tracking-tight text-white sm:text-3xl">{event.title}</h1>
              </div>
              <div className="font-mono text-xs text-slate-500">EVENT ID · {event.eventId}</div>
            </div>
            <div className="divide-y divide-slate-800/70">
              <NewsEventOverview
                event={event}
                timezone="LOCAL"
                nowMs={nowMs}
                aiBrief={brief}
                isBriefLoading={briefLoading}
                onRefreshBrief={(selectedEvent) => void refreshBrief(selectedEvent)}
                briefError={briefError}
                fullBleed
              />
            </div>
          </div>
        ) : null}
      </main>
    </div>
  );
}
