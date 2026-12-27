'use client';

import React, { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { NewsEventOverview } from '@/components/news-event-overview';
import type { EventAiMacroBrief, MacroCalendarEvent } from '@/lib/macro-news';

export function NewsEventDetailPage({ event }: { event: MacroCalendarEvent | null }) {
  const [brief, setBrief] = useState<EventAiMacroBrief | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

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
        {event ? (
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
        ) : (
          <div role="alert" className="max-w-2xl py-10">
            <AlertTriangle className="h-6 w-6 text-rose-400" />
            <h1 className="mt-3 text-lg font-semibold text-white">Event Details Unavailable</h1>
            <p className="mt-2 text-sm text-slate-400">This event could not be found. Return to the calendar and open the event again.</p>
          </div>
        )}
      </main>
    </div>
  );
}
