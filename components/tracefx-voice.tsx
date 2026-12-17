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
    .slice(0, 2)
    .map((item) => String(item).trim().replace(/[.!?]+$/g, ''))
    .join('. ');
  const preferredTarget = signal.preferredTakeProfit
    ? `The preferred main target is ${signal.preferredTakeProfit}. ${signal.preferredTakeProfitReason || ''}`
    : '';
  const crt = signal.crtContext
    ? `Top-down analysis. Macro timeframe ${signal.crtContext.macroTimeframe}, execution timeframe ${signal.crtContext.executionTimeframe}. Macro bias ${signal.crtContext.h1Bias}. CRT validity: ${signal.crtContext.h1CrtValid ? 'valid' : 'invalid'}.`
    : '';

  return [
    `TraceFX Lens. ${signal.detectedPair}, ${signal.detectedTimeframe} chart.`,
    side,
    confidence,
    crt,
    `Here is the execution plan. ${signal.executionCategory || signal.orderType || 'Market'} order. Market price: ${signal.currentMarketPrice}. Entry: ${signal.entryPrice}. Stop loss: ${signal.stopLoss}.`,
    `Profit targets: ${signal.takeProfit1}, ${signal.takeProfit2}, and ${signal.takeProfit3}.`,
    preferredTarget,
    `Risk to reward: ${signal.riskRewardRatio}.`,
    signal.entryTriggerNote ? `Wait for this entry confirmation: ${signal.entryTriggerNote}.` : '',
    rationale ? `The reasoning is as follows. ${rationale}.` : '',
    signal.invalidationCondition ? `The setup is invalid if ${signal.invalidationCondition}.` : '',
    'That is the briefing. Stay disciplined, and confirm the price action before execution.',
  ].filter(Boolean).join(' ').replace(/\\s+/g, ' ').slice(0, 2800);
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function makeWav(pcmChunks: Uint8Array[]): Uint8Array {
  const dataLength = pcmChunks.reduce((total, chunk) => total + chunk.length, 0);
  const wav = new Uint8Array(44 + dataLength);
  const view = new DataView(wav.buffer);
  const writeText = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) wav[offset + i] = value.charCodeAt(i);
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, dataLength, true);
  let offset = 44;
  for (const chunk of pcmChunks) {
    wav.set(chunk, offset);
    offset += chunk.length;
  }
  return wav;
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
  const [streamingAudioAvailable, setStreamingAudioAvailable] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [briefingLoaded, setBriefingLoaded] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioUrlRef = useRef('');
  const mountedRef = useRef(false);
  const autoTriggeredRef = useRef(false);
  const requestIdRef = useRef(0);
  const audioContextRef = useRef<AudioContext | null>(null);
  const nextAudioTimeRef = useRef(0);
  const streamPlaybackFailedRef = useRef(false);
  const streamFinishedRef = useRef(false);
  const userPausedRef = useRef(false);
  const activeSourcesRef = useRef(0);
  const pendingPcmChunksRef = useRef<Uint8Array[]>([]);
  const pendingPcmBytesRef = useRef(0);
  const streamStartedRef = useRef(false);
  const pcmCarryByteRef = useRef<number | null>(null);
  const narration = useMemo(() => buildNarration(signal), [signal]);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    void loadVoiceBriefing().then((saved) => {
      if (cancelled) return;
      if (saved?.status === 'ready' && saved.audio) {
        const bytes = decodeBase64(saved.audio);
        const url = URL.createObjectURL(new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: saved.mimeType || 'audio/wav' }));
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

  const schedulePcmChunk = useCallback(async (pcm: Uint8Array, forceFlush = false) => {
    if (streamPlaybackFailedRef.current) return;
    try {
      let context = audioContextRef.current;
      if (!context) {
        context = new AudioContext();
        audioContextRef.current = context;
        await context.resume();
        nextAudioTimeRef.current = context.currentTime;
      } else if (context.state !== 'running' && !userPausedRef.current) {
        await context.resume();
      }

      if (pcm.length > 0 || pcmCarryByteRef.current !== null) {
        let incoming = pcm;
        if (pcmCarryByteRef.current !== null) {
          incoming = new Uint8Array(pcm.length + 1);
          incoming[0] = pcmCarryByteRef.current;
          incoming.set(pcm, 1);
          pcmCarryByteRef.current = null;
        }
        const usableLength = incoming.length - (incoming.length % 2);
        if (usableLength > 0) {
          const aligned = incoming.subarray(0, usableLength);
          pendingPcmChunksRef.current.push(aligned);
          pendingPcmBytesRef.current += aligned.length;
        }
        if (usableLength < incoming.length) {
          pcmCarryByteRef.current = incoming[incoming.length - 1];
        }
      }
      if (forceFlush) pcmCarryByteRef.current = null;

      const queuedSeconds = pendingPcmBytesRef.current / 48000;
      const underrun = streamStartedRef.current
        && nextAudioTimeRef.current <= context.currentTime + 0.18;
      if (!forceFlush && !streamStartedRef.current && queuedSeconds < 1.25) return;
      if (!forceFlush && underrun && queuedSeconds < 0.9) return;
      if (pendingPcmBytesRef.current < 2) return;

      if (!streamStartedRef.current || underrun) {
        nextAudioTimeRef.current = context.currentTime + 0.12;
        streamStartedRef.current = true;
      }

      const combined = new Uint8Array(pendingPcmBytesRef.current);
      let offset = 0;
      for (const chunk of pendingPcmChunksRef.current) {
        combined.set(chunk, offset);
        offset += chunk.length;
      }
      pendingPcmChunksRef.current = [];
      pendingPcmBytesRef.current = 0;

      const samples = new Float32Array(combined.length / 2);
      const view = new DataView(combined.buffer, combined.byteOffset, combined.byteLength);
      for (let i = 0; i < samples.length; i++) {
        samples[i] = view.getInt16(i * 2, true) / 32768;
      }
      const buffer = context.createBuffer(1, samples.length, 24000);
      buffer.copyToChannel(samples, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      activeSourcesRef.current += 1;
      source.onended = () => {
        activeSourcesRef.current = Math.max(0, activeSourcesRef.current - 1);
        if (streamFinishedRef.current && activeSourcesRef.current === 0 && pendingPcmBytesRef.current === 0 && mountedRef.current) {
          setPlaying(false);
          setStreamingAudioAvailable(false);
        }
      };
      const startAt = Math.max(nextAudioTimeRef.current, context.currentTime + 0.015);
      source.start(startAt);
      nextAudioTimeRef.current = startAt + buffer.duration;
      if (mountedRef.current) {
        setStreamingAudioAvailable(true);
        if (!userPausedRef.current) setPlaying(true);
      }
    } catch {
      streamPlaybackFailedRef.current = true;
      if (mountedRef.current) setPlaybackBlocked(true);
    }
  }, []);

  const generateAndPlay = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setError('');
    setPlaybackBlocked(false);
    setLoading(true);
    setPlaying(false);
    setStreamingAudioAvailable(false);
    streamPlaybackFailedRef.current = false;
    streamFinishedRef.current = false;
    userPausedRef.current = false;
    activeSourcesRef.current = 0;
    pendingPcmChunksRef.current = [];
    pendingPcmBytesRef.current = 0;
    streamStartedRef.current = false;
    pcmCarryByteRef.current = null;
    nextAudioTimeRef.current = 0;
    void saveVoiceBriefing({ status: 'pending', narration });

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    audioUrlRef.current = '';
    setAudioUrl('');

    const pcmChunks: Uint8Array[] = [];
    const decoder = new TextDecoder();
    let pending = '';

    try {
      const response = await fetch('/api/voice/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: narration }),
      });
      if (!response.ok || !response.body) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || 'Voice generation failed.');
      }

      const reader = response.body.getReader();
      const processLine = async (line: string) => {
        if (!line.trim()) return;
        const item = JSON.parse(line) as { audio?: string; done?: boolean; error?: string };
        if (item.error) throw new Error(item.error);
        if (item.audio) {
          const pcm = decodeBase64(item.audio);
          pcmChunks.push(pcm);
          await schedulePcmChunk(pcm);
        }
        // Stream completion is marked after the final buffered PCM is scheduled.
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split('\n');
        pending = lines.pop() || '';
        for (const line of lines) await processLine(line);
      }
      pending += decoder.decode();
      if (pending.trim()) await processLine(pending);
      if (requestId !== requestIdRef.current) return;
      if (pcmChunks.length === 0) throw new Error('Gemini TTS returned no audio. Try again in a moment.');
      await schedulePcmChunk(new Uint8Array(0), true);
      streamFinishedRef.current = true;

      const wav = makeWav(pcmChunks);
      const wavBase64 = encodeBase64(wav);
      const url = URL.createObjectURL(new Blob([wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer], { type: 'audio/wav' }));
      audioUrlRef.current = url;
      if (mountedRef.current) setAudioUrl(url);

      // Playback begins on the first PCM chunk; persistence completes after streaming.
      try {
        await saveVoiceBriefing({
          status: 'ready',
          narration,
          audio: wavBase64,
          mimeType: 'audio/wav',
        });
      } catch {
        if (mountedRef.current) setError('Briefing is playing, but this recording could not be saved on this device.');
      }

      if (streamPlaybackFailedRef.current) {
        if (mountedRef.current) {
          setPlaybackBlocked(true);
          setError('Automatic streaming playback was blocked. Tap Replay to play the completed briefing.');
        }
      }
    } catch (err) {
      if (requestId === requestIdRef.current && mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Voice generation failed.');
      }
    } finally {
      if (requestId === requestIdRef.current && mountedRef.current) setLoading(false);
      streamFinishedRef.current = true;
      if (activeSourcesRef.current === 0 && mountedRef.current) {
        setPlaying(false);
        setStreamingAudioAvailable(false);
      }
    }
  }, [narration, schedulePcmChunk]);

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
      const context = audioContextRef.current;
      if (context && context.state !== 'closed') await context.close();
      audioContextRef.current = null;
      setStreamingAudioAvailable(false);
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
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      void audioContextRef.current.close();
    }
  }, []);

  return (
    <div className="flex min-h-[36px] flex-wrap items-center gap-2">
      <span className="inline-flex items-center gap-2 text-xs font-medium text-cyan-200">
        <Volume2 className="h-3.5 w-3.5" />
        TraceFX Voice
      </span>
      <span className="text-[10px] text-slate-500">
        {loading ? (playing ? 'Narrating analysis…' : 'Preparing your briefing…') : playing ? 'Narrating analysis' : playbackBlocked ? 'Waiting for audio permission' : audioUrl ? 'Briefing ready' : 'Automatic narration'}
      </span>
      {loading && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-cyan-200/30 border-t-cyan-200" />}
      {(streamingAudioAvailable || (audioUrl && !loading)) && (
        <button
          type="button"
          onClick={() => {
            if (playing && audioContextRef.current?.state === 'running') {
              userPausedRef.current = true;
              void audioContextRef.current.suspend();
              setPlaying(false);
            } else if (audioContextRef.current?.state === 'suspended') {
              userPausedRef.current = false;
              void audioContextRef.current.resume().then(() => setPlaying(true));
            } else if (playing && audioRef.current) {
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
        onPause={() => {
          if (audioContextRef.current?.state !== 'running') setPlaying(false);
        }}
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
