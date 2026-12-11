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

  const sessions: TradingSessionStatus[] = SESSION_DEFINITIONS.map((def) => {
    const { weekday, minutesOfDay } = getExchangeLocalParts(now, def.timeZone);
    const duration = def.closeMin - def.openMin;

    const isWeekday = weekday >= 1 && weekday <= 5;
    const isOpen =
      isFxMarketOpen(now) && isWeekday && minutesOfDay >= def.openMin && minutesOfDay < def.closeMin;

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

  const fxOpen = isFxMarketOpen(now);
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
    if (true) {
      return {
        headline: isCryptoPair
          ? 'Crypto Active · FX Market Closed'
          : 'FX Market Closed',
        subheadline: isCryptoPair
          ? `${selectedPair} trades 24/7 · FX reopens Sunday 17:00 New York`
          : 'FX reopens Sunday 17:00 New York',
        stateKind: 'weekend',
        primaryCountdownLabel: `FX reopens in ${formatDurationCompact(minutesUntilFxReopen(nowMs))}`,
        clockLabel,
        zoneLabel,
        sessions,
      };
    }

    return {
      headline: 'Interbank Daily Rollover',
      subheadline: `Low liquidity spread window · ${nextOpening.name} opens in ${formatDurationCompact(
        nextOpening.minutesUntilOpen
      )}`,
      stateKind: 'rollover',
      primaryCountdownLabel: `${nextOpening.name} in ${formatDurationCompact(
        nextOpening.minutesUntilOpen
      )}`,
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

    const isLondonNy =
      openSessions.some((s) => s.id === 'london') &&
      openSessions.some((s) => s.id === 'new_york');
    const isTokyoLondon =
      openSessions.some((s) => s.id === 'tokyo') &&
      openSessions.some((s) => s.id === 'london');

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

  // Single active session
  const active = openSessions[0];
  const sessionNote = active.name;

  const nextHint =
    nextOpening && nextOpening.minutesUntilOpen < active.minutesRemaining
      ? `${nextOpening.name} overlap in ${formatDurationCompact(
          nextOpening.minutesUntilOpen
        )}`
      : `Closes in ${formatDurationCompact(active.minutesRemaining)}`;

  return {
    headline: active.name,
    subheadline: `${sessionNote} · ${nextHint}`,
    stateKind: 'active',
    primaryCountdownLabel: `Closes in ${formatDurationCompact(
      active.minutesRemaining
    )}`,
    clockLabel,
    zoneLabel,
    sessions,
  };
}
