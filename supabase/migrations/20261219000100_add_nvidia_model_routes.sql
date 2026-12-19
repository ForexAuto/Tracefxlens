alter table public.trace_journal
  drop constraint if exists trace_journal_model_route_check;

alter table public.trace_journal
  add constraint trace_journal_model_route_check
  check (model_route is null or model_route in ('GS', 'GA', 'FB', 'GM', 'HY', 'NV1', 'NV2'));
