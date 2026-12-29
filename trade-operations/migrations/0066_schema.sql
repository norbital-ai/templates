-- step runtime:functions (backfill)
create or replace function fus_search_fold(value text) returns text language sql immutable strict parallel safe return btrim(regexp_replace(regexp_replace(regexp_replace(lower(case when octet_length(value) = char_length(value) then value else normalize(regexp_replace(normalize(value, NFKD), '[\u0300-\u036F]', '', 'g'), NFKC) end), '[''\u2019]', '', 'g'), '[\x01-\x2f\x3a-\x40\x5b-\x60\x7b-\xbf\xd7\xf7\u2000-\u2BFF\u3000-\u303F\uFE10-\uFE6F\uFF00-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65]+|([\u2E80-\u2FDF\u3040-\u30FF\u3100-\u312F\u3190-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]+)', ' \1 ', 'g'), '\s+', ' ', 'g'));
create or replace function fus_search_terms(value text) returns table(kind text, lexeme text) language plpgsql immutable strict parallel safe set jit = off as $fus_search$ begin return query
with words as (select word from regexp_split_to_table(fus_search_fold(value), ' ') as word where word <> ''),
runs as (select distinct word, fus_search_romanize(word) as readings from words where word ~ '^[\u2E80-\u2FDF\u3040-\u30FF\u3100-\u312F\u3190-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]'),
romanized as (select distinct array_to_string(array(select split_part(reading, ' ', 1) from unnest(fus_search_romanize(word)) with ordinality as t(reading, position) order by position), '') as word from words where word !~ '^[\u2E80-\u2FDF\u3040-\u30FF\u3100-\u312F\u3190-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]' and word ~ '[^\x01-\x7f]'),
latin as (select regexp_replace(translate(replace(replace(word, 'ph', 'f'), 'ck', 'k'), 'cqzx', 'kkss'), '(.)\1+', '\1', 'g') as folded from (select word from words union select word from romanized) as spelled where word ~ '^[a-z]{3,}$')
select 'w', word from words where word !~ '^[\u2E80-\u2FDF\u3040-\u30FF\u3100-\u312F\u3190-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]'
union all select 'a', romanized.word from romanized where romanized.word not in (select word from words)
union all select 's', '#' || left(folded, 1) || regexp_replace(substr(folded, 2), '[aeiouyhw]', '', 'g') from latin
union all select case when position = 1 then 'r' else 'c' end, substr(word, position, 8) from runs, generate_series(1, char_length(word)) as position
union all select 'p', syllable from runs, unnest(readings) as reading, unnest(string_to_array(reading, ' ')) as syllable
union all select 'j', head || tail from runs, generate_series(1, cardinality(readings) - 1) as position, unnest(string_to_array(readings[position], ' ')) as head, unnest(string_to_array(readings[position + 1], ' ')) as tail
union all select 'j', string_agg(split_part(readings[position + step], ' ', 1), '' order by step) from runs, generate_series(1, cardinality(readings) - 2) as position, generate_series(0, least(7, cardinality(readings) - position)) as step group by word, position;
end $fus_search$;

-- 0066_schema.sql: 30 step(s), from 3f8a2f2cf3c6222419972739073a8db999ca04390f937f82501394e8422c1f77 to 0eb7c3431d8e80e8600d9627cc6115fe405829aae9233900fca0bfb86f2527c8.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:constraint:source_purchase_orders.source_purchase_orders__ck__10d0824b (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_orders" drop constraint if exists "source_purchase_orders__ck__10d0824b";

-- step replace:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"delivery_order_days":{"default":3,"kind":"int","max":60,"min":0},"financing_interest_rate_pct":{"default":"12.00","kind":"decimal","max":100,"min":0,"scale":2},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"old_stock_days":{"default":[90,180],"kind":"int","many":true},"overdue_days":{"default":[0,30,60,90],"kind":"int","many":true},"prepayment_days":{"default":3,"kind":"int","max":60,"min":0},"product_hidden_when":{"default":"months_since_last_order >= 12 && months_since_added >= 12","kind":"text"},"product_new_when":{"default":"months_since_added < 1","kind":"text"},"remind_days":{"default":14,"kind":"int","max":60,"min":2},"reservation_release_days":{"default":1,"kind":"int","max":30,"min":0,"optional":true},"stock_fresh_minutes":{"default":30,"kind":"int","min":1},"unfulfilled_po_days":{"default":3,"kind":"int","max":60,"min":0},"unfulfilled_so_days":{"default":3,"kind":"int","max":60,"min":0},"validity_months":{"default":3,"kind":"int","max":24,"min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"},"unaudited":{"expr":{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"draft"]},"kind":"bool"},"voided":{"expr":{"or":[{"field":"archived"},{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]}]},"kind":"bool"}},"fields":{"acceptance_discount_fee":{"kind":"decimal","min":0,"optional":true,"scale":2},"archived":{"default":false,"kind":"bool"},"contact":{"kind":"ref","optional":true,"to":"contacts","was":"buyer_contact"},"contract_remarks":{"kind":"text","optional":true},"currency":{"kind":"currency"},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"estimated_delivery_date":{"kind":"date","optional":true},"estimated_fx_rate":{"kind":"decimal","min":0,"optional":true,"scale":6},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_fee":{"kind":"decimal","min":0,"optional":true,"scale":2},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"other_freight":{"kind":"decimal","min":0,"optional":true,"scale":2},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"owner_name":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"party_order_no":{"kind":"text","max":100,"optional":true,"was":"customer_po_no"},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_groups (additive)
select fus_history_register('order_groups','{"audit":true,"fields":{"arrived_on":{"kind":"date","optional":true},"estimated_delivery_date":{"kind":"date"},"order":{"inverse":"groups","kind":"ref","owned":true,"to":"orders"},"sequence":{"default":1,"kind":"int","min":1},"source_key":{"hidden":true,"kind":"text","optional":true}},"indexes":[{"on":["order","estimated_delivery_date"]},{"on":["estimated_delivery_date"]}],"record_label":"''B'' + string(record.sequence) + '' ('' + string(record.estimated_delivery_date) + '')''","unique":[{"fields":["order","estimated_delivery_date"],"import_key":true,"name":"one_batch_per_date"}]}'::jsonb);

-- step replace:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"computed":{"open_qty":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},0,{"minus":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},"kind":"decimal","scale":3},"remaining_quantity":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},0,{"minus":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},"kind":"decimal","scale":3}},"fields":{"batch_sequence":{"hidden":true,"kind":"int","min":1,"optional":true},"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"group":{"inverse":"lines","kind":"ref","on_delete":"restrict","optional":true,"to":"order_groups"},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"packaging":{"kind":"ref","optional":true,"to":"packagings","where":{"active":{"eq":true}}},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"purchase_order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders","where":{"direction":{"eq":"purchasing"}}},"purchase_order_line":{"kind":"ref","on_delete":"set_null","optional":true,"to":"order_lines"},"purchase_order_no":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"reserved":{"default":0,"kind":"decimal","min":0,"scale":3},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"indexes":[{"on":["product"]},{"on":["remaining_quantity","order"]}],"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:source_purchase_orders (additive)
select fus_history_register('source_purchase_orders','{"audit":true,"fields":{"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"fields":{"amount":{"kind":"text","optional":true},"amount_base":{"kind":"text","optional":true},"currency":{"kind":"text","optional":true},"due_on":{"kind":"date","optional":true},"duty":{"kind":"text","optional":true},"entry_id":{"kind":"text"},"exchange_rate":{"kind":"text","optional":true},"invoice_amount":{"kind":"text","optional":true},"invoice_numbers":{"kind":"text","optional":true},"invoiced_on":{"kind":"date","optional":true},"invoiced_qty":{"kind":"text","optional":true},"last_received_on":{"kind":"date","optional":true},"net_amount":{"kind":"text","optional":true},"note":{"kind":"text","optional":true},"order_id":{"kind":"text"},"order_number":{"kind":"text"},"ordered_on":{"kind":"date"},"paid_amount":{"kind":"text","optional":true},"paid_on":{"kind":"date","optional":true},"payment_status":{"kind":"enum","optional":true,"values":["uninvoiced","unpaid","partial","paid"]},"product_category":{"kind":"text","optional":true},"product_spec":{"kind":"text","optional":true},"quantity":{"kind":"text"},"received_qty":{"kind":"text"},"settlement":{"kind":"text","optional":true},"supplier_id":{"kind":"text","optional":true},"supplier_name":{"kind":"text","optional":true},"tax_paid_on":{"kind":"date","optional":true},"unit":{"kind":"text","optional":true},"unit_price":{"kind":"text","optional":true},"vat_amount":{"kind":"text","optional":true}},"kind":"object","many":true}},"expense_notice":{"kind":"json","optional":true,"shape":{"fields":{"before_start_amount":{"kind":"text"},"before_start_rows":{"kind":"int"},"unattached_amount":{"kind":"text"},"unattached_rows":{"kind":"int"}},"kind":"object"}},"observed_at":{"kind":"instant"},"period":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name + '' · '' + record.period","unique":[{"fields":["source","period"],"import_key":true,"name":"one_per_period"}]}'::jsonb);

-- step replace:history:schema:source_stock_commitments (additive)
select fus_history_register('source_stock_commitments','{"audit":true,"fields":{"entries":{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"delivery_on":{"kind":"date","optional":true},"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"summary_entries":{"kind":"json","optional":true,"shape":{"fields":{"delivery_on":{"kind":"date","optional":true},"direction":{"kind":"enum","values":["out","in"]},"order_count":{"kind":"int"},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}},"record_label":"record.source.name","unique":[{"fields":["source"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step create:column:commercial_settings.financing_interest_rate_pct (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "financing_interest_rate_pct" numeric default '12.00'::numeric;

-- step create:column:orders.logistics_fee (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "logistics_fee" numeric;

-- step create:column:orders.other_freight (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "other_freight" numeric;

-- step create:column:orders.acceptance_discount_fee (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "acceptance_discount_fee" numeric;

-- step create:column:orders.estimated_fx_rate (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "estimated_fx_rate" numeric;

-- step create:column:order_groups.arrived_on (additive)
-- operational risk: access-exclusive-lock
alter table "order_groups" add column "arrived_on" date;

-- step create:column:source_stock_commitments.summary_entries (additive)
-- operational risk: access-exclusive-lock
alter table "source_stock_commitments" add column "summary_entries" jsonb;

-- step create:column:order_lines.purchase_order (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "purchase_order" uuid;

-- step create:column:order_lines.purchase_order_line (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "purchase_order_line" uuid;

-- step data:source_purchase_orders.entries (data)
-- accept: data:source_purchase_orders.entries
-- step check:source_purchase_orders.entries (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_purchase_orders" where "entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"fields":{"amount":{"kind":"text","optional":true},"amount_base":{"kind":"text","optional":true},"currency":{"kind":"text","optional":true},"due_on":{"kind":"date","optional":true},"duty":{"kind":"text","optional":true},"entry_id":{"kind":"text"},"exchange_rate":{"kind":"text","optional":true},"invoice_amount":{"kind":"text","optional":true},"invoice_numbers":{"kind":"text","optional":true},"invoiced_on":{"kind":"date","optional":true},"invoiced_qty":{"kind":"text","optional":true},"last_received_on":{"kind":"date","optional":true},"net_amount":{"kind":"text","optional":true},"note":{"kind":"text","optional":true},"order_id":{"kind":"text"},"order_number":{"kind":"text"},"ordered_on":{"kind":"date"},"paid_amount":{"kind":"text","optional":true},"paid_on":{"kind":"date","optional":true},"payment_status":{"kind":"enum","optional":true,"values":["uninvoiced","unpaid","partial","paid"]},"product_category":{"kind":"text","optional":true},"product_spec":{"kind":"text","optional":true},"quantity":{"kind":"text"},"received_qty":{"kind":"text"},"settlement":{"kind":"text","optional":true},"supplier_id":{"kind":"text","optional":true},"supplier_name":{"kind":"text","optional":true},"tax_paid_on":{"kind":"date","optional":true},"unit":{"kind":"text","optional":true},"unit_price":{"kind":"text","optional":true},"vat_amount":{"kind":"text","optional":true}},"kind":"object","many":true}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_purchase_orders.entries refuses % existing row(s)', n; end if;
end $store$;

-- step create:notNull:commercial_settings.financing_interest_rate_pct (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "financing_interest_rate_pct" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.financing_interest_rate_pct refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "financing_interest_rate_pct" set not null;

-- step create:constraint:commercial_settings.commercial_settings__ck__8d5bf55d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where ("financing_interest_rate_pct" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("financing_interest_rate_pct", 2) = "financing_interest_rate_pct" and "financing_interest_rate_pct" >= 0 and "financing_interest_rate_pct" <= 100) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__8d5bf55d refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__8d5bf55d" check ("financing_interest_rate_pct" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("financing_interest_rate_pct", 2) = "financing_interest_rate_pct" and "financing_interest_rate_pct" >= 0 and "financing_interest_rate_pct" <= 100);

-- step create:constraint:orders.orders__ck__fe226572 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where ("logistics_fee" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("logistics_fee", 2) = "logistics_fee" and "logistics_fee" >= 0) is false' into n;
	if n > 0 then raise exception 'orders__ck__fe226572 refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__fe226572" check ("logistics_fee" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("logistics_fee", 2) = "logistics_fee" and "logistics_fee" >= 0);

-- step create:constraint:orders.orders__ck__7ae9780b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where ("other_freight" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("other_freight", 2) = "other_freight" and "other_freight" >= 0) is false' into n;
	if n > 0 then raise exception 'orders__ck__7ae9780b refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__7ae9780b" check ("other_freight" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("other_freight", 2) = "other_freight" and "other_freight" >= 0);

-- step create:constraint:orders.orders__ck__3cb51a3d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where ("acceptance_discount_fee" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("acceptance_discount_fee", 2) = "acceptance_discount_fee" and "acceptance_discount_fee" >= 0) is false' into n;
	if n > 0 then raise exception 'orders__ck__3cb51a3d refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__3cb51a3d" check ("acceptance_discount_fee" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("acceptance_discount_fee", 2) = "acceptance_discount_fee" and "acceptance_discount_fee" >= 0);

-- step create:constraint:orders.orders__ck__6c31cb51 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where ("estimated_fx_rate" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("estimated_fx_rate", 6) = "estimated_fx_rate" and "estimated_fx_rate" >= 0) is false' into n;
	if n > 0 then raise exception 'orders__ck__6c31cb51 refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__6c31cb51" check ("estimated_fx_rate" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("estimated_fx_rate", 6) = "estimated_fx_rate" and "estimated_fx_rate" >= 0);

-- step create:constraint:order_groups.order_groups__ck__7ecf28e6 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_groups" where (isfinite("arrived_on")) is false' into n;
	if n > 0 then raise exception 'order_groups__ck__7ecf28e6 refuses % existing row(s)', n; end if;
end $store$;
alter table "order_groups" add constraint "order_groups__ck__7ecf28e6" check (isfinite("arrived_on"));

-- step create:constraint:source_purchase_orders.source_purchase_orders__ck__f270ef0b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_purchase_orders" where (("entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"fields":{"amount":{"kind":"text","optional":true},"amount_base":{"kind":"text","optional":true},"currency":{"kind":"text","optional":true},"due_on":{"kind":"date","optional":true},"duty":{"kind":"text","optional":true},"entry_id":{"kind":"text"},"exchange_rate":{"kind":"text","optional":true},"invoice_amount":{"kind":"text","optional":true},"invoice_numbers":{"kind":"text","optional":true},"invoiced_on":{"kind":"date","optional":true},"invoiced_qty":{"kind":"text","optional":true},"last_received_on":{"kind":"date","optional":true},"net_amount":{"kind":"text","optional":true},"note":{"kind":"text","optional":true},"order_id":{"kind":"text"},"order_number":{"kind":"text"},"ordered_on":{"kind":"date"},"paid_amount":{"kind":"text","optional":true},"paid_on":{"kind":"date","optional":true},"payment_status":{"kind":"enum","optional":true,"values":["uninvoiced","unpaid","partial","paid"]},"product_category":{"kind":"text","optional":true},"product_spec":{"kind":"text","optional":true},"quantity":{"kind":"text"},"received_qty":{"kind":"text"},"settlement":{"kind":"text","optional":true},"supplier_id":{"kind":"text","optional":true},"supplier_name":{"kind":"text","optional":true},"tax_paid_on":{"kind":"date","optional":true},"unit":{"kind":"text","optional":true},"unit_price":{"kind":"text","optional":true},"vat_amount":{"kind":"text","optional":true}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_purchase_orders__ck__f270ef0b refuses % existing row(s)', n; end if;
end $store$;
alter table "source_purchase_orders" add constraint "source_purchase_orders__ck__f270ef0b" check (("entries" is null or store_json_valid("entries", '{"kind":"json","shape":{"fields":{"amount":{"kind":"text","optional":true},"amount_base":{"kind":"text","optional":true},"currency":{"kind":"text","optional":true},"due_on":{"kind":"date","optional":true},"duty":{"kind":"text","optional":true},"entry_id":{"kind":"text"},"exchange_rate":{"kind":"text","optional":true},"invoice_amount":{"kind":"text","optional":true},"invoice_numbers":{"kind":"text","optional":true},"invoiced_on":{"kind":"date","optional":true},"invoiced_qty":{"kind":"text","optional":true},"last_received_on":{"kind":"date","optional":true},"net_amount":{"kind":"text","optional":true},"note":{"kind":"text","optional":true},"order_id":{"kind":"text"},"order_number":{"kind":"text"},"ordered_on":{"kind":"date"},"paid_amount":{"kind":"text","optional":true},"paid_on":{"kind":"date","optional":true},"payment_status":{"kind":"enum","optional":true,"values":["uninvoiced","unpaid","partial","paid"]},"product_category":{"kind":"text","optional":true},"product_spec":{"kind":"text","optional":true},"quantity":{"kind":"text"},"received_qty":{"kind":"text"},"settlement":{"kind":"text","optional":true},"supplier_id":{"kind":"text","optional":true},"supplier_name":{"kind":"text","optional":true},"tax_paid_on":{"kind":"date","optional":true},"unit":{"kind":"text","optional":true},"unit_price":{"kind":"text","optional":true},"vat_amount":{"kind":"text","optional":true}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:source_stock_commitments.source_stock_commitments__ck__813606f5 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_stock_commitments" where (("summary_entries" is null or store_json_valid("summary_entries", ''{"kind":"json","optional":true,"shape":{"fields":{"delivery_on":{"kind":"date","optional":true},"direction":{"kind":"enum","values":["out","in"]},"order_count":{"kind":"int"},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_stock_commitments__ck__813606f5 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_stock_commitments" add constraint "source_stock_commitments__ck__813606f5" check (("summary_entries" is null or store_json_valid("summary_entries", '{"kind":"json","optional":true,"shape":{"fields":{"delivery_on":{"kind":"date","optional":true},"direction":{"kind":"enum","values":["out","in"]},"order_count":{"kind":"int"},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:fk:order_lines.order_lines__fk__d6a90f1b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_lines" c where c."purchase_order" is not null and not exists (select 1 from "orders" p where p."id" = c."purchase_order")' into n;
	if n > 0 then raise exception 'order_lines__fk__d6a90f1b refuses % existing row(s)', n; end if;
end $store$;
alter table "order_lines" add constraint "order_lines__fk__d6a90f1b" foreign key ("purchase_order") references "orders" ("id") on delete set null on update restrict;

-- step create:fk:order_lines.order_lines__fk__bc453443 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_lines" c where c."purchase_order_line" is not null and not exists (select 1 from "order_lines" p where p."id" = c."purchase_order_line")' into n;
	if n > 0 then raise exception 'order_lines__fk__bc453443 refuses % existing row(s)', n; end if;
end $store$;
alter table "order_lines" add constraint "order_lines__fk__bc453443" foreign key ("purchase_order_line") references "order_lines" ("id") on delete set null on update restrict;

-- step replace:engine:audit:order_lines (additive)
drop trigger if exists fus_audit on "order_lines";
create trigger fus_audit after insert or update or delete on "order_lines" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["order","orders"]]','[["group","order_groups"],["order","orders"],["packaging","packagings"],["product","products"],["purchase_order","orders"],["purchase_order_line","order_lines"]]');

-- step create:index:order_lines.order_lines__ix__c323e145 (additive)
-- operational risk: writes-blocked, table-scan
create index "order_lines__ix__c323e145" on "order_lines" ("purchase_order");

-- step create:index:order_lines.order_lines__ix__e677b45f (additive)
-- operational risk: writes-blocked, table-scan
create index "order_lines__ix__e677b45f" on "order_lines" ("purchase_order_line");
