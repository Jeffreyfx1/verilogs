-- Voice notes and images on complaint replies.
-- Bytes stay in this table. The app does not write them to a public directory.
alter table shop_complaint_messages
  add column if not exists client_key text not null default '';

create unique index if not exists shop_complaint_messages_client_key
  on shop_complaint_messages (complaint_id, author_id, client_key)
  where client_key <> '';

create table if not exists shop_complaint_attachments (
  id text primary key,
  complaint_id text not null references shop_complaints (id),
  message_id text not null references shop_complaint_messages (id),
  kind text not null,
  mime text not null,
  size_bytes integer not null,
  duration_ms integer not null default 0,
  bytes bytea not null,
  created_at timestamptz not null default now()
);

create index if not exists shop_complaint_attachments_message
  on shop_complaint_attachments (message_id);

create index if not exists shop_complaint_attachments_complaint
  on shop_complaint_attachments (complaint_id, created_at);
