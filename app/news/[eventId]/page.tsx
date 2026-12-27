'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { NewsEventDetailPage } from '@/components/news-event-detail-page';
import type { MacroCalendarEvent } from '@/lib/macro-news';

export default function NewsEventPage() {
  const params = useParams<{ eventId: string }>();
  const eventId = params.eventId;
  const [event, setEvent] = useState<MacroCalendarEvent | null>(() => {
    try {
      const cached = window.sessionStorage.getItem(`tracefx.news.event:${eventId}`);
      return cached ? JSON.parse(cached) as MacroCalendarEvent : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (event) return;
    let cancelled = false;
    fetch(`/api/news/events/${encodeURIComponent(eventId)}`, { cache: 'no-store' })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok || !payload.event) throw new Error(payload.error || 'Unable to load event.');
        return payload.event as MacroCalendarEvent;
      })
      .then((loadedEvent) => {
        if (cancelled) return;
        setEvent(loadedEvent);
        try {
          window.sessionStorage.setItem(`tracefx.news.event:${eventId}`, JSON.stringify(loadedEvent));
        } catch {}
      })
      .catch(() => {
        // The detail view owns the unavailable state when no cached or fetched event exists.
      });
    return () => { cancelled = true; };
  }, [eventId, event]);

  return <NewsEventDetailPage event={event} />;
}
