create table if not exists public.voice_engine_settings (
  id smallint primary key check (id = 1),
  gemini_tts_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.voice_engine_settings enable row level security;
revoke all on table public.voice_engine_settings from anon, authenticated, public;
grant select, insert, update on table public.voice_engine_settings to service_role;

insert into public.voice_engine_settings (id, gemini_tts_enabled)
values (1, true)
on conflict (id) do nothing;

comment on table public.voice_engine_settings is 'Server-managed feature switches for TraceFX Lens voice engines. Only service_role may access this table.';
