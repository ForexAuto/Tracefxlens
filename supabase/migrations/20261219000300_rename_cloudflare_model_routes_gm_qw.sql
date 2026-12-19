-- Replace the Cloudflare CF1/CF2 route labels with GM/QW.
-- Drop both overlapping signal-history checks: the older check otherwise blocks newer codes.
alter table public.signal_history
  drop constraint if exists chk_signal_history_model_route,
  drop constraint if exists signal_history_model_route_check;

alter table public.signal_history
  add constraint signal_history_model_route_check
  check (model_route is null or model_route in ('GS', 'GA', 'FB', 'GM', 'HY', 'NV1', 'NV2', 'QW'));

alter table public.trace_journal
  drop constraint if exists trace_journal_model_route_check;

alter table public.trace_journal
  add constraint trace_journal_model_route_check
  check (model_route is null or model_route in ('GS', 'GA', 'FB', 'GM', 'HY', 'NV1', 'NV2', 'QW'));
