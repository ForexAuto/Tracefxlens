create or replace function public.reject_retired_gm_model_route()
returns trigger
language plpgsql
as $$
begin
  if new.model_route = 'GM' then
    -- Historical GM signals remain readable and may still be logged.
    if tg_table_name = 'trace_journal'
       and exists (
         select 1
         from public.signal_history sh
         where sh.id = new.source_signal_id
           and sh.model_route = 'GM'
       ) then
      return new;
    end if;

    raise exception 'GM is retired and cannot be used for new model-route records.'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_reject_retired_gm_signal_history on public.signal_history;
create trigger trg_reject_retired_gm_signal_history
  before insert or update of model_route on public.signal_history
  for each row
  execute function public.reject_retired_gm_model_route();

drop trigger if exists trg_reject_retired_gm_trace_journal on public.trace_journal;
create trigger trg_reject_retired_gm_trace_journal
  before insert or update of model_route on public.trace_journal
  for each row
  execute function public.reject_retired_gm_model_route();
