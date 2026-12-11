-- When a Paystack reference was last verified or retried. Does not change balances or ledger rows.
alter table shop_deposits add column if not exists last_verify_at timestamptz;
alter table shop_deposits add column if not exists last_recover_at timestamptz;
