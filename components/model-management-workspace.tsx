'use client';

import { useEffect, useState } from 'react';
import { Check, Cpu, Gauge, ShieldCheck } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';

type ModelCode = 'FB' | 'GS' | 'GA' | 'HY';

const MODEL_KEY = 'tracefxlens.active-analysis-model';

const models: Array<{ code: ModelCode; name: string; provider: string; detail: string }> = [
  { code: 'FB', name: 'Gemini 3.1 Flash Lite', provider: 'Google AI Studio', detail: 'Direct Gemini API route' },
  { code: 'HY', name: 'Gemini 4 Hydrogen', provider: 'Google AI Studio', detail: 'Multimodal chart analysis · MEDIUM thinking · Google API quota applies' },
  { code: 'GS', name: 'GPT 6.1 Sol', provider: 'OpenAI', detail: 'Direct OpenAI Responses API route' },
  { code: 'GA', name: 'GPT 6.3 Astra', provider: 'OpenAI', detail: 'Flagship reasoning model · Direct OpenAI Responses API route' },
];

export function ModelManagementWorkspace() {
  const [selected, setSelected] = useState<ModelCode>('FB');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(MODEL_KEY);
      if (stored === 'PR') { setSelected('GS'); window.localStorage.setItem(MODEL_KEY, 'GS'); }
      else if (stored === 'GS' || stored === 'GA' || stored === 'HY') setSelected(stored);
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

          <div className="divide-y divide-slate-800/70">
            {models.map((model) => {
              const active = selected === model.code;
              const enabled = true;
              return (
                <button
                  key={model.code}
                  type="button"
                  onClick={() => chooseModel(model.code)}
                  disabled={!enabled}
                  aria-pressed={active}
                  className={`flex w-full items-center justify-between gap-4 py-5 text-left transition-colors ${enabled ? 'cursor-pointer hover:bg-white/[0.02]' : 'cursor-not-allowed opacity-55'}`}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${active ? 'border-violet-400/50 bg-violet-400/10 text-violet-300' : 'border-slate-700 bg-slate-900 text-slate-400'}`}>{model.code}</span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-100">{model.name}</span>
                      <span className="mt-1 block text-xs text-slate-500">{model.provider} · {model.detail}</span>

                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    {active ? <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400"><Check className="h-4 w-4" /> Selected</span> : enabled ? <span className="text-xs text-slate-400">Select</span> : <span className="text-xs text-slate-500">Unavailable</span>}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-8 border-t border-slate-800/80 pt-6">
            <h2 className="text-sm font-semibold text-white">Provider and usage monitoring</h2>
            <p className="mt-1 text-xs text-slate-500">Foundation for connection checks, token accounting and credit estimates.</p>
            <div className="mt-4 grid gap-5 sm:grid-cols-2">
              <div className="flex items-start gap-3">
                <ShieldCheck className="mt-0.5 h-4 w-4 text-emerald-400" />
                <div><p className="text-sm font-medium text-slate-200">Google AI Studio</p><p className="mt-1 text-xs text-slate-500">Gemini Flash and Gemini 4 Hydrogen use GEMINI_API_KEY. Hydrogen has its own model availability, quota and billing limits.</p></div>
              </div>
              <div className="flex items-start gap-3">
                <Gauge className="mt-0.5 h-4 w-4 text-slate-400" />
                <div><p className="text-sm font-medium text-slate-200">OpenAI</p><p className="mt-1 text-xs text-slate-500">GPT uses OPENAI_API_KEY. Requests go directly to OpenAI; no Google fallback is used.</p></div>
              </div>
            </div>
            <p className="mt-4 text-xs leading-relaxed text-amber-300/80">Hydrogen is selected only when explicitly chosen. It runs at MEDIUM thinking and never falls back. Free-tier quota and capacity are limited; paid Gemini API usage is currently priced at $1.50 per 1M input tokens and $7.50 per 1M output tokens.</p>
          </div>
        </section>
      </main>
    </div>
  );
}
