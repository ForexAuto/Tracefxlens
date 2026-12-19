alter table public.trace_journal
  drop constraint if exists trace_journal_status_check;

update public.trace_journal
set status = 'PENDING'
where status = 'OPEN'
  and (
    upper(coalesce(payload->>'orderType', '')) in ('BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP')
    or upper(coalesce(payload->>'executionCategory', '')) in ('PENDING LIMIT', 'PENDING STOP')
  );

alter table public.trace_journal
  add constraint trace_journal_status_check
  check (status = any (array['PENDING'::text, 'OPEN'::text, 'WON'::text, 'LOST'::text, 'CLOSED'::text, 'CANCELLED'::text, 'EXPIRED'::text]));
