-- Rename the xKiro Qwen3.8 Max attribution from XK to QM.
-- Preserve existing history and journal entries while updating their route code.
begin;

alter table public.signal_history
  drop constraint if exists signal_history_model_route_check,
  drop constraint if exists chk_signal_history_model_route;

alter table public.trace_journal
  drop constraint if exists trace_journal_model_route_check;

-- Remove the old XK values before adding the QM-only checks.
update public.signal_history
   set model_route = 'QM'
 where model_route = 'XK';

update public.trace_journal
   set model_route = 'QM',
       payload = case
         when payload ->> 'modelRoute' = 'XK'
           then jsonb_set(payload, '{modelRoute}', '"QM"'::jsonb, true)
         else payload
       end
 where model_route = 'XK'
    or payload ->> 'modelRoute' = 'XK';

alter table public.signal_history
  add constraint signal_history_model_route_check
  check (model_route is null or model_route in ('GS', 'GA', 'FB', 'GM', 'HY', 'QW', 'QM'));

alter table public.trace_journal
  add constraint trace_journal_model_route_check
  check (model_route is null or model_route in ('GS', 'GA', 'FB', 'GM', 'HY', 'QW', 'QM'));

commit;
