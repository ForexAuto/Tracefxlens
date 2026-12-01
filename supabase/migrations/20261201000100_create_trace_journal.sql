create table if not exists public.trace_journal (
  id text primary key,
  source_signal_id text not null unique references public.signal_history(id) on delete cascade,
  pair text not null,
  signal_type text not null check (signal_type in ('BUY','SELL')),
  timeframe text not null,
  model_route text check (model_route is null or model_route in ('PR','FB')),
  payload jsonb not null,
  status text not null default 'OPEN' check (status in ('OPEN','WON','LOST','CLOSED')),
  created_at timestamptz not null default now()
);
create index if not exists idx_trace_journal_created_at on public.trace_journal(created_at desc);
alter table public.trace_journal enable row level security;
drop policy if exists "trace_journal_select_policy" on public.trace_journal;
create policy "trace_journal_select_policy" on public.trace_journal for select to anon, authenticated, service_role using (true);
drop policy if exists "trace_journal_insert_policy" on public.trace_journal;
create policy "trace_journal_insert_policy" on public.trace_journal for insert to anon, authenticated, service_role with check (true);
drop policy if exists "trace_journal_update_policy" on public.trace_journal;
create policy "trace_journal_update_policy" on public.trace_journal for update to anon, authenticated, service_role using (true) with check (true);
drop policy if exists "trace_journal_delete_policy" on public.trace_journal;
create policy "trace_journal_delete_policy" on public.trace_journal for delete to anon, authenticated, service_role using (true);
grant select, insert, update, delete on public.trace_journal to anon, authenticated, service_role;
