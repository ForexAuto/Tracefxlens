'use client';

import { useEffect, useState } from 'react';
import { Check, Lock } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { MODEL_GROUPS, MODEL_CATALOG, isModelCode, type ModelCode } from '@/lib/model-catalog';

const MODEL_KEY = 'tracefxlens.active-analysis-model';

export function ModelManagementWorkspace() {
  const [selected, setSelected] = useState<ModelCode>(MODEL_CATALOG[0]?.code ?? 'GH');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(MODEL_KEY);
      if (stored === 'XK') { setSelected('QM'); window.localStorage.setItem(MODEL_KEY, 'QM'); }
      else if (stored === 'PR') { setSelected('GS'); window.localStorage.setItem(MODEL_KEY, 'GS'); }
      else if (stored === 'FB') { setSelected('GH'); window.localStorage.setItem(MODEL_KEY, 'GH'); }
      else if (isModelCode(stored)) setSelected(stored);
      else {
        const fallback = MODEL_CATALOG[0]?.code ?? 'GH';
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
          <h1 className="font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl [text-wrap:balance]">Model Configuration</h1>
          
        </div>

        <section className="w-full max-w-5xl">
          <div className="mb-5 flex items-center justify-between border-b border-slate-800/80 pb-3">
            <h2 className="text-sm font-semibold text-white">Analysis model</h2>
            {saved && <span className="inline-flex items-center gap-1 text-xs text-emerald-400"><Check className="h-3.5 w-3.5" /> Preference saved</span>}
          </div>

          <div className="space-y-5">
            {MODEL_GROUPS.map((provider) => (
              <div key={provider.name}>
                <div className="mb-1.5 flex items-center gap-2">
                  <h3 className="text-[11px] font-bold tracking-[0.16em] text-sky-300">{provider.name}</h3>
                  <span className="h-px flex-1 bg-slate-800/80" />
                </div>
                <div className="overflow-hidden rounded-xl border border-slate-800/80 bg-[#0D1320]/70">
                  {provider.models.map((model, index) => {
                    const reservedForJarvas = model.code === 'GM';
                    const active = !reservedForJarvas && selected === model.code;
                    return (
                      <button key={model.code} type="button" onClick={() => { if (!reservedForJarvas) chooseModel(model.code); }} disabled={reservedForJarvas} aria-disabled={reservedForJarvas} aria-pressed={active}
                        className={`flex min-h-[58px] w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors sm:px-4 ${index > 0 ? 'border-t border-slate-800/70' : ''} ${reservedForJarvas ? 'cursor-not-allowed bg-amber-400/[0.025] opacity-80' : active ? 'bg-violet-400/[0.07] hover:bg-violet-400/[0.09]' : 'hover:bg-white/[0.035]'}`}>
                        <span className="flex min-w-0 items-center gap-3">
                          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border text-[11px] font-extrabold ${reservedForJarvas ? 'border-amber-400/35 bg-amber-400/10 text-amber-300' : active ? 'border-violet-400/45 bg-violet-400/10 text-violet-300' : 'border-slate-700/90 bg-slate-900/80 text-slate-400'}`}>{model.code}</span>
                          <span className="min-w-0">
                            <span className={`block truncate text-[13px] font-semibold sm:text-sm ${active ? 'text-white' : 'text-slate-200'}`}>{model.name}</span>
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          {reservedForJarvas ? <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-amber-300 sm:text-xs"><Lock className="h-3.5 w-3.5" /> Reserved for JARVAS</span> : active ? <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-400"><Check className="h-4 w-4" /> Selected</span> : <span className="text-[11px] text-slate-500">Select</span>}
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
