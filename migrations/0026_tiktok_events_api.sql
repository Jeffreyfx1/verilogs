-- TikTok Events API delivery, separate from the browser pixel status.
alter table shop_pixel_events add column if not exists api_status text not null default '';
alter table shop_pixel_events add column if not exists api_code text not null default '';
alter table shop_pixel_events add column if not exists api_detail text not null default '';
alter table shop_pixel_events add column if not exists api_at timestamptz;
