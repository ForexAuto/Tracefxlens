create table if not exists public.jarvas_chat_messages (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  chat_id text not null,
  telegram_message_id text,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) <= 12000),
  summarized boolean not null default false,
  created_at timestamptz not null default now()
);

create unique index if not exists jarvas_chat_messages_user_update_uidx
  on public.jarvas_chat_messages (owner_id, chat_id, telegram_message_id)
  where role = 'user' and telegram_message_id is not null;

create index if not exists jarvas_chat_messages_context_idx
  on public.jarvas_chat_messages (owner_id, chat_id, id desc);

create table if not exists public.jarvas_chat_memory (
  owner_id uuid not null references auth.users(id) on delete cascade,
  chat_id text not null,
  summary text not null default '',
  updated_at timestamptz not null default now(),
  primary key (owner_id, chat_id)
);

alter table public.jarvas_chat_messages enable row level security;
alter table public.jarvas_chat_memory enable row level security;

revoke all on public.jarvas_chat_messages from anon, authenticated;
revoke all on public.jarvas_chat_memory from anon, authenticated;
grant all on public.jarvas_chat_messages to service_role;
grant all on public.jarvas_chat_memory to service_role;
grant usage, select on sequence public.jarvas_chat_messages_id_seq to service_role;

comment on table public.jarvas_chat_messages is 'Private TRACE JARVAS Telegram conversation archive. Service-role access only; messages are retained for conversational continuity.';
comment on table public.jarvas_chat_memory is 'Rolling long-term summary of private TRACE JARVAS Telegram conversation. Service-role access only.';
