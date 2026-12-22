'use client';

import { Check, Volume2 } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';

export function VoiceNarrationWorkspace() {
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
            Manage the voice engine used by Analyse. Automatic narration remains enabled and uses Gemini TTS.
          </p>
        </div>

        <section className="w-full">
          <div className="mb-3 flex items-center justify-between border-b border-slate-800/80 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Narration engine</h2>
              <p className="mt-1 text-xs text-slate-500">The active voice provider for this device.</p>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
              <Check className="h-3.5 w-3.5" /> Active
            </span>
          </div>

          <div className="flex w-full items-center justify-between gap-4 py-5 text-left">
            <span className="flex min-w-0 items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-violet-400/50 bg-violet-400/10 text-xs font-bold text-violet-300">GEM</span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-100">Gemini TTS</span>
                <span className="mt-1 block text-xs leading-5 text-slate-500">Google AI · Charon voice · Used for automatic narration</span>
              </span>
            </span>
            <span className="shrink-0 text-right text-xs font-semibold text-emerald-400">Selected</span>
          </div>
          <p className="border-t border-slate-800/70 pt-3 text-xs leading-5 text-slate-500">
            Voice generation availability depends on the Gemini API key and its current quota.
          </p>
        </section>
      </main>
    </div>
  );
}
