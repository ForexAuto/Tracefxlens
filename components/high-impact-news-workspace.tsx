'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  RotateCcw,
  Search,
  X,
  AlertTriangle,
  ChevronRight,
  ChevronDown,
  CalendarDays,
} from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import {
  MacroCalendarEvent,
  NewsHorizon,
  formatDayHeadingInZone,
  formatEventDateKeyInZone,
  formatEventTimeInZone,
  formatRelativeCountdown,
  formatShortWeekdayDateInZone,
  resolveEffectiveTimezone,
} from '@/lib/macro-news';

interface CalendarApiResponse {
  events: MacroCalendarEvent[];
  engineMeta?: {
    primaryPackage: string;
    activeSource: string;
    fetchedAtIso: string;
    count: number;
  };
  error?: string;
}

function formatLiveCountdown(timestampUtcMs: number, nowMs: number, isAllDayOrTentative: boolean): string {
  if (isAllDayOrTentative) return 'All Day';
  const totalMinutes = Math.floor(Math.max(0, timestampUtcMs - nowMs) / 60_000);
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return 'Less than 1m';
}

function EventCountdown({
  timestampUtcMs,
  isAllDayOrTentative,
  hasActual,
}: {
  timestampUtcMs: number;
  isAllDayOrTentative: boolean;
  hasActual: boolean;
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const interval = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, []);

  if (hasActual) {
    return <span className="font-semibold text-emerald-400">RELEASED</span>;
  }

  if (isAllDayOrTentative) {
    return <span className="text-slate-300">ALL DAY</span>;
  }

  if (timestampUtcMs <= nowMs) {
    return <span className="font-semibold text-amber-300">RELEASING NOW</span>;
  }

  const countdown = formatLiveCountdown(timestampUtcMs, nowMs, false);
  const relative = formatRelativeCountdown(timestampUtcMs, nowMs, false);

  return (
    <span
      aria-label={`Time until release: ${countdown}`}
      className={relative.isImminent ? 'font-semibold text-amber-300' : 'font-semibold text-cyan-300'}
    >
      ${countdown}
    </span>
  );
}

function getHorizonBoundsInZone(
  horizon: NewsHorizon,
  nowMs: number,
  tzOption: string
): { startDateKey: string; endDateKey: string } {
  const zone = resolveEffectiveTimezone(tzOption);
  const dayMs = 86_400_000;

  if (horizon === 'today') {
    const k = formatEventDateKeyInZone(nowMs, zone);
    return { startDateKey: k, endDateKey: k };
  }

  if (horizon === 'tomorrow') {
    const k = formatEventDateKeyInZone(nowMs + dayMs, zone);
    return { startDateKey: k, endDateKey: k };
  }

  // Determine weekday index (0=Sun..6=Sat) in selected timezone
  const weekdayShort = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
  }).format(new Date(nowMs));
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const dow = map[weekdayShort] ?? new Date(nowMs).getDay();

  if (horizon === 'this_week') {
    const weekStartMs = nowMs - dow * dayMs;
    const weekEndMs = weekStartMs + 6 * dayMs;
    return {
      startDateKey: formatEventDateKeyInZone(weekStartMs, zone),
      endDateKey: formatEventDateKeyInZone(weekEndMs, zone),
    };
  }

  // next_week
  const nextWeekStartMs = nowMs + (7 - dow) * dayMs;
  const nextWeekEndMs = nextWeekStartMs + 6 * dayMs;
  return {
    startDateKey: formatEventDateKeyInZone(nextWeekStartMs, zone),
    endDateKey: formatEventDateKeyInZone(nextWeekEndMs, zone),
  };
}

export function HighImpactNewsWorkspace() {
  const [events, setEvents] = useState<MacroCalendarEvent[]>([]);
  const [isReady, setIsReady] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Calendar range and text search controls
  const [horizon, setHorizon] = useState<NewsHorizon>('this_week');
  const hasInitializedHorizon = useRef(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const timezone = 'LOCAL';

  const router = useRouter();
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Restore the user's date horizon before persisting subsequent changes.
  useEffect(() => {
    try {
      const savedHorizon = window.localStorage.getItem('tracefx.news.date-horizon.v1');
      if (
        savedHorizon === 'today' ||
        savedHorizon === 'tomorrow' ||
        savedHorizon === 'this_week' ||
        savedHorizon === 'next_week'
      ) {
        setHorizon(savedHorizon);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (!hasInitializedHorizon.current) {
      hasInitializedHorizon.current = true;
      return;
    }
    try {
      window.localStorage.setItem('tracefx.news.date-horizon.v1', horizon);
    } catch {}
  }, [horizon]);
  const hasRestoredScroll = useRef(false);
  const isNavigatingToDetail = useRef(false);


  const loadCalendar = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) {
      setIsRefreshing(true);
    }
    setError(null);

    try {
      const res = await fetch(
        `/api/news${forceRefresh ? '?refresh=1' : ''}`,
        { cache: 'no-store' }
      );
      const data = (await res.json()) as CalendarApiResponse;
      if (!res.ok || data.error) {
        throw new Error(
          data.error || 'Unable to load Forex Factory calendar events.'
        );
      }

      const rawFetched = Array.isArray(data.events) ? data.events : [];
      const seenIds = new Set<string>();
      const fetched = rawFetched.map((item, idx) => {
        let id = item.eventId || `ev_${idx}`;
        if (seenIds.has(id)) {
          id = `${id}_${idx}`;
        }
        seenIds.add(id);
        return id === item.eventId ? item : { ...item, eventId: id };
      });
      setEvents(fetched);
      setIsReady(true);
      try {
        window.sessionStorage.setItem('tracefx.news.events-cache.high-only.v1', JSON.stringify(fetched));
      } catch {}

    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Network error while fetching macroeconomic calendar.'
      );
      setIsReady(true);
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  // Keep release values current while the calendar is open. The background
  // database sync runs independently; this refresh updates the visible cards.
  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void loadCalendar(false);
    };
    const interval = window.setInterval(refreshWhenVisible, 120_000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [loadCalendar]);

  // Restore the last calendar snapshot and scroll position immediately, then
  // refresh quietly in the background so returning from event details feels instant.
  useEffect(() => {
    try {
      const cached = window.sessionStorage.getItem('tracefx.news.events-cache.high-only.v1');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) {
          setEvents(parsed as MacroCalendarEvent[]);
          setIsReady(true);
          setError(null);
        }
      }
    } catch {}

    // Disable browser/Next automatic scroll restoration; this page restores its
    // own position after the cached calendar has been committed to the DOM.
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
    void loadCalendar(false);

    // Keep page-wide calendar calculations fresh without rerendering the
    // entire workspace every second. Individual countdowns own their clock.
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);

    return () => {
      window.clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const saveScroll = () => {
      // Next.js scrolls the outgoing route to the top during navigation.
      // Do not let that transition overwrite the position captured on arrow tap.
      if (isNavigatingToDetail.current) return;
      try { window.sessionStorage.setItem('tracefx.news.scroll-y', String(window.scrollY)); } catch {}
    };
    window.addEventListener('scroll', saveScroll, { passive: true });
    window.addEventListener('pagehide', saveScroll);
    return () => {
      window.removeEventListener('scroll', saveScroll);
      window.removeEventListener('pagehide', saveScroll);
    };
  }, []);

  // Restore only after the cached/fetched event rows have rendered. Retry while
  // the document is still shorter than the saved position, since images/fonts
  // and responsive layout can increase the page height on the next frames.
  useEffect(() => {
    if (!isReady || hasRestoredScroll.current) return;
    hasRestoredScroll.current = true;

    let frame = 0;
    let cancelled = false;
    let rafId = 0;
    let attempts = 0;
    const savedScroll = Number(window.sessionStorage.getItem('tracefx.news.scroll-y') || 0);
    const restore = () => {
      if (cancelled) return;
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (maxScroll >= savedScroll || attempts >= 40) {
        window.scrollTo({ top: Math.min(savedScroll, maxScroll), left: 0, behavior: 'instant' as ScrollBehavior });
        return;
      }
      attempts += 1;
      rafId = window.requestAnimationFrame(restore);
    };
    rafId = window.requestAnimationFrame(restore);

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isReady, events.length]);

  const todayKey = useMemo(
    () => formatEventDateKeyInZone(nowMs, timezone),
    [nowMs, timezone]
  );

  const filteredEvents = useMemo(() => {
    const { startDateKey, endDateKey } = getHorizonBoundsInZone(
      horizon,
      nowMs,
      timezone
    );
    const q = searchQuery.trim().toLowerCase();

    return events.filter((ev) => {
      // Keep low-impact releases out of the calendar; all other tiers are shown.
      if (ev.impact === 'Low') return false;

      // 1. Horizon date range filter
      const evDateKey = formatEventDateKeyInZone(ev.timestampUtcMs, timezone);
      if (evDateKey < startDateKey || evDateKey > endDateKey) return false;

      // 2. Search query
      if (q) {
        const hay = `${ev.title} ${ev.currency} ${ev.countryName} ${ev.sourceAgency}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [
    events,
    horizon,
    nowMs,
    timezone,
    searchQuery,
  ]);

  const groupedDays = useMemo(() => {
    const groups: Array<{
      dateKey: string;
      heading: string;
      isToday: boolean;
      isUsdPinned?: boolean;
      showInlineDate?: boolean;
      items: MacroCalendarEvent[];
    }> = [];

    // Keep every upcoming release ahead of every released event. Within each
    // section, upcoming events are chronological and released events newest-first.
    const orderedEvents = [...filteredEvents].sort((a, b) => {
      const aReleased = Boolean(a.actual) || a.timestampUtcMs <= nowMs;
      const bReleased = Boolean(b.actual) || b.timestampUtcMs <= nowMs;
      if (aReleased !== bReleased) return Number(aReleased) - Number(bReleased);
      const timeOrder = aReleased
        ? b.timestampUtcMs - a.timestampUtcMs
        : a.timestampUtcMs - b.timestampUtcMs;
      return timeOrder || a.eventId.localeCompare(b.eventId);
    });

    const sourceForDayGroups = orderedEvents.filter(
      (ev) => !(ev.currency === 'USD' && ev.impact === 'High')
    );

    {
      const usdItems = orderedEvents.filter(
        (ev) => ev.currency === 'USD' && ev.impact === 'High'
      );
      if (usdItems.length > 0) {
        groups.push({
          dateKey: 'usd-priority-top',
          heading: 'USD · High-Impact Releases',
          isToday: false,
          isUsdPinned: true,
          showInlineDate: horizon === 'this_week' || horizon === 'next_week',
          items: usdItems,
        });
      }
    }

    for (const ev of sourceForDayGroups) {
      const dateKey = formatEventDateKeyInZone(ev.timestampUtcMs, timezone);
      let existing = groups.find((g) => g.dateKey === dateKey);
      if (!existing) {
        existing = {
          dateKey,
          heading: formatDayHeadingInZone(ev.timestampUtcMs, timezone),
          isToday: dateKey === todayKey,
          items: [],
        };
        groups.push(existing);
      }
      existing.items.push(ev);
    }

    return groups;
  }, [filteredEvents, horizon, timezone, todayKey, nowMs]);

  const handleSelectRow = (ev: MacroCalendarEvent) => {
    // Capture the position and freeze scroll persistence before Next.js starts
    // its automatic top-scroll for the outgoing route.
    isNavigatingToDetail.current = true;
    try {
      window.sessionStorage.setItem('tracefx.news.scroll-y', String(window.scrollY));
      window.sessionStorage.setItem(`tracefx.news.event:${ev.eventId}`, JSON.stringify(ev));
    } catch {}
    router.push(`/news/${encodeURIComponent(ev.eventId)}`);
  };

  const handleResetFilters = () => {
    setHorizon('this_week');
    setSearchQuery('');
  };

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100">
      <AppHeaderWithSidebar
        activeRoute="news"
        rightAction={
          <button
            type="button"
            onClick={() => router.push('/news-data')}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-800 bg-[#111726] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-700 hover:text-white whitespace-nowrap shrink-0"
          >
            <CalendarDays className="h-3.5 w-3.5 text-sky-400" />
            <span>News Data</span>
          </button>
        }
      />

      <main className="w-full px-4 py-6 sm:px-6 lg:px-8 space-y-6">

        {/* Page Heading */}
        <div>
          <h1 className="font-[family-name:var(--font-display)] text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight text-white [text-wrap:balance]">
            USD Macro News
          </h1>
        </div>

        {/* Calendar Range and Search */}
        <section
          aria-label="Calendar range and search"
          className="border-b border-slate-800/70 bg-transparent pb-4 space-y-3.5"
        >
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            {/* Search Input */}
            <div className="relative w-full md:w-64 shrink-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search CPI, NFP, FOMC, PMI..."
                aria-label="Search macroeconomic events"
                className="min-h-[36px] w-full rounded-lg border border-slate-800 bg-[#0D1320] pl-8 pr-8 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search query"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            {/* Mobile Date Horizon Dropdown (< sm) */}
            <div className="relative sm:hidden">
              <label htmlFor="news-horizon-mobile" className="sr-only">
                Date horizon
              </label>
              <select
                id="news-horizon-mobile"
                value={horizon}
                onChange={(e) => setHorizon(e.target.value as NewsHorizon)}
                className="min-h-[44px] w-full appearance-none rounded-xl border border-slate-800 bg-[#0D1320] pl-3.5 pr-9 py-2 text-xs font-semibold text-slate-100 focus:border-sky-500 focus:outline-none"
              >
                <option value="today">Today</option>
                <option value="tomorrow">Tomorrow</option>
                <option value="this_week">This Week</option>
                <option value="next_week">Next Week</option>
              </select>
              <ChevronDown
                aria-hidden="true"
                className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              />
            </div>

            {/* Desktop / Tablet Horizon Segmented Buttons (>= sm) */}
            <div
              role="group"
              aria-label="Date horizon"
              className="hidden sm:inline-flex items-center gap-1 self-start rounded-xl border border-slate-800 bg-[#0D1320] p-1"
            >
              {(
                [
                  { id: 'today', label: 'Today' },
                  { id: 'tomorrow', label: 'Tomorrow' },
                  { id: 'this_week', label: 'This Week' },
                  { id: 'next_week', label: 'Next Week' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setHorizon(tab.id)}
                  className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    horizon === tab.id
                      ? 'bg-sky-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

          </div>

        </section>

        {/* Main 12-Column Asymmetric Master-Detail Workspace */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
          {/* Left 7 Columns: Day-Grouped Chronological News Ledger */}
          <section
            aria-label="Economic calendar events"
            className="lg:col-span-8 space-y-4"
          >
            {!isReady ? null : error && events.length === 0 ? (
              <div
                role="alert"
                className="rounded-2xl border border-rose-500/30 bg-[#111726] p-6"
              >
                <div className="flex items-start gap-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-semibold text-white">
                      Unable to Load Economic Calendar
                    </h2>
                    <p className="mt-1 text-sm text-slate-400">{error}</p>
                    <button
                      type="button"
                      onClick={() => void loadCalendar(true)}
                      className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 whitespace-nowrap"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Retry Feed Sync</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : groupedDays.length === 0 ? (
              <div className="rounded-2xl border border-slate-800/90 bg-[#111726] p-8 text-center">
                <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold text-white">
                  No Releases Match Current Filter
                </h2>
                <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
                  No macroeconomic catalysts matched your selected horizon, impact tier, and currency combination. Expand to the full week or include Medium-impact releases.
                </p>
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="mt-4 inline-flex min-h-[40px] items-center justify-center rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 whitespace-nowrap"
                >
                  Show Full Week (High &amp; Medium)
                </button>
              </div>
            ) : (
              groupedDays.map((day) => (
                <div
                  key={day.dateKey}
                  className="overflow-hidden border-b border-slate-800/70 bg-transparent"
                >
                  {day.isUsdPinned ? (
                    <div className="flex justify-end px-0 py-1.5 text-xs">
                      <span className="font-[family-name:var(--font-mono)] text-[11px] text-slate-500 tabular-nums">
                        {day.items.length}{' '}
                        {day.items.length === 1 ? 'Event' : 'Events'}
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 border-b border-slate-800/70 bg-transparent px-0 py-2.5 text-xs">
                      <span className="font-semibold text-slate-200">
                        {day.heading}
                        {day.isToday && (
                          <span className="ml-2 font-semibold text-sky-400">Today</span>
                        )}
                      </span>
                      <span className="font-[family-name:var(--font-mono)] text-[11px] text-slate-500 tabular-nums">
                        {day.items.length}{' '}
                        {day.items.length === 1 ? 'Event' : 'Events'}
                      </span>
                    </div>
                  )}

                  {/* Chronological Event Rows */}
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {day.items.map((ev) => {
                      const formattedTime = formatEventTimeInZone(
                        ev.timestampUtcMs,
                        ev.isAllDayOrTentative,
                        ev.rawTimeLabel,
                        timezone
                      );
                      const inlineShortDate = day.showInlineDate
                        ? formatShortWeekdayDateInZone(ev.timestampUtcMs, timezone)
                        : formatShortWeekdayDateInZone(ev.timestampUtcMs, timezone);
                      const hasActual = Boolean(ev.actual && ev.actual.trim());
                      const isHighImpact = ev.impact === 'High';
                      const isMediumImpact = ev.impact === 'Medium';
                      return (
                        <article
                          key={ev.eventId}
                          className="group relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-800/90 bg-gradient-to-br from-[#111C30] via-[#0D1628] to-[#0A1120] text-left shadow-[0_12px_35px_rgba(0,0,0,0.18)] transition-all duration-200 hover:border-sky-500/40 hover:shadow-[0_14px_38px_rgba(2,132,199,0.10)]"
                        >
                          <div className={`absolute inset-y-0 left-0 w-1 ${isHighImpact ? 'bg-rose-500' : isMediumImpact ? 'bg-amber-400' : 'bg-slate-500'}`} />
                          <div className="relative p-4 sm:p-5">
                            <div className="flex items-center justify-between gap-3">
                              <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] ${isHighImpact ? 'border-rose-500/40 bg-rose-500/10 text-rose-300' : isMediumImpact ? 'border-amber-400/35 bg-amber-400/10 text-amber-200' : 'border-slate-600/50 bg-slate-700/20 text-slate-300'}`}>
                                <span className={`h-1.5 w-1.5 rounded-full ${isHighImpact ? 'bg-rose-400' : isMediumImpact ? 'bg-amber-300' : 'bg-slate-400'}`} />
                                {ev.impact === 'Holiday' ? 'Bank Holiday' : `${ev.impact} Impact`}
                              </span>
                              <span className="inline-flex items-center gap-2 rounded-full border border-slate-700/80 bg-slate-900/70 px-2.5 py-1 text-[10px] font-bold tracking-[0.12em] text-slate-200">
                                <span className="text-base leading-none">{ev.currency === 'USD' ? '🇺🇸' : '🌐'}</span>
                                {ev.currency}
                              </span>
                            </div>

                            <h3 className="mt-3 text-xl font-bold leading-tight tracking-tight text-white [text-wrap:balance] sm:text-[22px]">
                              {ev.title}
                            </h3>

                            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] font-medium text-slate-400 tabular-nums">
                              <span className="inline-flex items-center gap-1.5">
                                <CalendarDays className="h-3.5 w-3.5 text-sky-400" />
                                {inlineShortDate}
                              </span>
                              <span className="text-slate-700" aria-hidden="true">•</span>
                              <span className="inline-flex items-center gap-1.5">
                                <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
                                {formattedTime}
                              </span>
                            </div>

                            {ev.impact !== 'Holiday' ? (
                              <div className="mt-5 grid grid-cols-3 gap-2 sm:gap-2.5">
                                <div className="min-w-0 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.07] px-2.5 py-3 sm:px-3">
                                  <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-emerald-300/80 sm:text-[10px]">Actual</p>
                                  <p className={`mt-1 break-words font-[family-name:var(--font-mono)] text-base font-bold tabular-nums sm:text-lg ${hasActual ? 'text-emerald-300' : 'text-slate-500'}`}>
                                    {hasActual ? ev.actual : '—'}
                                  </p>
                                </div>
                                <div className="min-w-0 rounded-xl border border-sky-400/20 bg-sky-400/[0.06] px-2.5 py-3 sm:px-3">
                                  <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-sky-300/80 sm:text-[10px]">Forecast</p>
                                  <p className="mt-1 break-words font-[family-name:var(--font-mono)] text-base font-bold text-slate-100 tabular-nums sm:text-lg">
                                    {ev.forecast || '—'}
                                  </p>
                                </div>
                                <div className="min-w-0 rounded-xl border border-violet-400/20 bg-violet-400/[0.06] px-2.5 py-3 sm:px-3">
                                  <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-violet-300/80 sm:text-[10px]">Previous</p>
                                  <p className="mt-1 break-words font-[family-name:var(--font-mono)] text-base font-bold text-slate-100 tabular-nums sm:text-lg">
                                    {ev.previous || '—'}
                                  </p>
                                </div>
                              </div>
                            ) : (
                              <div className="mt-5 rounded-xl border border-slate-700/60 bg-slate-900/50 px-3 py-3 text-xs text-slate-400">
                                Bank holiday · No scheduled economic release figures
                              </div>
                            )}
                          </div>

                          <div className="mt-auto flex items-center justify-between gap-3 border-t border-slate-700/60 bg-slate-950/35 px-4 py-3 sm:px-5">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-cyan-400/25 bg-cyan-400/10 text-cyan-300">
                                <CalendarDays className="h-4 w-4" />
                              </span>
                              <div className="min-w-0">
                                <p className="text-[9px] font-semibold uppercase tracking-[0.16em] text-slate-500">
                                  {hasActual ? 'Release status' : 'Time to release'}
                                </p>
                                <p className="mt-0.5 truncate font-[family-name:var(--font-mono)] text-xs tabular-nums">
                                  <EventCountdown
                                    timestampUtcMs={ev.timestampUtcMs}
                                    isAllDayOrTentative={ev.isAllDayOrTentative}
                                    hasActual={hasActual}
                                  />
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleSelectRow(ev)}
                              aria-label={`View details for ${ev.title}`}
                              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-700/70 bg-slate-800/50 text-slate-400 transition-all hover:border-sky-400/40 hover:bg-sky-400/10 hover:text-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                            >
                              <ChevronRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </section>

        </div>
      </main>

    </div>
  );
}
