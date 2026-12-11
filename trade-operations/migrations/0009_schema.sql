-- 0009_schema.sql: 4 step(s), from ad52d21d6925da983dbaa2f22efa82bd006983c23b4bc00db6820d5b140a9d37 to 7824ebf0b3a3bbd0bc1581ef25d5999e10517ca07e9d15acb94c3015e7818920.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:index:products.products__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "products__gin__242392e1";

-- step replace:column:products.fus_search (backfill)
-- operational risk: access-exclusive-lock, table-rewrite
alter table "products" drop column if exists fus_search cascade;
alter table "products" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_products_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, '') || ' ' || coalesce("external_code"::text, '') || ' ' || coalesce("source_number"::text, ''))) stored;

-- step replace:history:schema:products (additive)
select fus_history_register('products','{"audit":true,"check":{"unit_price_nonnegative":{"or":[{"unit_price":{"is_null":true}},{"unit_price":{"gte":"0"}}]}},"fields":{"active":{"default":true,"kind":"bool"},"brand":{"kind":"text","optional":true},"brand_en":{"kind":"text","optional":true},"category":{"kind":"text","optional":true},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"name":{"kind":"text"},"producing_area":{"kind":"text","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"},"spec":{"kind":"text","optional":true},"tax_rate":{"kind":"decimal","max":100,"min":0,"optional":true,"scale":2},"unit":{"kind":"text","optional":true},"unit_price":{"currency":"currency","kind":"money","optional":true,"scale":4}},"record_label":"record.name","search":{"text":["name","external_code","source_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:index:products.products__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "products__gin__242392e1" on "products" using gin (fus_search);
