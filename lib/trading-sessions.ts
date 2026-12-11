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

interface SessionDefinition {
  id: SessionId;
  name: string;
  hubCode: string;
  timeZone: string;
  openMin: number;
  closeMin: number;
}

const SESSION_DEFINITIONS: SessionDefinition[] = [
  {
    id: 'sydney',
    name: 'Sydney Session',
    hubCode: 'SYD',
    timeZone: 'Australia/Sydney',
    openMin: 7 * 60, // 07:00 local Sydney
    closeMin: 16 * 60, // 16:00 local Sydney
  },
  {
    id: 'tokyo',
    name: 'Asian Session',
    hubCode: 'TYO',
    timeZone: 'Asia/Tokyo',
    openMin: 9 * 60, // 09:00 JST
    closeMin: 18 * 60, // 18:00 JST
  },
  {
    id: 'london',
    name: 'London Session',
    hubCode: 'LDN',
    timeZone: 'Europe/London',
    openMin: 8 * 60, // 08:00 GMT/BST
    closeMin: 17 * 60, // 17:00 GMT/BST
  },
  {
    id: 'new_york',
    name: 'New York Session',
    hubCode: 'NYC',
    timeZone: 'America/New_York',
    openMin: 8 * 60, // 08:00 EST/EDT
    closeMin: 17 * 60, // 17:00 EST/EDT
  },
];

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function getExchangeLocalParts(now: Date, timeZone: string): {
  weekday: number;
  minutesOfDay: number;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  let weekday = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    if (part.type === 'weekday') {
      weekday = WEEKDAY_MAP[part.value] ?? 1;
    } else if (part.type === 'hour') {
      hour = Number(part.value) % 24;
    } else if (part.type === 'minute') {
      minute = Number(part.value);
    } else if (part.type === 'second') {
      second = Number(part.value);
    }
  }

  return {
    weekday,
    minutesOfDay: hour * 60 + minute + second / 60,
  };
}


function isFxMarketOpen(now: Date): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const day = WEEKDAY_MAP[parts.find((p) => p.type === 'weekday')?.value || 'Mon'] ?? 1;
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  const mins = hour * 60 + minute;
  return day !== 6 && !(day === 5 && mins >= 17 * 60) && !(day === 0 && mins < 17 * 60);
}

function minutesUntilFxReopen(nowMs: number): number {
  const now = new Date(nowMs);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const day = WEEKDAY_MAP[parts.find((p) => p.type === 'weekday')?.value || 'Mon'] ?? 1;
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  const mins = hour * 60 + minute;
  let days = (7 - day) % 7;
  if (day === 0 && mins < 17 * 60) days = 0;
  else if (day === 5 && mins >= 17 * 60) days = 2;
  else if (day === 6) days = 1;
  else if (day === 0) days = 7;
  const targetDate = new Date(nowMs + days * 86400000);
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(targetDate);
  const val = (t: string) => Number(dateParts.find((p) => p.type === t)?.value);
  const midnight = Date.UTC(val('year'), val('month') - 1, val('day'));
  let target = midnight + 17 * 3600000;
  for (let i = 0; i < 2; i++) {
    const local = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(target));
    const h = Number(local.find((p) => p.type === 'hour')?.value || 0);
    const m = Number(local.find((p) => p.type === 'minute')?.value || 0);
    target += (17 * 60 - (h * 60 + m)) * 60000;
  }
  if (target <= nowMs) target += 7 * 86400000;
  return Math.max(1, (target - nowMs) / 60000);
}

function formatHourMinute(epochMs: number, clockZone: SessionClockZone): string {
  return new Intl.DateTimeFormat('en-GB', {
    ...(clockZone === 'UTC' ? { timeZone: 'UTC' } : {}),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(epochMs));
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

export function computeGlobalSessionSnapshot(
  nowMs: number,
  clockZone: SessionClockZone,
  selectedPair?: string
): GlobalSessionSnapshot {
  const now = new Date(nowMs);
  const isCryptoPair = Boolean(
    selectedPair &&
      /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE)\//i.test(selectedPair.trim())
  );

  const fxOpen = isFxMarketOpen(now);
  const fxReopenIn = fxOpen ? 0 : minutesUntilFxReopen(nowMs);

  const sessions: TradingSessionStatus[] = SESSION_DEFINITIONS.map((def) => {
    const { weekday, minutesOfDay } = getExchangeLocalParts(now, def.timeZone);
    const duration = def.closeMin - def.openMin;

    const isWeekday = weekday >= 1 && weekday <= 5;
    const isOpen =
      fxOpen && isWeekday && minutesOfDay >= def.openMin && minutesOfDay < def.closeMin;

    let elapsedPct = 0;
    let minutesRemaining = 0;
    let minutesUntilOpen = 0;
    let openEpochMs = nowMs;
    let closeEpochMs = nowMs + duration * 60_000;

    if (isOpen) {
      const elapsed = minutesOfDay - def.openMin;
      elapsedPct = Math.min(100, Math.max(0, (elapsed / duration) * 100));
      minutesRemaining = Math.max(0, def.closeMin - minutesOfDay);
      openEpochMs = nowMs - elapsed * 60_000;
      closeEpochMs = nowMs + minutesRemaining * 60_000;
    } else {
      if (isWeekday && minutesOfDay < def.openMin) {
        minutesUntilOpen = def.openMin - minutesOfDay;
      } else if (weekday >= 1 && weekday <= 4 && minutesOfDay >= def.closeMin) {
        minutesUntilOpen = 1440 - minutesOfDay + def.openMin;
      } else if (weekday === 5 && minutesOfDay >= def.closeMin) {
        minutesUntilOpen = 1440 - minutesOfDay + 2 * 1440 + def.openMin;
      } else if (weekday === 6) {
        minutesUntilOpen = 1440 - minutesOfDay + 1440 + def.openMin;
      } else {
        // Sunday (weekday === 0)
        minutesUntilOpen = 1440 - minutesOfDay + def.openMin;
      }

      minutesUntilOpen = Math.max(minutesUntilOpen, fxReopenIn);
      openEpochMs = nowMs + minutesUntilOpen * 60_000;
      closeEpochMs = openEpochMs + duration * 60_000;
    }

    const windowLabel = `${formatHourMinute(openEpochMs, clockZone)}–${formatHourMinute(
      closeEpochMs,
      clockZone
    )}`;

    return {
      id: def.id,
      name: def.name,
      hubCode: def.hubCode,
      timeZone: def.timeZone,
      isOpen,
      elapsedPct,
      minutesRemaining,
      minutesUntilOpen,
      windowLabel,
    };
  });

  const openSessions = sessions.filter((s) => s.isOpen);
  const nextOpening = [...sessions]
    .filter((s) => !s.isOpen)
    .sort((a, b) => a.minutesUntilOpen - b.minutesUntilOpen)[0];

  const zoneLabel = clockZone === 'UTC' ? 'UTC' : getLocalZoneShortName(now);
  const clockLabel = new Intl.DateTimeFormat('en-GB', {
    ...(clockZone === 'UTC' ? { timeZone: 'UTC' } : {}),
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(now);

  // Spot FX generally closes Friday 17:00 and reopens Sunday 17:00 New York time.
  if (!fxOpen) {
    const reopenIn = formatDurationCompact(minutesUntilFxReopen(nowMs));
    return {
      headline: isCryptoPair ? 'Crypto Active · FX Market Closed' : 'FX Market Closed',
      subheadline: isCryptoPair
        ? `${selectedPair} trades 24/7 · FX reopens Sunday 17:00 New York`
        : 'FX reopens Sunday 17:00 New York',
      stateKind: 'weekend',
      primaryCountdownLabel: `Reopens in ${reopenIn}`,
      clockLabel,
      zoneLabel,
      sessions,
    };
  }

  // Overlap of 2 active sessions
  if (openSessions.length >= 2) {
    const london = openSessions.find((s) => s.id === 'london');
    const newYork = openSessions.find((s) => s.id === 'new_york');
    const tokyo = openSessions.find((s) => s.id === 'tokyo');
    const pair = london && newYork ? [london, newYork] : tokyo && london ? [tokyo, london] : openSessions.slice(0, 2);
    const overlapRemaining = Math.min(...pair.map((s) => s.minutesRemaining));
    const headline = `${pair[0].name} + ${pair[1].name}`;
    const liquidityNote = 'Session overlap';

    return {
      headline,
      subheadline: `${liquidityNote} · Overlap ends in ${formatDurationCompact(
        overlapRemaining
      )}`,
      stateKind: 'overlap',
      primaryCountdownLabel: `Ends in ${formatDurationCompact(
        overlapRemaining
      )}`,
      clockLabel,
      zoneLabel,
      sessions,
    };
  }

  // No named session is currently inside its core trading window.
  if (openSessions.length === 0) {
    const untilNext = nextOpening?.minutesUntilOpen ?? 0;
    return {
      headline: 'FX Market Open · Between Sessions',
      subheadline: `${nextOpening?.name || 'Next session'} starts in ${formatDurationCompact(untilNext)}`,
      stateKind: 'rollover',
      primaryCountdownLabel: `Next in ${formatDurationCompact(untilNext)}`,
      clockLabel,
      zoneLabel,
      sessions,
    };
  }

  // Single active session
  const active = openSessions[0];
  const nextHint =
    nextOpening && nextOpening.minutesUntilOpen < active.minutesRemaining
      ? `${nextOpening.name} overlap in ${formatDurationCompact(
          nextOpening.minutesUntilOpen
        )}`
      : `Closes in ${formatDurationCompact(active.minutesRemaining)}`;

  return {
    headline: active.name,
    subheadline: nextHint,
    stateKind: 'active',
    primaryCountdownLabel: `Closes in ${formatDurationCompact(
      active.minutesRemaining
    )}`,
    clockLabel,
    zoneLabel,
    sessions,
  };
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
    const isOpen = Boolean(session.is_open);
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

  const activeOverlaps = data.overlaps.filter((overlap) => overlap.is_active);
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
