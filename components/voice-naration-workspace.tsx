'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { Mic2, Pause, RotateCcw, Volume2, WandSparkles } from 'lucide-react';

type Engine = 'gemini' | 'browser';
type BrowserVoice = SpeechSynthesisVoice;

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function makeWav(chunks: Uint8Array[]): Blob {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const wav = new Uint8Array(44 + length);
  const view = new DataView(wav.buffer);
  const write = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) wav[offset + i] = value.charCodeAt(i);
  };
  write(0, 'RIFF'); view.setUint32(4, 36 + length, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, 24000, true); view.setUint32(28, 48000, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data');
  view.setUint32(40, length, true);
  let offset = 44;
  for (const chunk of chunks) { wav.set(chunk, offset); offset += chunk.length; }
  return new Blob([wav], { type: 'audio/wav' });
}

export function VoiceNarationWorkspace() {
  const [engine, setEngine] = useState<Engine>('gemini');
  const [text, setText] = useState('');
  const [voices, setVoices] = useState<BrowserVoice[]>([]);
  const [voiceURI, setVoiceURI] = useState('');
  const [rate, setRate] = useState(0.92);
  const [pitch, setPitch] = useState(1);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const audioRef = useRef<HTMLAudioElement>(null);

  const selectedVoice = useMemo(
    () => voices.find((voice) => voice.voiceURI === voiceURI) || voices.find((voice) => voice.default) || voices[0],
    [voices, voiceURI],
  );

  const refreshVoices = useCallback(() => {
    if (!('speechSynthesis' in window)) return;
    const available = window.speechSynthesis.getVoices();
    setVoices(available);
    setVoiceURI((current) => current || available.find((voice) => voice.default)?.voiceURI || available[0]?.voiceURI || '');
  }, []);

  useEffect(() => {
    refreshVoices();
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.onvoiceschanged = refreshVoices;
    return () => {
      window.speechSynthesis.cancel();
      window.speechSynthesis.onvoiceschanged = null;
      if (audioRef.current) audioRef.current.pause();
    };
  }, [refreshVoices]);

  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);

  const stopPlayback = useCallback(() => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    if (audioRef.current) audioRef.current.pause();
    setPlaying(false);
  }, []);

  const clearAudio = useCallback(() => {
    stopPlayback();
    setError('');
    setStatus('');
    setAudioUrl((current) => {
      if (current) URL.revokeObjectURL(current);
      return '';
    });
  }, [stopPlayback]);

  const generateGemini = useCallback(async () => {
    const narration = text.trim();
    if (!narration) { setError('Enter the text you want Gemini to narrate.'); return; }
    clearAudio();
    setLoading(true);
    setError('');
    setStatus('Generating with Gemini TTS…');
    try {
      const response = await fetch('/api/voice/speak', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: narration }),
      });
      if (!response.body) throw new Error('Could not connect to Gemini TTS.');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const chunks: Uint8Array[] = [];
      let pending = '';
      let streamError = '';
      const consume = (line: string) => {
        if (!line.trim()) return;
        const item = JSON.parse(line) as { audio?: string; error?: string };
        if (item.error) streamError = item.error;
        if (item.audio) chunks.push(decodeBase64(item.audio));
      };
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split('\n');
        pending = lines.pop() || '';
        lines.forEach(consume);
      }
      pending += decoder.decode();
      consume(pending);
      if (streamError) throw new Error(streamError);
      if (!response.ok) throw new Error('Gemini TTS request failed.');
      if (!chunks.length) throw new Error('Gemini TTS returned no audio.');
      const url = URL.createObjectURL(makeWav(chunks));
      setAudioUrl(url);
      setStatus('Gemini narration is ready. Press Play when you are ready.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Gemini narration failed.');
      setStatus('');
    } finally {
      setLoading(false);
    }
  }, [text, clearAudio]);

  const speakWithBrowser = useCallback(() => {
    const narration = text.trim();
    if (!narration) { setError('Enter the text you want the browser to narrate.'); return; }
    if (!('speechSynthesis' in window)) { setError('Browser speech synthesis is not supported on this device.'); return; }
    clearAudio();
    const utterance = new SpeechSynthesisUtterance(narration);
    if (selectedVoice) utterance.voice = selectedVoice;
    utterance.rate = rate;
    utterance.pitch = pitch;
    utterance.onstart = () => { setPlaying(true); setStatus('Browser narration is playing.'); };
    utterance.onend = () => { setPlaying(false); setStatus('Browser narration finished.'); };
    utterance.onerror = (event) => { setPlaying(false); setError(`Browser narration failed: ${event.error}.`); };
    window.speechSynthesis.speak(utterance);
  }, [text, selectedVoice, rate, pitch, clearAudio]);

  const previewVoice = useCallback(() => {
    if (!('speechSynthesis' in window) || !selectedVoice) return;
    window.speechSynthesis.cancel();
    const preview = new SpeechSynthesisUtterance('Good day, Sir. Your selected narration voice is ready.');
    preview.voice = selectedVoice;
    preview.rate = rate;
    preview.pitch = pitch;
    preview.onstart = () => { setPlaying(true); setStatus('Previewing selected voice.'); };
    preview.onend = () => { setPlaying(false); setStatus('Voice preview finished.'); };
    preview.onerror = () => setPlaying(false);
    window.speechSynthesis.speak(preview);
  }, [selectedVoice, rate, pitch]);

  return (
    <main className="min-h-screen bg-[#090D16] text-slate-100">
      <AppHeaderWithSidebar activeRoute="voice-naration" />
      <div className="mx-auto w-full max-w-5xl px-4 py-7 sm:px-6 sm:py-10">
        <header className="mb-8">
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300"><Mic2 className="h-4 w-4" /> Voice workspace</div>
          <h1 className="font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight text-white sm:text-4xl">Voice Naration</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">A fresh narration workspace. Enter your own text, choose the voice engine, and control playback manually.</p>
        </header>

        <section className="mb-6">
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">Choose narration engine</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <button type="button" onClick={() => { stopPlayback(); setEngine('gemini'); setError(''); setStatus('Gemini TTS selected.'); }} className={`rounded-xl border p-4 text-left transition-colors ${engine === 'gemini' ? 'border-cyan-400/60 bg-cyan-400/[0.08]' : 'border-slate-800 bg-[#0E1422] hover:border-slate-700'}`}>
              <div className="flex items-center justify-between"><span className="font-semibold text-white">Gemini TTS</span><span className="text-[10px] font-semibold uppercase tracking-wider text-cyan-300">Existing engine</span></div>
              <p className="mt-2 text-xs leading-5 text-slate-400">Current tuned British male voice through the existing Gemini TTS endpoint.</p>
            </button>
            <button type="button" onClick={() => { stopPlayback(); setEngine('browser'); setError(''); setStatus('Browser TTS selected.'); refreshVoices(); }} className={`rounded-xl border p-4 text-left transition-colors ${engine === 'browser' ? 'border-cyan-400/60 bg-cyan-400/[0.08]' : 'border-slate-800 bg-[#0E1422] hover:border-slate-700'}`}>
              <div className="flex items-center justify-between"><span className="font-semibold text-white">Browser TTS</span><span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Device voices</span></div>
              <p className="mt-2 text-xs leading-5 text-slate-400">Choose from voices installed on this device. No external TTS API.</p>
            </button>
          </div>
        </section>

        {engine === 'browser' && <section className="mb-6 space-y-4 rounded-xl border border-slate-800 bg-[#0E1422] p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold text-white">Browser voice settings</h2><p className="mt-1 text-xs text-slate-400">Voice availability depends on your browser and installed speech services.</p></div><button type="button" onClick={refreshVoices} className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800">Refresh voices</button></div>
          <div><label htmlFor="browser-voice" className="mb-2 block text-xs font-medium text-slate-300">Available voices ({voices.length})</label><select id="browser-voice" value={voiceURI} onChange={(event) => setVoiceURI(event.target.value)} className="min-h-11 w-full rounded-lg border border-slate-700 bg-[#090D16] px-3 text-sm text-white outline-none focus:border-cyan-400">{voices.length === 0 && <option value="">No voices detected</option>}{voices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} — {voice.lang}{voice.default ? ' (Default)' : ''}</option>)}</select></div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div><label htmlFor="voice-rate" className="mb-2 flex justify-between text-xs text-slate-300"><span>Speech rate</span><span>{rate.toFixed(2)}×</span></label><input id="voice-rate" type="range" min="0.6" max="1.4" step="0.05" value={rate} onChange={(event) => setRate(Number(event.target.value))} className="w-full accent-cyan-400" /></div>
            <div><label htmlFor="voice-pitch" className="mb-2 flex justify-between text-xs text-slate-300"><span>Voice pitch</span><span>{pitch.toFixed(2)}</span></label><input id="voice-pitch" type="range" min="0.6" max="1.4" step="0.05" value={pitch} onChange={(event) => setPitch(Number(event.target.value))} className="w-full accent-cyan-400" /></div>
          </div>
          <button type="button" onClick={previewVoice} disabled={!selectedVoice} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-cyan-400/30 px-3 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-400/10 disabled:opacity-40"><Volume2 className="h-4 w-4" /> Preview selected voice</button>
        </section>}

        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3"><label htmlFor="narration-text" className="text-sm font-semibold text-white">Narration text</label><span className="text-[11px] tabular-nums text-slate-500">{text.length.toLocaleString()} characters</span></div>
          <textarea id="narration-text" value={text} onChange={(event) => { setText(event.target.value); if (audioUrl) clearAudio(); }} placeholder="Paste or write the text you want narrated…" rows={11} className="w-full resize-y rounded-xl border border-slate-800 bg-[#0E1422] p-4 text-sm leading-7 text-slate-100 outline-none placeholder:text-slate-600 focus:border-cyan-400/50" />
          <div className="flex flex-wrap items-center gap-2">
            {engine === 'gemini' ? <button type="button" onClick={() => void generateGemini()} disabled={loading || !text.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-cyan-400 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"><WandSparkles className="h-4 w-4" />{loading ? 'Generating…' : 'Generate with Gemini'}</button> : <button type="button" onClick={speakWithBrowser} disabled={!text.trim() || voices.length === 0} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-cyan-400 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"><Volume2 className="h-4 w-4" /> Narrate with browser</button>}
            <button type="button" onClick={() => { stopPlayback(); setStatus('Narration stopped.'); }} disabled={!playing} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-40"><Pause className="h-4 w-4" /> Stop</button>
            <button type="button" onClick={() => { setText(''); clearAudio(); }} disabled={!text && !audioUrl} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-400 hover:bg-slate-800 disabled:opacity-40"><RotateCcw className="h-4 w-4" /> Clear</button>
          </div>
          {audioUrl && engine === 'gemini' && <div className="rounded-xl border border-slate-800 bg-[#0E1422] p-4"><div className="mb-3 flex items-center gap-2 text-sm font-medium text-cyan-200"><Volume2 className="h-4 w-4" /> Gemini audio</div><audio ref={audioRef} src={audioUrl} controls onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} className="w-full" /></div>}
          {status && <p role="status" className="text-xs text-slate-400">{status}</p>}
          {error && <p role="alert" className="rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-xs text-amber-200">{error}</p>}
        </section>
        <p className="mt-8 text-[11px] leading-5 text-slate-600">This page never imports previous signals or restores saved briefings. Each visit starts with an empty text area, and narration engines are selected manually.</p>
      </div>
    </main>
  );
}
