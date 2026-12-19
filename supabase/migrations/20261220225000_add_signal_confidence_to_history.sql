alter table public.signal_history
  add column if not exists signal_confidence integer
  check (signal_confidence between 0 and 100);
