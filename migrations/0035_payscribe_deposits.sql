-- Payscribe hosted checkout session. Does not change balances, ledger rows, or existing deposits.
alter table shop_deposits add column if not exists checkout_token text not null default '';
alter table shop_deposits add column if not exists checkout_url text not null default '';
