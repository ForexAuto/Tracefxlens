'use client';

import { useCallback, useEffect, useState } from 'react';
import { Volume2, VolumeX, AudioLines, ChartNoAxesCombined } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { ConfirmDialog } from '@/components/confirm-dialog';

type VoiceWorkspace = 'analyze' | 'live_chart';
type VoiceSettings = Record<VoiceWorkspace, boolean | null>;
type PendingAction = { workspace: VoiceWorkspace; enabled: boolean } | null;

const WORKSPACES: Array<{
  id: VoiceWorkspace;
  title: string;
  description: string;
  icon: typeof ChartNoAxesCombined;
}> = [
  {
    id: 'analyze',
    title: 'Smart Chart Analysis',
    description: 'Automatically narrate each newly completed chart analysis.',
    icon: ChartNoAxesCombined,
  },
  {
    id: 'live_chart',
    title: 'Live Chart Terminal',
    description: 'Automatically narrate a signal after you manually analyze the live chart. Monitor updates do not trigger narration.',
    icon: AudioLines,
  },
];

export function VoiceNarrationWorkspace() {
  const [settings, setSettings] = useState<VoiceSettings>({
    analyze: null,
    live_chart: null,
  });
  const [loading, setLoading] = useState(true);
  const [savingWorkspace, setSavingWorkspace] = useState<VoiceWorkspace | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [error, setError] = useState('');

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [analyzeResponse, liveResponse] = await Promise.all([
        fetch('/api/voice/settings?workspace=analyze', { cache: 'no-store' }),
        fetch('/api/voice/settings?workspace=live_chart', { cache: 'no-store' }),
      ]);
      const [analyzeResult, liveResult] = await Promise.all([
        analyzeResponse.json(),
        liveResponse.json(),
      ]);
      if (
        !analyzeResponse.ok ||
        !liveResponse.ok ||
        typeof analyzeResult.enabled !== 'boolean' ||
        typeof liveResult.enabled !== 'boolean'
      ) {
        throw new Error(analyzeResult.error || liveResult.error || 'Unable to load automatic narration settings.');
      }
      setSettings({
        analyze: analyzeResult.enabled,
        live_chart: liveResult.enabled,
      });
    } catch (err) {
      setSettings({ analyze: null, live_chart: null });
      setError(err instanceof Error ? err.message : 'Unable to load automatic narration settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const saveSetting = async () => {
    if (!pendingAction) return;
    const { workspace, enabled } = pendingAction;
    setSavingWorkspace(workspace);
    setError('');
    try {
      const response = await fetch('/api/voice/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace, enabled }),
      });
      const result = await response.json();
      if (!response.ok || typeof result.enabled !== 'boolean') {
        throw new Error(result.error || 'Unable to update automatic narration.');
      }
      setSettings((current) => ({ ...current, [workspace]: result.enabled }));
      setPendingAction(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update automatic narration.');
    } finally {
      setSavingWorkspace(null);
    }
  };

  const pendingTitle = pendingAction?.workspace === 'live_chart'
    ? 'Live Chart Terminal'
    : 'Smart Chart Analysis';
  const isSaving = savingWorkspace !== null;

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100">
      <AppHeaderWithSidebar activeRoute="voice-narration" />
      <main className="w-full px-4 py-7 sm:px-6 lg:px-8">
        <div className="mb-8">
          <h1 className="font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl [text-wrap:balance]">Voice Assistant</h1>
        </div>

        <section className="w-full">
          <div className="mb-3 flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-full border border-violet-400/40 bg-violet-400/10 text-[10px] font-bold text-violet-300">GEM</span>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">Gemini TTS · Charon voice</h2>
              <p className="mt-0.5 text-xs text-slate-500">One shared voice engine, with independent workspace controls and recordings.</p>
            </div>
          </div>

          <div className="divide-y divide-slate-800/70">
            {WORKSPACES.map((workspace) => {
              const enabled = settings[workspace.id];
              const Icon = workspace.icon;
              const saving = savingWorkspace === workspace.id;
              return (
                <div key={workspace.id} className="flex w-full flex-col gap-4 py-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-800/70 text-sky-300">
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-100">{workspace.title}</span>
                      <span className="mt-1 block max-w-2xl text-xs leading-5 text-slate-500">{workspace.description}</span>
                      <span className={`mt-2 inline-flex items-center gap-1.5 text-[11px] font-medium ${enabled === true ? 'text-emerald-300' : enabled === false ? 'text-slate-400' : 'text-amber-300'}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${enabled === true ? 'bg-emerald-400' : enabled === false ? 'bg-slate-500' : 'bg-amber-300'}`} />
                        {loading ? 'Loading setting…' : enabled === true ? 'Automatic narration enabled' : enabled === false ? 'Manual narration only' : 'Setting unavailable'}
                      </span>
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => setPendingAction({ workspace: workspace.id, enabled: enabled !== true })}
                    disabled={loading || isSaving || enabled === null}
                    className={`inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 rounded-xl border px-4 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${enabled === true ? 'border-amber-400/25 bg-amber-400/[0.07] text-amber-200 hover:bg-amber-400/[0.13]' : 'border-sky-400/25 bg-sky-400/[0.07] text-sky-200 hover:bg-sky-400/[0.13]'}`}
                  >
                    {enabled === true ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                    {saving ? 'Saving…' : enabled === true ? 'Disable automatic' : 'Enable automatic'}
                  </button>
                </div>
              );
            })}
          </div>

          <p className="mt-3 text-xs leading-5 text-slate-500">
            Turning automatic narration off does not disable manual Generate / Replay. Each workspace keeps its own saved briefing, and changing one setting does not affect the other.
          </p>

          {error && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-300" role="alert">
              <span>{error}</span>
              <button type="button" onClick={() => void loadSettings()} className="font-semibold text-sky-300 hover:text-sky-200">Retry</button>
            </div>
          )}
        </section>
      </main>

      <ConfirmDialog
        open={pendingAction !== null}
        title={pendingAction?.enabled ? `Enable automatic narration for ${pendingTitle}?` : `Disable automatic narration for ${pendingTitle}?`}
        description={pendingAction?.enabled
          ? `New ${pendingTitle} results will be narrated automatically using Gemini TTS. This may use your Gemini API quota. Manual narration remains available in either workspace.`
          : `New ${pendingTitle} results will no longer trigger automatic Gemini narration. You can still generate and replay narration manually. The other workspace setting is unchanged.`}
        confirmLabel={pendingAction?.enabled ? 'Enable automatic' : 'Disable automatic'}
        cancelLabel="Keep current setting"
        variant={pendingAction?.enabled ? 'primary' : 'warning'}
        icon={pendingAction?.enabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
        onConfirm={() => void saveSetting()}
        onCancel={() => {
          if (!isSaving) setPendingAction(null);
        }}
        isLoading={isSaving}
      />
    </div>
  );
}
