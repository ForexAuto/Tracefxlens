'use client';

import React, { useEffect, useState } from 'react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { NewsEventOverview } from '@/components/news-event-overview';
import type { MacroCalendarEvent } from '@/lib/macro-news';

export function NewsEventDetailPage({ event }: { event: MacroCalendarEvent | null }) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100">
      <AppHeaderWithSidebar activeRoute="news" />
      <main className="w-full px-4 py-5 sm:px-6 lg:px-8">
        {event && (
          <NewsEventOverview
            event={event}
            timezone="LOCAL"
            nowMs={nowMs}
            fullBleed
          />
        )}
      </main>
    </div>
  );
}
