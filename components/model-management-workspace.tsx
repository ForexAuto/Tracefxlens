'use client';

import { useEffect, useState } from 'react';
import { Check, Lock } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { MODEL_GROUPS, MODEL_CATALOG, isModelCode, type ModelCode } from '@/lib/model-catalog';

const MODEL_KEY = 'tracefxlens.active-analysis-model';

export function ModelManagementWorkspace() {
  const [selected, setSelected] = useState<ModelCode>(MODEL_CATALOG[0]?.code ?? 'FB');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(MODEL_KEY);
      if (stored === 'XK') { setSelected('QM'); window.localStorage.setItem(MODEL_KEY, 'QM'); }
      else if (stored === 'PR') { setSelected('GS'); window.localStorage.setItem(MODEL_KEY, 'GS'); }
      else if (isModelCode(stored)) setSelected(stored);
      else {
        const fallback = MODEL_CATALOG[0]?.code ?? 'FB';
        setSelected(fallback);
        if (stored !== fallback) window.localStorage.setItem(MODEL_KEY, fallback);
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
          <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">Model Configuration</h1>
          
        </div>

        <section className="w-full">
          <div className="mb-3 flex items-center justify-between border-b border-slate-800/80 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Analysis model</h2>

            </div>
            {saved && <span className="inline-flex items-center gap-1 text-xs text-emerald-400"><Check className="h-3.5 w-3.5" /> Preference saved</span>}
          </div>

          <div className="space-y-7">
            {MODEL_GROUPS.map((provider) => (
              <div key={provider.name}>
                <h3 className="mb-2 border-b border-slate-700/80 pb-2 text-base font-extrabold tracking-[0.18em] text-sky-300">{provider.name}</h3>
                <div className="divide-y divide-slate-800/70">
                  {provider.models.map((model) => {
                    const reservedForJarvas = model.code === 'GM';
                    const active = !reservedForJarvas && selected === model.code;
                    return (
                      <button key={model.code} type="button" onClick={() => { if (!reservedForJarvas) chooseModel(model.code); }} disabled={reservedForJarvas} aria-disabled={reservedForJarvas} aria-pressed={active}
                        className={`flex w-full items-center justify-between gap-4 py-5 text-left transition-colors ${reservedForJarvas ? 'cursor-not-allowed opacity-65' : 'hover:bg-white/[0.02]'}`}>
                        <span className="flex min-w-0 items-center gap-3">
                          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${reservedForJarvas ? 'border-amber-400/40 bg-amber-400/10 text-amber-300' : active ? 'border-violet-400/50 bg-violet-400/10 text-violet-300' : 'border-slate-700 bg-slate-900 text-slate-400'}`}>{model.code}</span>
                          <span className="min-w-0">
                            <span className="block text-sm font-semibold text-slate-100">{model.name}</span>
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          {reservedForJarvas ? <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300"><Lock className="h-3.5 w-3.5" /> Reserved for JARVAS</span> : active ? <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400"><Check className="h-4 w-4" /> Selected</span> : <span className="text-xs text-slate-400">Select</span>}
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
