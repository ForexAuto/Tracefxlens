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
    const isOpen = Number.isFinite(openMs) && Number.isFinite(closeMs) && nowMs >= openMs && nowMs < closeMs;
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

  const activeOverlaps = data.overlaps.filter((overlap) => {
    const startMs = Date.parse(overlap.start_utc);
    const endMs = Date.parse(overlap.end_utc);
    return Number.isFinite(startMs) && Number.isFinite(endMs) && nowMs >= startMs && nowMs < endMs;
  });
  const activeSessions = sessions.filter((session) => session.isOpen);
  const zoneLabel = clockZone === 'UTC' ? 'UTC' : getLocalZoneShortName(new Date(nowMs));
  const clockLabel = new Intl.DateTimeFormat('en-GB', {
    ...(clockZone === 'UTC' ? { timeZone: 'UTC' } : {}),
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(new Date(nowMs));

  const utcDay = new Date(nowMs).getUTCDay();
  const isUtcWeekend = utcDay === 0 || utcDay === 6;
  const allSessionWindowsEnded = data.sessions.length > 0 && data.sessions.every((session) => {
    const closeMs = Date.parse(session.close_utc);
    return Number.isFinite(closeMs) && nowMs >= closeMs;
  });

  if (!data.is_market_day || isUtcWeekend || allSessionWindowsEnded) {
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
