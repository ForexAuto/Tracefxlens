create table if not exists public.news_calendar_event_tombstones (
  fingerprint text primary key,
  provider_event_id text,
  deleted_at timestamptz not null default now()
);

create index if not exists news_calendar_event_tombstones_provider_event_id_idx
  on public.news_calendar_event_tombstones (provider_event_id)
  where provider_event_id is not null;

alter table public.news_calendar_event_tombstones enable row level security;
revoke all on table public.news_calendar_event_tombstones from public, anon, authenticated;
grant select, insert, update, delete on table public.news_calendar_event_tombstones to service_role;

create or replace function public.prevent_deleted_news_event_reinsert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1
    from public.news_calendar_event_tombstones tombstone
    where tombstone.fingerprint = new.fingerprint
       or (
         new.provider_event_id is not null
         and tombstone.provider_event_id = new.provider_event_id
       )
  ) then
    return null;
  end if;

  return new;
end;
$$;

drop trigger if exists prevent_deleted_news_event_reinsert on public.news_calendar_events;
create trigger prevent_deleted_news_event_reinsert
before insert or update on public.news_calendar_events
for each row
execute function public.prevent_deleted_news_event_reinsert();

revoke all on function public.prevent_deleted_news_event_reinsert() from public, anon, authenticated;
