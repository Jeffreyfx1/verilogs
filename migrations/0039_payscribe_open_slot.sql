-- Stops a second click from inserting another open Payscribe deposit.
-- Existing rows stay null, so this does not rewrite balances, ledger rows, or historical providers.
alter table shop_deposits add column if not exists open_slot text;

create unique index if not exists shop_deposits_open_slot_uidx on shop_deposits (open_slot);
