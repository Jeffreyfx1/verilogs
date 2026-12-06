insert into shop_log_providers (
  id, name, base_url, api_key, products_path, method, auth_method, api_key_header,
  extra_headers, query_json, body_json, pagination_json, field_map, enabled, currency, usd_rate,
  provider_id, last_status, last_error, last_imported, last_page, updated_at
)
select
  'log_rakibsocials',
  'RakibSocials',
  'https://rakibsocials.com/api/v1',
  '',
  '/products',
  'GET',
  'bearer',
  'Authorization',
  '{}',
  '{}',
  '{}',
  '{"mode":"page","pageParam":"page","pageStart":1,"lastPagePath":"meta.last_page","itemsPath":"products"}',
  '{"id":"id","name":"name","description":"description","image":"image","category":"category.name","subcategory":"subcategory.name","price":"price","stock":"stock","items":"products"}',
  false,
  'NGN',
  0,
  '',
  '',
  '',
  0,
  0,
  ''
where not exists (
  select 1 from shop_log_providers
  where id = 'log_rakibsocials' or base_url ilike '%rakibsocials.com%'
);
