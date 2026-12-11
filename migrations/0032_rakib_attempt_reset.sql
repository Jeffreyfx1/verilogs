-- Flag old Rakib attempts so they stay on record and no longer act as a product-wide lock.
-- Does not delete rows, does not change shop_balances or shop_ledger, and does not mark an
-- unconfirmed supplier request as failed.
-- A stale in-flight row is moved to needs_review. Its original detail is kept.

alter table shop_idempotency add column if not exists flagged_at timestamptz;

with rakib_products as (
  select p.id
  from shop_products p
  where p.provider_id in (
    select l.provider_id from shop_log_providers l
    where l.provider_id <> '' and l.base_url ilike '%rakibsocials.com%'
    union
    select provider->>'id'
    from shop_state
    cross join lateral jsonb_array_elements(
      coalesce(
        case when left(btrim(doc), 1) = '{' then (doc::jsonb)->'providers' else null end,
        '[]'::jsonb
      )
    ) provider
    where shop_state.id = 'main'
      and coalesce(provider->>'baseUrl', '') ilike '%rakibsocials.com%'
  )
)
update shop_idempotency i
set status = case when i.status = 'started' then 'needs_review' else i.status end,
    flagged_at = coalesce(i.flagged_at, now()),
    detail = case
      when i.detail like '%does not block a new purchase%' then i.detail
      else left(trim(both from i.detail || ' Manual review: outcome was not confirmed with the supplier. This attempt was not sent again and does not block a new purchase.'), 4000)
    end
where (
    i.product_id in (select id from rakib_products)
    or i.detail ilike '%rakib-pending%'
    or i.detail like 'rakib product %'
    or i.detail like 'The supplier did not confirm the order.%'
  )
  and (
    i.status = 'needs_review'
    or (i.status = 'started' and i.created_at < now() - interval '2 minutes')
  );
