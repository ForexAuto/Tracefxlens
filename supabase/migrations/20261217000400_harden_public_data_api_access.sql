-- Harden TraceFX Lens public Data API access.
-- Existing data is preserved. The app uses trusted server routes with service_role.

begin;

-- RLS is already enabled on all five application tables. Remove the broad
-- allow-all policies so a future grant cannot silently reopen user data.
drop policy if exists historical_news_releases_insert_policy on public.historical_news_releases;
drop policy if exists historical_news_releases_select_policy on public.historical_news_releases;
drop policy if exists news_prediction_evaluations_insert_policy on public.news_prediction_evaluations;
drop policy if exists news_prediction_evaluations_select_policy on public.news_prediction_evaluations;
drop policy if exists news_predictions_insert_policy on public.news_predictions;
drop policy if exists news_predictions_select_policy on public.news_predictions;
drop policy if exists signal_history_delete_policy on public.signal_history;
drop policy if exists signal_history_insert_policy on public.signal_history;
drop policy if exists signal_history_lock_outcome_policy on public.signal_history;
drop policy if exists signal_history_select_policy on public.signal_history;
drop policy if exists trace_journal_delete_policy on public.trace_journal;
drop policy if exists trace_journal_insert_policy on public.trace_journal;
drop policy if exists trace_journal_select_policy on public.trace_journal;
drop policy if exists trace_journal_update_policy on public.trace_journal;

-- Deny direct table/view/sequence access to public API roles.
revoke all privileges on all tables in schema public from anon, authenticated;
revoke all privileges on all sequences in schema public from anon, authenticated;

-- The server-side service role retains the access required by application APIs.
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select, update on all sequences in schema public to service_role;

-- Protect analytics views against owner-privilege RLS bypass.
alter view public.signal_performance_summary set (security_invoker = true);
alter view public.signal_pair_breakdown set (security_invoker = true);

-- Remove public RPC execution. Trigger helpers are not API endpoints.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.lock_signal_outcome(text, text) to service_role;
revoke execute on function public.rls_auto_enable() from public, anon, authenticated, service_role;

-- The outcome helper does not need SECURITY DEFINER: service_role bypasses RLS.
alter function public.lock_signal_outcome(text, text) security invoker;
alter function public.lock_signal_outcome(text, text) set search_path = pg_catalog;

-- Pin trigger function search paths to prevent object-shadowing attacks.
alter function public.enforce_immutable_signal_history() set search_path = pg_catalog;
alter function public.guard_news_prediction_mutation() set search_path = pg_catalog;
alter function public.normalize_news_prediction_insert() set search_path = pg_catalog;
alter function public.reject_news_prediction_evaluation_mutation() set search_path = pg_catalog;
alter function public.reject_retired_gm_model_route() set search_path = pg_catalog;

-- Future public-schema objects created by postgres must not regain public access.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to service_role;
alter default privileges for role postgres in schema public
  grant usage, select, update on sequences to service_role;
alter default privileges for role postgres in schema public
  grant execute on functions to service_role;

commit;
