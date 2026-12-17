-- Single-owner TraceFX Lens Auth ownership and RLS.
-- The owner UUID is the manually authorized Supabase Auth account.
-- All existing records are retained and assigned to that account.

begin;

alter table public.signal_history add column if not exists owner_id uuid default 'ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid;
alter table public.trace_journal add column if not exists owner_id uuid default 'ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid;
alter table public.news_predictions add column if not exists owner_id uuid default 'ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid;
alter table public.news_prediction_evaluations add column if not exists owner_id uuid default 'ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid;
alter table public.historical_news_releases add column if not exists owner_id uuid default 'ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid;

update public.signal_history set owner_id='ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid where owner_id is null;
update public.trace_journal set owner_id='ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid where owner_id is null;
update public.news_predictions set owner_id='ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid where owner_id is null;
update public.news_prediction_evaluations e
set owner_id=coalesce(p.owner_id,'ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid)
from public.news_predictions p
where e.prediction_id=p.id and e.owner_id is null;
update public.news_prediction_evaluations set owner_id='ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid where owner_id is null;
update public.historical_news_releases set owner_id='ad5bd25e-84c3-4161-b878-0d1b3c123f2c'::uuid where owner_id is null;

alter table public.signal_history alter column owner_id set not null;
alter table public.trace_journal alter column owner_id set not null;
alter table public.news_predictions alter column owner_id set not null;
alter table public.news_prediction_evaluations alter column owner_id set not null;
alter table public.historical_news_releases alter column owner_id set not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname='signal_history_owner_id_fkey') then
    alter table public.signal_history add constraint signal_history_owner_id_fkey foreign key(owner_id) references auth.users(id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname='trace_journal_owner_id_fkey') then
    alter table public.trace_journal add constraint trace_journal_owner_id_fkey foreign key(owner_id) references auth.users(id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname='news_predictions_owner_id_fkey') then
    alter table public.news_predictions add constraint news_predictions_owner_id_fkey foreign key(owner_id) references auth.users(id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname='news_prediction_evaluations_owner_id_fkey') then
    alter table public.news_prediction_evaluations add constraint news_prediction_evaluations_owner_id_fkey foreign key(owner_id) references auth.users(id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname='historical_news_releases_owner_id_fkey') then
    alter table public.historical_news_releases add constraint historical_news_releases_owner_id_fkey foreign key(owner_id) references auth.users(id) on delete restrict;
  end if;
end $$;

create index if not exists idx_signal_history_owner_created on public.signal_history(owner_id,created_at desc);
create index if not exists idx_trace_journal_owner_created on public.trace_journal(owner_id,created_at desc);
create index if not exists idx_news_predictions_owner_generated on public.news_predictions(owner_id,generated_at desc);
create index if not exists idx_news_prediction_evaluations_owner on public.news_prediction_evaluations(owner_id);
create index if not exists idx_historical_news_releases_owner_event on public.historical_news_releases(owner_id,event_timestamp desc);

create policy signal_history_owner_select on public.signal_history for select to authenticated using ((select auth.uid())=owner_id);
create policy signal_history_owner_insert on public.signal_history for insert to authenticated with check ((select auth.uid())=owner_id);
create policy signal_history_owner_update on public.signal_history for update to authenticated using ((select auth.uid())=owner_id) with check ((select auth.uid())=owner_id);
create policy signal_history_owner_delete on public.signal_history for delete to authenticated using ((select auth.uid())=owner_id);

create policy trace_journal_owner_select on public.trace_journal for select to authenticated using ((select auth.uid())=owner_id);
create policy trace_journal_owner_insert on public.trace_journal for insert to authenticated with check ((select auth.uid())=owner_id);
create policy trace_journal_owner_update on public.trace_journal for update to authenticated using ((select auth.uid())=owner_id) with check ((select auth.uid())=owner_id);
create policy trace_journal_owner_delete on public.trace_journal for delete to authenticated using ((select auth.uid())=owner_id);

create policy news_predictions_owner_select on public.news_predictions for select to authenticated using ((select auth.uid())=owner_id);
create policy news_predictions_owner_insert on public.news_predictions for insert to authenticated with check ((select auth.uid())=owner_id);
create policy news_predictions_owner_update on public.news_predictions for update to authenticated using ((select auth.uid())=owner_id) with check ((select auth.uid())=owner_id);

create policy news_prediction_evaluations_owner_select on public.news_prediction_evaluations for select to authenticated using ((select auth.uid())=owner_id);
create policy news_prediction_evaluations_owner_insert on public.news_prediction_evaluations for insert to authenticated with check ((select auth.uid())=owner_id);

create policy historical_news_releases_owner_select on public.historical_news_releases for select to authenticated using ((select auth.uid())=owner_id);
create policy historical_news_releases_owner_insert on public.historical_news_releases for insert to authenticated with check ((select auth.uid())=owner_id);

grant select,insert,update,delete on public.signal_history to authenticated;
grant select,insert,update,delete on public.trace_journal to authenticated;
grant select,insert,update on public.news_predictions to authenticated;
grant select,insert on public.news_prediction_evaluations to authenticated;
grant select,insert on public.historical_news_releases to authenticated;
grant select on public.signal_performance_summary,public.signal_pair_breakdown to authenticated;
grant execute on function public.lock_signal_outcome(text,text) to authenticated;

commit;
