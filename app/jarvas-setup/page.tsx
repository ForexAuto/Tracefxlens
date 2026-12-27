'use client';

import { FormEvent, useState } from 'react';

export default function JarvasSetupPage() {
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [success, setSuccess] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    setSuccess(false);
    try {
      const response = await fetch('/api/telegram/jarvas/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret }),
        cache: 'no-store',
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        throw new Error(result.error || 'Webhook setup failed. Please check the secret and try again.');
      }
      setSuccess(true);
      setMessage('Telegram webhook registered successfully. Open your TRACE JARVAS bot and send /start.');
      setSecret('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Webhook setup failed. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-background px-5 py-10 text-foreground">
      <section className="mx-auto w-full max-w-lg">
        <p className="text-sm font-medium tracking-[0.2em] text-muted-foreground">TRACEFX LENS</p>
        <h1 className="mt-3 text-3xl font-semibold">Connect TRACE JARVAS</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          Enter the exact value saved in Render as TRACE_JARVAS_WEBHOOK_SECRET.
          Your bot token stays on the server and is never requested here.
        </p>
        <form onSubmit={submit} className="mt-8 space-y-4">
          <label htmlFor="webhook-secret" className="block text-sm font-medium">Webhook secret</label>
          <input
            id="webhook-secret"
            type="password"
            autoComplete="off"
            required
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            className="w-full rounded-xl border border-border bg-transparent px-4 py-3 text-base outline-none focus:ring-2 focus:ring-ring"
            placeholder="Paste your Render webhook secret"
          />
          <button
            type="submit"
            disabled={busy || !secret.trim()}
            className="mx-auto block w-fit min-w-40 rounded-xl bg-primary px-5 py-2.5 font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? 'Connecting…' : 'Register Telegram webhook'}
          </button>
        </form>
        {message && (
          <p role="status" className={`mt-5 rounded-xl border p-4 text-sm leading-6 ${success ? 'border-emerald-500/40 text-emerald-600' : 'border-border text-foreground'}`}>
            {message}
          </p>
        )}
        <p className="mt-8 text-xs leading-5 text-muted-foreground">
          This page only registers the Telegram webhook. It does not enable trading or change any TraceFX data.
        </p>
      </section>
    </main>
  );
}
