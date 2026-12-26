begin;
alter table public.trace_journal
  drop constraint if exists trace_journal_model_route_check;

-- Preserve legacy rows whose original signal no longer contains model attribution.
update public.trace_journal
set model_route = 'UNRECORDED'
where model_route is null or btrim(model_route) = '';

alter table public.trace_journal
  alter column model_route set not null;

alter table public.trace_journal
  add constraint trace_journal_model_route_check
  check (model_route in ('GS', 'GA', 'FB', 'GM', 'HY', 'NV1', 'NV2', 'QW', 'QM', 'UNRECORDED'));

commit;
