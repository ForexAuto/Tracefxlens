'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Volume2 } from 'lucide-react';
import type { TradingSignalResponse } from '@/lib/trading-data';

interface TraceFxVoiceProps {
  signal: TradingSignalResponse;
}

function buildNarration(signal: TradingSignalResponse): string {
  const side = signal.signalType === 'BUY' ? 'Bullish setup. Buy.' : signal.signalType === 'SELL' ? 'Bearish setup. Sell.' : 'No trade recommendation. Hold.';
  const confidence = typeof signal.signalConfidence === 'number' ? `Confidence is ${signal.signalConfidence} percent.` : '';
  const rationale = (signal.technicalRationale || []).slice(0, 3).map((item) => String(item)).join('. ');
  const preferredTarget = signal.preferredTakeProfit
    ? `The AI recommended main target is take profit ${signal.preferredTakeProfit}. ${signal.preferredTakeProfitReason || ''}`
    : '';
  const crt = signal.crtContext
    ? `Top-down analysis. Macro timeframe ${signal.crtContext.macroTimeframe}, execution timeframe ${signal.crtContext.executionTimeframe}. Macro bias ${signal.crtContext.h1Bias}. CRT validity: ${signal.crtContext.h1CrtValid ? 'valid' : 'invalid'}.`
    : '';
  return [
    `TraceFX Lens analysis for ${signal.detectedPair}, on the ${signal.detectedTimeframe} timeframe.`,
    side, confidence, crt,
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

export function TraceFxVoice({ signal }: TraceFxVoiceProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const narration = useMemo(() => buildNarration(signal), [signal]);

  useEffect(() => () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  const generateAndPlay = async () => {
    setError('');
    if (audioUrl && audioRef.current) {
      if (playing) {
        audioRef.current.pause();
        setPlaying(false);
      } else {
        try { await audioRef.current.play(); setPlaying(true); }
        catch { setError('Audio playback was blocked by the browser. Tap play again.'); }
      }
      return;
    }
    setLoading(true);
    try {
      const response = await fetch('/api/voice/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: narration }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Voice generation failed.');
      const binary = atob(result.audio);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: result.mimeType || 'audio/wav' }));
      setAudioUrl(url);
      window.setTimeout(() => {
        if (audioRef.current) void audioRef.current.play().then(() => setPlaying(true)).catch(() => setError('Audio is ready. Tap play to listen.'));
      }, 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Voice generation failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mt-3 border-t border-white/[0.06] pt-3">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void generateAndPlay()}
          disabled={loading}
          className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-cyan-400/30 bg-cyan-400/[0.08] px-3 py-2 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-400/[0.14] disabled:cursor-wait disabled:opacity-60"
        >
          {loading ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-cyan-200/30 border-t-cyan-200" /> : playing ? <Pause className="h-3.5 w-3.5" /> : audioUrl ? <Play className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          {loading ? 'Preparing voice...' : playing ? 'Pause briefing' : audioUrl ? 'Play briefing' : 'Listen to AI analysis'}
        </button>
        <span className="text-[10px] text-slate-500">TraceFX Voice · Gemini TTS</span>
        <audio
          ref={audioRef}
          src={audioUrl || undefined}
          onEnded={() => setPlaying(false)}
          onPause={() => setPlaying(false)}
          onPlay={() => setPlaying(true)}
          className="hidden"
        />
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-amber-300">{error}</p>}
    </div>
  );
}
