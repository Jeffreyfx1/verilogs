-- Active deposit provider is chosen in the admin dashboard and stored here.
-- Existing shop_deposits rows keep their own provider. This does not change balances or ledger rows.
create table if not exists shop_payment_gateway (
  id text primary key,
  provider text not null default 'payscribe',
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);

insert into shop_payment_gateway (id, provider)
values ('active', 'payscribe')
on conflict (id) do nothing;

create table if not exists shop_gateway_checks (
  provider text primary key,
  state text not null default '',
  http integer not null default 0,
  detail text not null default '',
  checked_at timestamptz,
  last_ok_at timestamptz
);

alter table shop_gateway_checks add column if not exists last_ok_at timestamptz;

create index if not exists shop_deposits_provider_gateway_tx on shop_deposits (provider, gateway_tx_id);
