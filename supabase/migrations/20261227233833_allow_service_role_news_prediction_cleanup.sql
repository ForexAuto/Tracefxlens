-- Keep prediction history immutable for normal app roles while allowing
-- the server-side service_role to perform explicit News Data cleanup.

create or replace function public.guard_news_prediction_mutation()
returns trigger
language plpgsql
set search_path to 'pg_catalog'
as $function$
begin
  if tg_op = 'DELETE' then
    if current_user = 'service_role' then
      return old;
    end if;
    raise exception 'News predictions are append-only; create a new version instead.'
      using errcode = '23514';
  end if;

  -- Payload is immutable.
  if new.id                 is distinct from old.id
  or new.event_fingerprint  is distinct from old.event_fingerprint
  or new.event_id           is distinct from old.event_id
  or new.event_title        is distinct from old.event_title
  or new.event_timestamp    is distinct from old.event_timestamp
  or new.version            is distinct from old.version
  or new.prediction_json    is distinct from old.prediction_json
  or new.evidence_snapshot  is distinct from old.evidence_snapshot
  or new.generated_at       is distinct from old.generated_at
  then
    raise exception 'Forecast payload is immutable; insert a new version instead.'
      using errcode = '23514';
  end if;

  -- Status may only advance.
  if old.status = 'EVALUATED' and new.status <> 'EVALUATED' then
    raise exception 'Cannot transition out of EVALUATED'
      using errcode = '23514';
  end if;
  if old.status = 'RELEASED' and new.status = 'PREDICTED' then
    raise exception 'Cannot transition RELEASED -> PREDICTED'
      using errcode = '23514';
  end if;

  -- locked_at is write-once, and stamped on first release.
  if old.locked_at is not null and new.locked_at is distinct from old.locked_at then
    raise exception 'locked_at is write-once'
      using errcode = '23514';
  end if;
  if new.status in ('RELEASED', 'EVALUATED') and new.locked_at is null then
    new.locked_at := now();
  end if;

  return new;
end;
$function$;

create or replace function public.reject_news_prediction_evaluation_mutation()
returns trigger
language plpgsql
set search_path to 'pg_catalog'
as $function$
begin
  if tg_op = 'DELETE' and current_user = 'service_role' then
    return old;
  end if;

  raise exception 'News prediction evaluations are immutable.'
    using errcode = '23514';
end;
$function$;
