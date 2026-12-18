-- Flutterwave NGN bank-transfer instructions returned by the charge API.
-- Does not change balances, ledger rows, or existing Paystack deposits.
alter table shop_deposits add column if not exists transfer_account text not null default '';
alter table shop_deposits add column if not exists transfer_bank text not null default '';
alter table shop_deposits add column if not exists transfer_account_name text not null default '';
alter table shop_deposits add column if not exists transfer_expires text not null default '';
alter table shop_deposits add column if not exists transfer_amount integer not null default 0;
alter table shop_deposits add column if not exists transfer_note text not null default '';
alter table shop_deposits add column if not exists verify_attempts integer not null default 0;
