-- 0002_schema.sql: 7 step(s), from 4a20e511c320ce9b00ab82e451bffc31422d88a8c3da45f277884daec345d83b to f96e033dbee336ab4c3c9851533cec5a2be832acec39922cc7d3c7c3a1ebf22a.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:source_stock_commitments.source_stock_commitments__ck__95859080 (additive)
-- operational risk: access-exclusive-lock
alter table "source_stock_commitments" drop constraint if exists "source_stock_commitments__ck__95859080";

-- step replace:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"fields":{"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:source_stock_commitments (additive)
select fus_history_register('source_stock_commitments','{"audit":true,"fields":{"entries":{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step create:column:order_lines.shipped_quantity (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "shipped_quantity" numeric;

-- step create:column:order_lines.line_closed (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "line_closed" boolean;

-- step data:source_stock_commitments.entries (data)
-- hazard: the shape of source_stock_commitments.entries changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over source_stock_commitments); the check below counts the rows the new shape still refuses.
-- step check:source_stock_commitments.entries (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_stock_commitments" where "entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_stock_commitments.entries refuses % existing row(s)', n; end if;
end $store$;

-- step create:constraint:order_lines.order_lines__ck__ac49c6e6 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_lines" where ("shipped_quantity" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("shipped_quantity", 3) = "shipped_quantity") is false' into n;
	if n > 0 then raise exception 'order_lines__ck__ac49c6e6 refuses % existing row(s)', n; end if;
end $store$;
alter table "order_lines" add constraint "order_lines__ck__ac49c6e6" check ("shipped_quantity" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("shipped_quantity", 3) = "shipped_quantity");

-- step create:constraint:source_stock_commitments.source_stock_commitments__ck__e196a65b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_stock_commitments" where (("entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_stock_commitments__ck__e196a65b refuses % existing row(s)', n; end if;
end $store$;
alter table "source_stock_commitments" add constraint "source_stock_commitments__ck__e196a65b" check (("entries" is null or store_json_valid("entries", '{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}'::jsonb) is true));

-- Backfill warehouse activity and region display name for already-synced Kingdee warehouses.
update "warehouses" set "active" = false where "group_code" is null and "active" = true;
update "warehouses" set "group_name" = "group_code" where "group_name" is null and "group_code" is not null;
