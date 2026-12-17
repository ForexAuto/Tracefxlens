'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Volume2 } from 'lucide-react';
import type { TradingSignalResponse } from '@/lib/trading-data';
import { loadVoiceBriefing, saveVoiceBriefing } from '@/lib/workspace-storage';

interface TraceFxVoiceProps {
  signal: TradingSignalResponse;
  autoPlay?: boolean;
  onAutoPlayHandled?: () => void;
}

function buildNarration(signal: TradingSignalResponse): string {
  const side = signal.signalType === 'BUY'
    ? 'Bullish setup. Buy.'
    : signal.signalType === 'SELL'
    ? 'Bearish setup. Sell.'
    : 'No trade recommendation. Hold.';
  const confidence = typeof signal.signalConfidence === 'number'
    ? `Confidence is ${signal.signalConfidence} percent.`
    : '';
  const rationale = (signal.technicalRationale || [])
    .slice(0, 3)
    .map((item) => String(item))
    .join('. ');
  const preferredTarget = signal.preferredTakeProfit
    ? `The AI recommended main target is take profit ${signal.preferredTakeProfit}. ${signal.preferredTakeProfitReason || ''}`
    : '';
  const crt = signal.crtContext
    ? `Top-down analysis. Macro timeframe ${signal.crtContext.macroTimeframe}, execution timeframe ${signal.crtContext.executionTimeframe}. Macro bias ${signal.crtContext.h1Bias}. CRT validity: ${signal.crtContext.h1CrtValid ? 'valid' : 'invalid'}.`
    : '';

  return [
    `TraceFX Lens analysis for ${signal.detectedPair}, on the ${signal.detectedTimeframe} timeframe.`,
    side,
    confidence,
    crt,
    `Execution plan. ${signal.executionCategory || signal.orderType || 'Market'} order. Current market price ${signal.currentMarketPrice}. Entry ${signal.entryPrice}. Stop loss ${signal.stopLoss}.`,
    `Take profit one ${signal.takeProfit1}. Take profit two ${signal.takeProfit2}. Take profit three ${signal.takeProfit3}.`,
    preferredTarget,
    `Risk to reward ratio ${signal.riskRewardRatio}.`,
    signal.entryTriggerNote ? `Entry trigger: ${signal.entryTriggerNote}.` : '',
    rationale ? `Technical reasoning. ${rationale}.` : '',
    signal.invalidationCondition ? `The setup is invalidated if ${signal.invalidationCondition}.` : '',
    'This is a technical chart assessment, not a guarantee of market direction. Confirm price action before execution.',
  ].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 3200);
}

export function TraceFxVoice({
  signal,
  autoPlay = false,
  onAutoPlayHandled,
}: TraceFxVoiceProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const [playing, setPlaying] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioUrlRef = useRef('');
  const mountedRef = useRef(false);
  const [briefingLoaded, setBriefingLoaded] = useState(false);
  const autoTriggeredRef = useRef(false);
  const requestIdRef = useRef(0);
  const narration = useMemo(() => buildNarration(signal), [signal]);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    void loadVoiceBriefing().then((saved) => {
      if (cancelled) return;
      if (saved?.status === 'ready' && saved.audio) {
        const binary = atob(saved.audio);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([bytes], { type: saved.mimeType || 'audio/wav' }));
        audioUrlRef.current = url;
        setAudioUrl(url);
      }
      setBriefingLoaded(true);
    }).catch(() => {
      if (!cancelled) setBriefingLoaded(true);
    });
    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
  }, []);

  const generateAndPlay = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setError('');
    setPlaybackBlocked(false);
    setLoading(true);
    setPlaying(false);
    await saveVoiceBriefing({ status: 'pending', narration });

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    audioUrlRef.current = '';
    setAudioUrl('');

    try {
      const response = await fetch('/api/voice/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: narration }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Voice generation failed.');
      if (requestId !== requestIdRef.current) return;

      const binary = atob(result.audio);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      await saveVoiceBriefing({
        status: 'ready',
        narration,
        audio: result.audio,
        mimeType: result.mimeType || 'audio/wav',
      });
      const url = URL.createObjectURL(
        new Blob([bytes], { type: result.mimeType || 'audio/wav' })
      );
      audioUrlRef.current = url;
      if (!mountedRef.current) return;
      setAudioUrl(url);

      if (audioRef.current) {
        audioRef.current.src = url;
        audioRef.current.load();
        try {
          await audioRef.current.play();
        } catch {
          setPlaybackBlocked(true);
          setError('Your browser blocked automatic audio. Tap Enable Voice to start this briefing. Future analyses will still attempt automatic playback.');
        }
      }
    } catch (err) {
      if (requestId === requestIdRef.current) {
        if (mountedRef.current) setError(err instanceof Error ? err.message : 'Voice generation failed.');
      }
    } finally {
      if (requestId === requestIdRef.current && mountedRef.current) setLoading(false);
    }
  }, [narration]);

  useEffect(() => {
    if (!audioUrl || !audioRef.current) return;
    if (audioRef.current.src !== audioUrl) {
      audioRef.current.src = audioUrl;
      audioRef.current.load();
    }
  }, [audioUrl]);

  const playReadyAudio = useCallback(async () => {
    if (!audioRef.current || !audioUrl) return;
    setError('');
    try {
      await audioRef.current.play();
      setPlaybackBlocked(false);
    } catch {
      setError('Audio playback is still blocked by your browser. Check this site’s sound/autoplay permission.');
    }
  }, [audioUrl]);

  useEffect(() => {
    if (!briefingLoaded) return;
    if (!autoPlay) {
      autoTriggeredRef.current = false;
      return;
    }
    if (autoTriggeredRef.current) return;
    autoTriggeredRef.current = true;
    onAutoPlayHandled?.();
    void generateAndPlay();
  }, [autoPlay, briefingLoaded, generateAndPlay, onAutoPlayHandled]);

  useEffect(() => () => {
    if (audioRef.current) audioRef.current.pause();
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
  }, []);

  return (
    <div className="flex min-h-[36px] flex-wrap items-center gap-2">
      <span className="inline-flex items-center gap-2 text-xs font-medium text-cyan-200">
        <Volume2 className="h-3.5 w-3.5" />
        TraceFX Voice
      </span>
      <span className="text-[10px] text-slate-500">
        {loading ? 'Preparing your briefing…' : playing ? 'Narrating analysis' : playbackBlocked ? 'Waiting for audio permission' : audioUrl ? 'Briefing ready' : 'Automatic narration'}
      </span>
      {loading && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-cyan-200/30 border-t-cyan-200" />}
      {audioUrl && !loading && (
        <button
          type="button"
          onClick={() => {
            if (playing && audioRef.current) {
              audioRef.current.pause();
            } else {
              void playReadyAudio();
            }
          }}
          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-cyan-400/25 bg-cyan-400/[0.06] px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition-colors hover:bg-cyan-400/[0.12]"
        >
          {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
          {playing ? 'Pause' : playbackBlocked ? 'Enable Voice' : 'Replay'}
        </button>
      )}
      <audio
        ref={audioRef}
        onEnded={() => setPlaying(false)}
        onPause={() => setPlaying(false)}
        onPlay={() => setPlaying(true)}
        onError={() => {
          if (audioUrlRef.current) setError('The generated audio could not be played by this browser.');
        }}
        className="hidden"
      />
      {error && <p role="alert" className="basis-full text-xs text-amber-300">{error}</p>}
    </div>
  );
}
