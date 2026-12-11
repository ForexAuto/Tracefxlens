'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  buildFxMacroDataSessionSnapshot,
  FxMacroDataSessionResponse,
} from '@/lib/trading-sessions';

interface TradingSessionHeaderProps {
  selectedPair: string;
}

export function TradingSessionHeader({
  selectedPair,
}: TradingSessionHeaderProps) {
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [sessionData, setSessionData] = useState<FxMacroDataSessionResponse | null>(null);
  const [sessionDataAt, setSessionDataAt] = useState<number | null>(null);
  const [sessionUnavailable, setSessionUnavailable] = useState(false);

  useEffect(() => {
    const bootTimer = window.setTimeout(() => {
      setNowMs(Date.now());
    }, 0);

    const refreshSessions = async () => {
      try {
        const response = await fetch('/api/market-sessions', { cache: 'no-store' });
        if (!response.ok) throw new Error('Session provider unavailable');
        const data = (await response.json()) as FxMacroDataSessionResponse;
        setSessionData(data);
        setSessionDataAt(data.now_unix * 1000);
        setSessionUnavailable(false);
      } catch {
        setSessionData(null);
        setSessionDataAt(null);
        setSessionUnavailable(true);
      }
    };
    void refreshSessions();
    const sessionRefresh = window.setInterval(() => { void refreshSessions(); }, 900_000);
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);

    return () => {
      window.clearTimeout(bootTimer);
      window.clearInterval(interval);
      window.clearInterval(sessionRefresh);
    };
  }, []);

  const snapshot = useMemo(() => {
    if (nowMs === null) return null;
    if (sessionData && sessionDataAt !== null) {
      return buildFxMacroDataSessionSnapshot(sessionData, nowMs, sessionDataAt, 'LOCAL', selectedPair);
    }
    return null;
  }, [nowMs, selectedPair, sessionData, sessionDataAt]);

  const headlineColor =
    snapshot?.stateKind === 'overlap'
      ? 'text-emerald-400'
      : snapshot?.stateKind === 'active'
      ? 'text-sky-400'
      : snapshot?.stateKind === 'weekend'
      ? 'text-amber-300'
      : 'text-slate-200';



  return (
    <div className="mb-4 sm:mb-7 flex flex-col gap-2.5 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <p className="text-xs font-medium text-slate-400">
          Forex · Commodities · Crypto
        </p>
        <h1 className="mt-0.5 font-[family-name:var(--font-display)] text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight text-white [text-wrap:balance]">
          Smart Chart Analysis
        </h1>
      </div>

      {/* Compact At-a-Glance Active Session Readout (Zero Extra Card Footprint) */}
      <div className="flex flex-col gap-0.5 lg:items-end">
        {snapshot ? (
          <>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 lg:justify-end">
              <span className="text-xs font-medium text-slate-400">
                Session
              </span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span
                className={`font-[family-name:var(--font-display)] text-sm sm:text-base font-bold tracking-tight ${headlineColor}`}
              >
                {snapshot.headline}
              </span>
            </div>


          </>
        ) : sessionUnavailable ? (
          <div role="status" className="text-xs font-medium text-amber-300">FXMacroData session data unavailable</div>
        ) : (
          <div className="h-9 w-56 animate-pulse rounded-lg bg-[#111726]" />
        )}
      </div>
    </div>
  );
}
