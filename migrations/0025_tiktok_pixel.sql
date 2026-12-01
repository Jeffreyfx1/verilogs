-- TikTok browser-pixel dispatch log. No customer secrets are stored.
create table if not exists shop_pixel_events (
  event_id text primary key,
  event_name text not null,
  status text not null,
  path text not null default '',
  value_ngn integer not null default 0,
  content_id text not null default '',
  detail text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists shop_pixel_events_created on shop_pixel_events (created_at desc);
