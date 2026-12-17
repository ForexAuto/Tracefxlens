-- Allow the authorized authenticated owner to use the Trace Journal identity sequence.
grant usage, select on sequence public.trace_journal_journal_number_seq to authenticated;
