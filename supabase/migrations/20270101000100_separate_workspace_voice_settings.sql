alter table public.voice_engine_settings
  add column if not exists analyze_gemini_tts_enabled boolean,
  add column if not exists live_chart_gemini_tts_enabled boolean not null default false;

-- Preserve the existing global preference as the Smart Chart Analysis preference.
-- Live Chart starts disabled so it remains manual-only until explicitly enabled.
update public.voice_engine_settings
set analyze_gemini_tts_enabled = coalesce(analyze_gemini_tts_enabled, gemini_tts_enabled),
    live_chart_gemini_tts_enabled = coalesce(live_chart_gemini_tts_enabled, false),
    updated_at = now()
where id = 1;

alter table public.voice_engine_settings
  alter column analyze_gemini_tts_enabled set default true,
  alter column analyze_gemini_tts_enabled set not null;

comment on column public.voice_engine_settings.analyze_gemini_tts_enabled is
  'Controls automatic Gemini TTS narration for Smart Chart Analysis only.';
comment on column public.voice_engine_settings.live_chart_gemini_tts_enabled is
  'Controls automatic Gemini TTS narration for Live Chart Terminal only.';
