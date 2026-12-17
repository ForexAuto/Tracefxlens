alter table public.signal_history
  drop constraint if exists chk_signal_history_model_route;

alter table public.signal_history
  add constraint chk_signal_history_model_route
  check (model_route is null or model_route in ('PR', 'FB', 'GM', 'HY'));

alter table public.trace_journal
  drop constraint if exists trace_journal_model_route_check;

alter table public.trace_journal
  add constraint trace_journal_model_route_check
  check (model_route is null or model_route in ('PR', 'FB', 'GM', 'HY'));
