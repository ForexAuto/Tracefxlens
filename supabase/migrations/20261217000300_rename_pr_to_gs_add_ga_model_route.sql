alter table public.signal_history
  drop constraint if exists chk_signal_history_model_route;
alter table public.signal_history
  add constraint chk_signal_history_model_route
  check (model_route is null or model_route in ('GS', 'GA', 'FB', 'GM', 'HY'));

alter table public.trace_journal
  drop constraint if exists trace_journal_model_route_check;
alter table public.trace_journal
  add constraint trace_journal_model_route_check
  check (model_route is null or model_route in ('GS', 'GA', 'FB', 'GM', 'HY'));

update public.signal_history
set model_route = 'GS'
where model_route = 'PR';

update public.trace_journal
set model_route = case
      when model_route = 'PR' or payload ->> 'modelRoute' = 'PR' then 'GS'
      else model_route
    end,
    payload = case
      when payload ->> 'modelRoute' = 'PR'
        then jsonb_set(payload, '{modelRoute}', '"GS"'::jsonb, false)
      else payload
    end
where model_route = 'PR' or payload ->> 'modelRoute' = 'PR';
