-- TraceFX Lens — durable, versioned USD news predictions.
-- Run this migration in the Supabase SQL Editor before using AI predictions.

begin;

create table if not exists public.news_predictions (
  id uuid primary key,
  owner_id uuid not null default 'ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid references auth.users(id) on delete restrict,
  event_fingerprint text not null,
  event_id text not null,
  event_title text not null,
  event_timestamp timestamptz not null,
  version integer not null check (version > 0),
  prediction_json jsonb not null check (jsonb_typeof(prediction_json) = 'object'),
  evidence_snapshot jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence_snapshot) = 'object'),
  generated_at timestamptz not null default now(),
  locked_at timestamptz,
  status text not null default 'PREDICTED'
    check (status in ('PREDICTED', 'RELEASED', 'EVALUATED')),
  constraint news_predictions_event_version_unique unique (event_fingerprint, version)
);

create index if not exists idx_news_predictions_event_time
  on public.news_predictions (event_timestamp asc);
create index if not exists idx_news_predictions_generated
  on public.news_predictions (generated_at desc);
create index if not exists idx_news_predictions_fingerprint
  on public.news_predictions (event_fingerprint, version desc);

alter table public.news_predictions enable row level security;
alter table public.news_predictions add column if not exists owner_id uuid default 'ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid;
update public.news_predictions set owner_id='ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid where owner_id is null;
alter table public.news_predictions alter column owner_id set not null;

drop policy if exists "news_predictions_select_policy" on public.news_predictions;
drop policy if exists "news_predictions_insert_policy" on public.news_predictions;
drop policy if exists news_predictions_owner_select on public.news_predictions;
create policy news_predictions_owner_select on public.news_predictions
  for select to authenticated using ((select auth.uid()) = owner_id);
drop policy if exists news_predictions_owner_insert on public.news_predictions;
create policy news_predictions_owner_insert on public.news_predictions
  for insert to authenticated with check ((select auth.uid()) = owner_id);
drop policy if exists news_predictions_owner_update on public.news_predictions;
create policy news_predictions_owner_update on public.news_predictions
  for update to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

-- Forecast rows are append-only: refreshing inserts a new version and never edits
-- an earlier forecast. The release/evaluation workflow will use a separate audit
-- table or a narrowly scoped RPC in a later migration.
create or replace function public.reject_news_prediction_mutation()
returns trigger
language plpgsql
as $
begin
  raise exception 'News prediction versions are immutable; create a new version instead.'
    using errcode = '23514';
end;
$;

drop trigger if exists trg_news_predictions_immutable on public.news_predictions;
create trigger trg_news_predictions_immutable
  before update or delete on public.news_predictions
  for each row execute function public.reject_news_prediction_mutation();

grant select, insert, update on public.news_predictions to authenticated, service_role;
revoke all privileges on public.news_predictions from anon;

comment on table public.news_predictions is
  'Append-only versioned pre-release economic forecasts. Each refresh creates a new version; prior prediction JSON remains unchanged.';

commit;
