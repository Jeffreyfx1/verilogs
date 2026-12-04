-- Recovery scan for Paystack deposits that are not credited yet. Does not change balances.
create index if not exists shop_deposits_uncredited
  on shop_deposits (updated_at)
  where status in ('awaiting', 'pending_credit')
     or (status = 'needs_reconciliation' and manual_ref = '' and ledger_ref = '');
