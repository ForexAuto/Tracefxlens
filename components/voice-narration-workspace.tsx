'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, Volume2, VolumeX } from 'lucide-react';
import { AppHeaderWithSidebar } from '@/components/navigation-sidebar';
import { ConfirmDialog } from '@/components/confirm-dialog';

export function VoiceNarrationWorkspace() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pendingAction, setPendingAction] = useState<boolean | null>(null);
  const [error, setError] = useState('');

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/voice/settings', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || typeof result.enabled !== 'boolean') {
        throw new Error(result.error || 'Unable to load Gemini voice settings.');
      }
      setEnabled(result.enabled);
    } catch (err) {
      setEnabled(null);
      setError(err instanceof Error ? err.message : 'Unable to load Gemini voice settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const saveSetting = async () => {
    if (pendingAction === null) return;
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/voice/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: pendingAction }),
      });
      const result = await response.json();
      if (!response.ok || typeof result.enabled !== 'boolean') {
        throw new Error(result.error || 'Unable to update Gemini voice settings.');
      }
      setEnabled(result.enabled);
      setPendingAction(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update Gemini voice settings.');
    } finally {
      setSaving(false);
    }
  };

  const statusLabel = loading ? 'Checking' : enabled === true ? 'Active' : enabled === false ? 'Disabled' : 'Unavailable';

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
            Manage the voice engine used by Analyse. Gemini narration can be switched off while the app is in development.
          </p>
        </div>

        <section className="w-full">
          <div className="mb-3 flex items-center justify-between border-b border-slate-800/80 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Narration engine</h2>
              <p className="mt-1 text-xs text-slate-500">The voice provider used by automatic narration.</p>
            </div>
            <span className={`inline-flex items-center gap-1 text-xs font-semibold ${enabled === true ? 'text-emerald-400' : enabled === false ? 'text-amber-300' : 'text-slate-500'}`}>
              {enabled === true && <Check className="h-3.5 w-3.5" />}
              {enabled === false && <VolumeX className="h-3.5 w-3.5" />}
              {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {statusLabel}
            </span>
          </div>

          <div className="flex w-full flex-col gap-4 py-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-violet-400/50 bg-violet-400/10 text-xs font-bold text-violet-300">GEM</span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-100">Gemini TTS</span>
                <span className="mt-1 block text-xs leading-5 text-slate-500">Google AI · Charon voice · Automatic narration</span>
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-3">
              <span className={`text-xs font-semibold ${enabled === true ? 'text-emerald-400' : enabled === false ? 'text-amber-300' : 'text-slate-500'}`}>
                {enabled === true ? 'Enabled' : enabled === false ? 'Disabled' : '—'}
              </span>
              <button
                type="button"
                onClick={() => setPendingAction(enabled !== true)}
                disabled={loading || saving || enabled === null}
                className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl border px-4 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${enabled === true ? 'border-amber-400/25 bg-amber-400/[0.07] text-amber-200 hover:bg-amber-400/[0.13]' : 'border-sky-400/25 bg-sky-400/[0.07] text-sky-200 hover:bg-sky-400/[0.13]'}`}
              >
                {enabled === true ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                {enabled === true ? 'Disable Gemini' : 'Enable Gemini'}
              </button>
            </div>
          </div>

          <p className="border-t border-slate-800/70 pt-3 text-xs leading-5 text-slate-500">
            When disabled, new automatic narration requests are blocked before they reach Google. Previously saved audio remains available for replay.
          </p>
          {error && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-300" role="alert">
              <span>{error}</span>
              <button type="button" onClick={() => void loadSettings()} className="font-semibold text-sky-300 hover:text-sky-200">Retry</button>
            </div>
          )}
        </section>
      </main>

      <ConfirmDialog
        open={pendingAction !== null}
        title={pendingAction === false ? 'Disable Gemini TTS?' : 'Enable Gemini TTS?'}
        description={pendingAction === false
          ? 'Automatic narration in Analyse will stop sending new requests to Gemini. Previously saved audio will remain available for replay.'
          : 'Automatic narration in Analyse will be allowed to send requests to Gemini again. This may use your Gemini API quota.'}
        confirmLabel={pendingAction === false ? 'Disable Gemini' : 'Enable Gemini'}
        cancelLabel="Keep current setting"
        variant={pendingAction === false ? 'warning' : 'primary'}
        icon={pendingAction === false ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        onConfirm={() => void saveSetting()}
        onCancel={() => {
          if (!saving) setPendingAction(null);
        }}
        isLoading={saving}
      />
    </div>
  );
}
