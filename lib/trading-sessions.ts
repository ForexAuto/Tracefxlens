export type SessionClockZone = 'LOCAL' | 'UTC';

export type SessionId = 'sydney' | 'tokyo' | 'london' | 'new_york';

export interface TradingSessionStatus {
  id: SessionId;
  name: string;
  hubCode: string;
  timeZone: string;
  isOpen: boolean;
  elapsedPct: number;
  minutesRemaining: number;
  minutesUntilOpen: number;
  windowLabel: string;
}

export interface GlobalSessionSnapshot {
  headline: string;
  subheadline: string;
  stateKind: 'overlap' | 'active' | 'weekend' | 'rollover';
  primaryCountdownLabel: string;
  clockLabel: string;
  zoneLabel: string;
  sessions: TradingSessionStatus[];
}

function getLocalZoneShortName(now: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZoneName: 'short',
    }).formatToParts(now);
    const tzPart = parts.find((p) => p.type === 'timeZoneName');
    return tzPart?.value || 'Local';
  } catch {
    return 'Local';
  }
}

export function formatDurationCompact(totalMinutes: number): string {
  const safe = Math.max(1, Math.round(totalMinutes));
  const days = Math.floor(safe / 1440);
  const hours = Math.floor((safe % 1440) / 60);
  const mins = safe % 60;

  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  return `${mins}m`;
}

export interface FxMacroDataSessionResponse {
  now_utc: string;
  now_unix: number;
  is_market_day: boolean;
  sessions: Array<{
    name: string;
    display_name: string;
    timezone: string;
    open_utc: string;
    close_utc: string;
    is_open: boolean;
    seconds_to_open?: number;
    seconds_to_close?: number;
  }>;
  overlaps: Array<{
    name: string;
    sessions: string[];
    description?: string;
    priority?: string;
    start_utc: string;
    end_utc: string;
    is_active: boolean;
    seconds_to_start?: number;
    seconds_to_end?: number;
  }>;
}


function getTimeZoneOffsetMinutes(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
    Number(values.second)
  );
  return Math.round((asUtc - date.getTime()) / 60_000);
}

function getEastAfricaDateParts(nowMs: number) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Kampala',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(nowMs));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(values.weekday);
  return { weekday, minuteOfDay: Number(values.hour) * 60 + Number(values.minute) };
}

/**
 * Live session schedule expressed in Uganda local time (EAT, UTC+3).
 * London and New York use their actual IANA daylight-saving transitions.
 * Sydney and Tokyo follow the fixed 05:00–14:00 windows supplied by the user.
 */
export function buildHardcodedUgandaSessionSnapshot(nowMs: number, selectedPair?: string): GlobalSessionSnapshot {
  const now = new Date(nowMs);
  const { weekday, minuteOfDay } = getEastAfricaDateParts(nowMs);
  const londonDst = getTimeZoneOffsetMinutes(now, 'Europe/London') > 0;
  const newYorkDst = getTimeZoneOffsetMinutes(now, 'America/New_York') > -300;
  const summerSchedule = newYorkDst;

  const windows = [
    { id: 'sydney' as const, name: 'Sydney Session', hubCode: 'SYD', open: 5 * 60, close: 14 * 60 },
    { id: 'tokyo' as const, name: 'Asian Session', hubCode: 'TYO', open: 5 * 60, close: 14 * 60 },
    { id: 'london' as const, name: 'London Session', hubCode: 'LDN', open: (londonDst ? 10 : 11) * 60, close: (londonDst ? 19 : 20) * 60 },
    { id: 'new_york' as const, name: 'New York Session', hubCode: 'NYC', open: (newYorkDst ? 15 : 16) * 60, close: (newYorkDst ? 24 : 25) * 60 },
  ];

  const isCryptoPair = Boolean(selectedPair && /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE)\\//i.test(selectedPair.trim()));
  const isWeekday = weekday >= 1 && weekday <= 5;
  const saturdayClose = summerSchedule ? 0 : 60;
  const isSaturdayBeforeClose = weekday === 6 && minuteOfDay < saturdayClose;
  const isMarketOpen = isWeekday || isSaturdayBeforeClose;
  const sessions: TradingSessionStatus[] = windows.map((window) => {
    const isSaturdayNewYorkTail = window.id === 'new_york' && isSaturdayBeforeClose && saturdayClose > 0;
    const sessionMinute = isSaturdayNewYorkTail ? 1440 + minuteOfDay : minuteOfDay;
    const isOpen = isMarketOpen
      && ((weekday >= 1 && weekday <= 5 && minuteOfDay >= window.open && minuteOfDay < window.close)
        || (isSaturdayNewYorkTail && sessionMinute < window.close));
    const duration = window.close - window.open;
    const elapsed = Math.max(0, Math.min(duration, sessionMinute - window.open));
    return {
      id: window.id,
      name: window.name,
      hubCode: window.hubCode,
      timeZone: 'Africa/Kampala',
      isOpen,
      elapsedPct: isOpen ? (elapsed / duration) * 100 : 0,
      minutesRemaining: isOpen ? window.close - sessionMinute : 0,
      minutesUntilOpen: 0,
      windowLabel: `${String(Math.floor(window.open / 60) % 24).padStart(2, '0')}:${String(window.open % 60).padStart(2, '0')}–${String(Math.floor(window.close / 60) % 24).padStart(2, '0')}:${String(window.close % 60).padStart(2, '0')}`,
    };
  });

  if (!isMarketOpen) {
    return {
      headline: isCryptoPair ? 'Crypto Active · FX Market Closed' : 'FX Market Closed',
      subheadline: isCryptoPair ? `${selectedPair} trades 24/7 · FX market closed` : 'FX market closed for the weekend',
      stateKind: 'weekend',
      primaryCountdownLabel: 'Market closed',
      clockLabel: '',
      zoneLabel: 'EAT',
      sessions,
    };
  }

  const london = windows.find((window) => window.id === 'london')!;
  const newYork = windows.find((window) => window.id === 'new_york')!;
  const overlapStart = Math.max(london.open, newYork.open);
  const overlapEnd = Math.min(london.close, newYork.close);
  if (isWeekday && minuteOfDay >= overlapStart && minuteOfDay < overlapEnd) {
    return {
      headline: 'London–New York Overlap',
      subheadline: 'Major market overlap',
      stateKind: 'overlap',
      primaryCountdownLabel: '',
      clockLabel: '',
      zoneLabel: 'EAT',
      sessions,
    };
  }

  const active = sessions.find((session) => session.isOpen);
  if (active) {
    return {
      headline: active.name,
      subheadline: '',
      stateKind: 'active',
      primaryCountdownLabel: '',
      clockLabel: '',
      zoneLabel: 'EAT',
      sessions,
    };
  }

  return {
    headline: 'FX Market Open · Between Sessions',
    subheadline: '',
    stateKind: 'rollover',
    primaryCountdownLabel: '',
    clockLabel: '',
    zoneLabel: 'EAT',
    sessions,
  };
}

export function buildFxMacroDataSessionSnapshot(
  data: FxMacroDataSessionResponse,
  nowMs: number,
  fetchedAtMs: number,
  clockZone: SessionClockZone,
  selectedPair?: string
): GlobalSessionSnapshot {
  const elapsedSeconds = Math.max(0, (nowMs - fetchedAtMs) / 1000);
  const isCryptoPair = Boolean(selectedPair && /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE)\//i.test(selectedPair.trim()));
  const formatTime = (value: string) => {
    const date = new Date(value);
    return new Intl.DateTimeFormat('en-GB', {
      ...(clockZone === 'UTC' ? { timeZone: 'UTC' } : {}),
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(date);
  };
  const sessions: TradingSessionStatus[] = data.sessions.map((session) => {
    const openMs = Date.parse(session.open_utc);
    const closeMs = Date.parse(session.close_utc);
    const isOpen = session.is_open === true;
    const secondsRemaining = isOpen
      ? Math.max(0, (session.seconds_to_close ?? (closeMs - data.now_unix * 1000) / 1000) - elapsedSeconds)
      : Math.max(0, (session.seconds_to_open ?? (openMs - data.now_unix * 1000) / 1000) - elapsedSeconds);
    const duration = Math.max(1, closeMs - openMs);
    const elapsed = Math.min(duration, Math.max(0, nowMs - (fetchedAtMs + (data.now_unix * 1000 - openMs))));
    return {
      id: session.name.toLowerCase().replace(/[^a-z]+/g, '_') as SessionId,
      name: session.name === 'Tokyo' ? 'Asian Session' : `${session.name} Session`,
      hubCode: session.name === 'Sydney' ? 'SYD' : session.name === 'Tokyo' ? 'TYO' : session.name === 'London' ? 'LDN' : 'NYC',
      timeZone: session.timezone,
      isOpen,
      elapsedPct: isOpen ? Math.min(100, Math.max(0, (elapsed / duration) * 100)) : 0,
      minutesRemaining: isOpen ? secondsRemaining / 60 : 0,
      minutesUntilOpen: isOpen ? 0 : secondsRemaining / 60,
      windowLabel: `${formatTime(session.open_utc)}–${formatTime(session.close_utc)}`,
    };
  });

  const activeOverlaps = data.overlaps.filter((overlap) => overlap.is_active === true);
  const activeSessions = sessions.filter((session) => session.isOpen);
  const zoneLabel = clockZone === 'UTC' ? 'UTC' : getLocalZoneShortName(new Date(nowMs));
  const clockLabel = new Intl.DateTimeFormat('en-GB', {
    ...(clockZone === 'UTC' ? { timeZone: 'UTC' } : {}),
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(new Date(nowMs));



  if (!data.is_market_day) {
    return {
      headline: isCryptoPair ? 'Crypto Active · FX Market Closed' : 'FX Market Closed',
      subheadline: isCryptoPair ? `${selectedPair} trades 24/7 · FX market closed` : 'FX market closed for the weekend or holiday',
      stateKind: 'weekend',
      primaryCountdownLabel: 'Market closed',
      clockLabel, zoneLabel, sessions,
    };
  }

  if (activeOverlaps.length) {
    const overlap = [...activeOverlaps].sort((a, b) => (a.priority || '').localeCompare(b.priority || ''))[0];
    const seconds = Math.max(0, (overlap.seconds_to_end ?? (Date.parse(overlap.end_utc) - data.now_unix * 1000) / 1000) - elapsedSeconds);
    return {
      headline: overlap.name,
      subheadline: `${overlap.description || 'Session overlap'} · Overlap ends in ${formatDurationCompact(seconds / 60)}`,
      stateKind: 'overlap',
      primaryCountdownLabel: `Ends in ${formatDurationCompact(seconds / 60)}`,
      clockLabel, zoneLabel, sessions,
    };
  }

  if (!activeSessions.length) {
    const next = [...sessions].filter((session) => !session.isOpen).sort((a, b) => a.minutesUntilOpen - b.minutesUntilOpen)[0];
    return {
      headline: 'FX Market Open · Between Sessions',
      subheadline: `${next?.name || 'Next session'} starts in ${formatDurationCompact(next?.minutesUntilOpen || 0)}`,
      stateKind: 'rollover',
      primaryCountdownLabel: `Next in ${formatDurationCompact(next?.minutesUntilOpen || 0)}`,
      clockLabel, zoneLabel, sessions,
    };
  }

  const active = activeSessions[0];
  return {
    headline: active.name,
    subheadline: `Closes in ${formatDurationCompact(active.minutesRemaining)}`,
    stateKind: 'active',
    primaryCountdownLabel: `Closes in ${formatDurationCompact(active.minutesRemaining)}`,
    clockLabel, zoneLabel, sessions,
  };
}
