-- Observations of legacy JSON balances versus the SQL wallet. Inserts only. Never a balance update.
create table if not exists shop_wallet_audit (
  id text primary key,
  user_id text not null,
  email text not null default '',
  json_balance integer not null,
  sql_balance integer,
  ledger_sum integer not null,
  json_txn_sum integer not null default 0,
  unexplained_json_credit integer not null default 0,
  classification text not null,
  funds_changed boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists shop_wallet_audit_user on shop_wallet_audit (user_id, created_at desc);
