'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { Mic2, Pause, RotateCcw, Volume2, WandSparkles } from 'lucide-react';

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function makeWav(pcm: Uint8Array, sampleRate: number): Blob {
  const wav = new Uint8Array(44 + pcm.length);
  const view = new DataView(wav.buffer);
  const write = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) wav[offset + i] = value.charCodeAt(i);
  };
  write(0, 'RIFF'); view.setUint32(4, 36 + pcm.length, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data');
  view.setUint32(40, pcm.length, true);
  wav.set(pcm, 44);
  return new Blob([toArrayBuffer(wav)], { type: 'audio/wav' });
}

type SavedVoiceWorkspace = { text: string; audioBlob: Blob | null; updatedAt: number };

const VOICE_DB_NAME = 'tracefx-voice-workspace';
const VOICE_STORE_NAME = 'workspace';
const VOICE_RECORD_KEY = 'current';

function openVoiceDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(VOICE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(VOICE_STORE_NAME)) {
        database.createObjectStore(VOICE_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open voice workspace storage.'));
  });
}

async function readVoiceWorkspace(): Promise<SavedVoiceWorkspace | null> {
  const database = await openVoiceDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(VOICE_STORE_NAME, 'readonly');
      const request = transaction.objectStore(VOICE_STORE_NAME).get(VOICE_RECORD_KEY);
      request.onsuccess = () => resolve((request.result as SavedVoiceWorkspace | undefined) || null);
      request.onerror = () => reject(request.error || new Error('Could not restore the voice workspace.'));
    });
  } finally {
    database.close();
  }
}

async function writeVoiceWorkspace(value: SavedVoiceWorkspace): Promise<void> {
  const database = await openVoiceDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(VOICE_STORE_NAME, 'readwrite');
      transaction.objectStore(VOICE_STORE_NAME).put(value, VOICE_RECORD_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('Could not save the voice workspace.'));
      transaction.onabort = () => reject(transaction.error || new Error('Voice workspace save was interrupted.'));
    });
  } finally {
    database.close();
  }
}

export function VoiceNarationWorkspace() {
  const [text, setText] = useState('');
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    let active = true;
    void readVoiceWorkspace().then((saved) => {
      if (!active) return;
      if (saved) {
        setText(saved.text || '');
        if (saved.audioBlob instanceof Blob) {
          setAudioBlob(saved.audioBlob);
          setAudioUrl(URL.createObjectURL(saved.audioBlob));
          setStatus('Your saved Gemini narration has been restored.');
        }
      }
      setWorkspaceReady(true);
    }).catch((cause) => {
      if (!active) return;
      setError(cause instanceof Error ? `Could not restore saved narration: ${cause.message}` : 'Could not restore saved narration.');
      setWorkspaceReady(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!workspaceReady) return;
    void writeVoiceWorkspace({ text, audioBlob, updatedAt: Date.now() }).catch((cause) => {
      setError(cause instanceof Error ? `Could not save this workspace: ${cause.message}` : 'Could not save this workspace.');
    });
  }, [text, audioBlob, workspaceReady]);

  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);

  const stopPlayback = useCallback(() => {
    if (audioRef.current) audioRef.current.pause();
    setPlaying(false);
  }, []);

  const clearAudio = useCallback(() => {
    stopPlayback();
    setError('');
    setStatus('');
    setAudioBlob(null);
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
    setStatus('Generating complete audio with Gemini TTS…');
    try {
      const response = await fetch('/api/voice/speak', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: narration }),
      });
      const result = await response.json() as { audio?: string; mimeType?: string; error?: string };
      if (!response.ok) throw new Error(result.error || 'Gemini TTS request failed.');
      if (!result.audio) throw new Error('Gemini TTS returned no audio.');
      const audioBytes = decodeBase64(result.audio);
      const mimeType = result.mimeType || 'audio/pcm;rate=24000';
      const audioBlob = mimeType.toLowerCase().includes('wav')
        ? new Blob([toArrayBuffer(audioBytes)], { type: 'audio/wav' })
        : mimeType.toLowerCase().includes('pcm') || mimeType.toLowerCase().includes('l16')
          ? makeWav(audioBytes, Number(mimeType.match(/rate=(\\d+)/i)?.[1] || 24000))
          : new Blob([toArrayBuffer(audioBytes)], { type: mimeType });
      const url = URL.createObjectURL(audioBlob);
      setAudioBlob(audioBlob);
      setAudioUrl(url);
      setStatus('Gemini narration is ready. Press Play when you are ready.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Gemini narration failed.');
      setStatus('');
    } finally {
      setLoading(false);
    }
  }, [text, clearAudio]);

  return (
    <main className="min-h-screen bg-[#090D16] text-slate-100">
      <AppHeaderWithSidebar activeRoute="voice-naration" />
      <div className="mx-auto w-full max-w-5xl px-4 py-7 sm:px-6 sm:py-10">
        <header className="mb-8">
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300"><Mic2 className="h-4 w-4" /> Voice workspace</div>
          <h1 className="font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight text-white sm:text-4xl">Voice Naration</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">Enter your own text, generate narration with Gemini TTS, and control playback manually.</p>
        </header>

        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3"><label htmlFor="narration-text" className="text-sm font-semibold text-white">Narration text</label><span className="text-[11px] tabular-nums text-slate-500">{text.length.toLocaleString()} characters</span></div>
          <textarea id="narration-text" disabled={!workspaceReady} value={text} onChange={(event) => { setText(event.target.value); if (audioUrl) clearAudio(); }} placeholder={workspaceReady ? 'Paste or write the text you want narrated…' : 'Restoring your saved workspace…'} rows={11} className="w-full resize-y rounded-xl border border-slate-800 bg-[#0E1422] p-4 text-sm leading-7 text-slate-100 outline-none placeholder:text-slate-600 focus:border-cyan-400/50" />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void generateGemini()} disabled={!workspaceReady || loading || !text.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-cyan-400 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"><WandSparkles className="h-4 w-4" />{loading ? 'Generating…' : 'Generate with Gemini'}</button>
            <button type="button" onClick={() => { stopPlayback(); setStatus('Narration stopped.'); }} disabled={!playing} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-40"><Pause className="h-4 w-4" /> Stop</button>
            <button type="button" onClick={() => { setText(''); clearAudio(); }} disabled={!text && !audioUrl} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-400 hover:bg-slate-800 disabled:opacity-40"><RotateCcw className="h-4 w-4" /> Clear</button>
          </div>
          {audioUrl && <div className="rounded-xl border border-slate-800 bg-[#0E1422] p-4"><div className="mb-3 flex items-center gap-2 text-sm font-medium text-cyan-200"><Volume2 className="h-4 w-4" /> Gemini audio</div><audio ref={audioRef} src={audioUrl} controls onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} className="w-full" /></div>}
          {status && <p role="status" className="text-xs text-slate-400">{status}</p>}
          {error && <p role="alert" className="rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-xs text-amber-200">{error}</p>}
        </section>
      </div>
    </main>
  );
}
