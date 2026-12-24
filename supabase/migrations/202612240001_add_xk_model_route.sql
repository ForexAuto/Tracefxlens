-- Register all currently supported model routes in persistent signal and journal records.
alter table public.signal_history drop constraint if exists signal_history_model_route_check;
alter table public.signal_history
  add constraint signal_history_model_route_check
  check (model_route is null or model_route in ('GS', 'GA', 'FB', 'GM', 'HY', 'QW', 'XK'));

alter table public.trace_journal drop constraint if exists trace_journal_model_route_check;
alter table public.trace_journal
  add constraint trace_journal_model_route_check
  check (model_route is null or model_route in ('GS', 'GA', 'FB', 'GM', 'HY', 'QW', 'XK'));
