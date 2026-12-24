'use client';

import { useEffect, useState } from 'react';
import { Check, Cpu } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';

type ModelCode = 'FB' | 'GS' | 'GA' | 'GM' | 'QW' | 'QM';

const MODEL_KEY = 'tracefxlens.active-analysis-model';

const providers: Array<{ name: string; models: Array<{ code: ModelCode; name: string; detail: string }> }> = [
  { name: 'XKIRO', models: [{ code: 'QM', name: 'Qwen3.8 Max (Free)', detail: '1M context · reasoning · vision · daily free-token allowance' }] },
  { name: 'OPENAI', models: [
    { code: 'GS', name: 'GPT 6.1 Sol', detail: 'Direct OpenAI Responses API route' },
    { code: 'GA', name: 'GPT 6.3 Astra', detail: 'Flagship reasoning model · Direct OpenAI Responses API route' },
  ] },
  { name: 'GEMINI', models: [{ code: 'FB', name: 'Gemini 3.1 Flash Lite', detail: 'Direct Gemini API route' }] },
  { name: 'CLOUDFLARE', models: [
    { code: 'GM', name: 'Gemma 4 26B A4B', detail: 'Vision + reasoning · 256K context · Workers AI allowance applies' },
    { code: 'QW', name: 'Qwen 3.8 27B', detail: 'Vision + reasoning · 262K context · Workers AI allowance applies' },
  ] },
];

export function ModelManagementWorkspace() {
  const [selected, setSelected] = useState<ModelCode>('FB');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(MODEL_KEY);
      if (stored === 'XK') { setSelected('QM'); window.localStorage.setItem(MODEL_KEY, 'QM'); }
      else if (stored === 'PR') { setSelected('GS'); window.localStorage.setItem(MODEL_KEY, 'GS'); }
      else if (stored === 'GS' || stored === 'GA' || stored === 'GM' || stored === 'QW' || stored === 'QM') setSelected(stored);
      else {
        setSelected('FB');
        if (stored !== 'FB') window.localStorage.setItem(MODEL_KEY, 'FB');
      }
    } catch {}
  }, []);

  const chooseModel = (code: ModelCode) => {
    setSelected(code);
    try {
      window.localStorage.setItem(MODEL_KEY, code);
      window.dispatchEvent(new CustomEvent('tracefxlens:analysis-model-changed', { detail: { model: code } }));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1800);
    } catch {
      setSaved(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100">
      <AppHeaderWithSidebar activeRoute="model-management" />
      <main className="w-full px-4 py-7 sm:px-6 lg:px-8">
        <div className="mb-8">
          <div className="flex items-center gap-2 text-sky-400">
            <Cpu className="h-4 w-4" />
            <span className="text-xs font-semibold uppercase tracking-[0.2em]">Configuration</span>
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-white sm:text-3xl">Model Management</h1>
          
        </div>

        <section className="w-full">
          <div className="mb-3 flex items-center justify-between border-b border-slate-800/80 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Analysis model</h2>

            </div>
            {saved && <span className="inline-flex items-center gap-1 text-xs text-emerald-400"><Check className="h-3.5 w-3.5" /> Preference saved</span>}
          </div>

          <div className="space-y-7">
            {providers.map((provider) => (
              <div key={provider.name}>
                <h3 className="mb-2 border-b border-slate-700/80 pb-2 text-base font-extrabold tracking-[0.18em] text-sky-300">{provider.name}</h3>
                <div className="divide-y divide-slate-800/70">
                  {provider.models.map((model) => {
                    const active = selected === model.code;
                    return (
                      <button key={model.code} type="button" onClick={() => chooseModel(model.code)} aria-pressed={active}
                        className="flex w-full items-center justify-between gap-4 py-5 text-left transition-colors hover:bg-white/[0.02]">
                        <span className="flex min-w-0 items-center gap-3">
                          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${active ? 'border-violet-400/50 bg-violet-400/10 text-violet-300' : 'border-slate-700 bg-slate-900 text-slate-400'}`}>{model.code}</span>
                          <span className="min-w-0">
                            <span className="block text-sm font-semibold text-slate-100">{model.name}</span>
                            <span className="mt-1 block text-xs text-slate-500">{model.detail}</span>
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          {active ? <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400"><Check className="h-4 w-4" /> Selected</span> : <span className="text-xs text-slate-400">Select</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>


        </section>
      </main>
    </div>
  );
}
