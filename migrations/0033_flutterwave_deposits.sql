-- Flutterwave wallet deposits. Historical Paystack rows stay provider paystack.
-- Does not change balances, ledger amounts, or existing deposit rows' money fields.
alter table shop_deposits add column if not exists provider text not null default 'paystack';
alter table shop_deposits add column if not exists gateway_tx_id text not null default '';
alter table shop_deposits add column if not exists gateway_ref text not null default '';
alter table shop_deposits add column if not exists gateway_status text not null default '';
alter table shop_deposits add column if not exists payment_type text not null default '';
alter table shop_deposits add column if not exists currency text not null default 'NGN';
alter table shop_deposits add column if not exists verified_amount integer not null default 0;

create index if not exists shop_deposits_provider on shop_deposits (provider, updated_at desc);
