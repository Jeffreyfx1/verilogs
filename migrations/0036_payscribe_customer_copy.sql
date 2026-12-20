-- Rewrite only the original seed FAQ and announcement sentences.
-- Ledger rows, deposit rows and transaction notes are not updated.
do $$
declare
  raw text;
  current jsonb;
  faqs jsonb;
  posts jsonb;
begin
  select doc into raw from shop_state where id = 'main';
  if raw is null or position('Flutterwave' in raw) = 0 then
    return;
  end if;
  begin
    current := raw::jsonb;
  exception when others then
    raise notice 'payscribe customer copy skipped because shop_state is not json';
    return;
  end;
  if jsonb_typeof(current->'faqs') = 'array' then
    select coalesce(jsonb_agg(
      case
        when item->>'id' = 'f1'
         and item->>'answer' = 'Fund your wallet with Flutterwave, open Virtual numbers, pick a server, choose the service and country, then buy. The number shows up immediately and the SMS code lands on the same card.'
          then jsonb_set(item, '{answer}', to_jsonb('Fund your wallet with Payscribe, open Virtual numbers, pick a server, choose the service and country, then buy. The number shows up immediately and the SMS code lands on the same card.'::text))
        when item->>'id' = 'f5'
         and item->>'answer' = 'Open Fund wallet and pay with Flutterwave. The naira is added after Flutterwave confirms the charge. You also get an in-app notice, and an email when mail is connected.'
          then jsonb_set(item, '{answer}', to_jsonb('Open Fund wallet and pay with Payscribe. The naira is added after Payscribe confirms the charge. You also get an in-app notice, and an email when mail is connected.'::text))
        else item
      end
      order by ord
    ), '[]'::jsonb)
    into faqs
    from jsonb_array_elements(current->'faqs') with ordinality as faq(item, ord);
    current := jsonb_set(current, '{faqs}', faqs);
  end if;
  if jsonb_typeof(current->'announcements') = 'array' then
    select coalesce(jsonb_agg(
      case
        when item->>'id' = 'a1'
         and item->>'title' = 'Pay with Flutterwave'
         and item->>'body' = 'Wallet top-ups go through Flutterwave. The balance updates when the payment is confirmed.'
          then jsonb_set(
            jsonb_set(item, '{title}', to_jsonb('Pay with Payscribe'::text)),
            '{body}',
            to_jsonb('Wallet top-ups go through Payscribe. The balance updates when the payment is confirmed.'::text)
          )
        else item
      end
      order by ord
    ), '[]'::jsonb)
    into posts
    from jsonb_array_elements(current->'announcements') with ordinality as post(item, ord);
    current := jsonb_set(current, '{announcements}', posts);
  end if;
  update shop_state set doc = current::text, updated_at = now() where id = 'main';
end $$;
