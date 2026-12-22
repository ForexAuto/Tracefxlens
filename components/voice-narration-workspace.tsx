'use client';

import { useEffect, useState } from 'react';
import { Check, Volume2 } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';

type VoiceProvider = 'auto' | 'piper' | 'gemini';

const VOICE_KEY = 'tracefxlens.voice-provider';

const providers: Array<{ code: VoiceProvider; name: string; provider: string; detail: string }> = [
  { code: 'auto', name: 'Automatic', provider: 'TraceFX voice routing', detail: 'Piper JARVIS first · Gemini TTS fallback if Piper is unavailable' },
  { code: 'piper', name: 'Piper JARVIS', provider: 'Self-hosted on Render', detail: 'British English ONNX voice · Uses the dedicated Piper service' },
  { code: 'gemini', name: 'Gemini TTS', provider: 'Google AI Studio', detail: 'Gemini speech generation · Charon voice' },
];

export function VoiceNarrationWorkspace() {
  const [selected, setSelected] = useState<VoiceProvider>('auto');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(VOICE_KEY);
      if (stored === 'piper' || stored === 'gemini' || stored === 'auto') setSelected(stored);
      else {
        setSelected('auto');
        window.localStorage.setItem(VOICE_KEY, 'auto');
      }
    } catch {}
  }, []);

  const chooseProvider = (code: VoiceProvider) => {
    setSelected(code);
    try {
      window.localStorage.setItem(VOICE_KEY, code);
      window.dispatchEvent(new CustomEvent('tracefxlens:voice-provider-changed', { detail: { provider: code } }));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1800);
    } catch {
      setSaved(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100">
      <AppHeaderWithSidebar activeRoute="voice-narration" />
      <main className="w-full px-4 py-7 sm:px-6 lg:px-8">
        <div className="mb-8">
          <div className="flex items-center gap-2 text-sky-400">
            <Volume2 className="h-4 w-4" />
            <span className="text-xs font-semibold uppercase tracking-[0.2em]">Configuration</span>
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-white sm:text-3xl">Voice Narration</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">
            Choose the voice engine used by Analyse. Automatic narration remains enabled; this setting only controls which engine speaks.
          </p>
        </div>

        <section className="w-full">
          <div className="mb-3 flex items-center justify-between border-b border-slate-800/80 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Narration engine</h2>
              <p className="mt-1 text-xs text-slate-500">Your selection is saved on this device.</p>
            </div>
            {saved && <span className="inline-flex items-center gap-1 text-xs text-emerald-400"><Check className="h-3.5 w-3.5" /> Preference saved</span>}
          </div>

          <div className="divide-y divide-slate-800/70">
            {providers.map((item) => {
              const active = selected === item.code;
              return (
                <button
                  key={item.code}
                  type="button"
                  onClick={() => chooseProvider(item.code)}
                  aria-pressed={active}
                  className="flex w-full items-center justify-between gap-4 py-5 text-left transition-colors hover:bg-white/[0.02]"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${active ? 'border-violet-400/50 bg-violet-400/10 text-violet-300' : 'border-slate-700 bg-slate-900 text-slate-400'}`}>
                      {item.code === 'auto' ? 'AUTO' : item.code === 'piper' ? 'PIP' : 'GEM'}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-100">{item.name}</span>
                      <span className="mt-1 block text-xs leading-5 text-slate-500">{item.provider} · {item.detail}</span>
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    {active ? <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400"><Check className="h-4 w-4" /> Selected</span> : <span className="text-xs text-slate-400">Select</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}
