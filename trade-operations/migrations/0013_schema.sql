-- 0013_schema.sql: 11 step(s), from 1020cc28372cac7f89c824ac78021456b7ba8591f9bea35dbb67a935db46fccf to f5984d81f57236135f439311ab3bdd128bcd2776f6eafb6485b3e5b35c9e0742.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"}},"fields":{"archived":{"default":false,"kind":"bool"},"buyer_contact":{"kind":"ref","optional":true,"to":"contacts"},"commission":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount_expression":{"kind":"text","optional":true},"basis_unit":{"kind":"text"},"currency":{"kind":"text"},"effective_on":{"kind":"text"},"eligibility_expression":{"kind":"text","optional":true},"engine_version":{"kind":"text","optional":true},"fixed_rate":{"kind":"text"},"parameters":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"rule_id":{"kind":"text"},"spread_pct":{"kind":"text"}},"kind":"object"}},"currency":{"kind":"currency"},"customer_po_no":{"kind":"text","optional":true},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"document_language":{"default":"en","kind":"enum","values":["en","zh"]},"freight_treatment":{"default":"deduct","kind":"enum","values":["deduct","include"]},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"notes":{"kind":"text","optional":true},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"packaging":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"payment_method":{"kind":"enum","optional":true,"values":["wire_transfer","acceptance_bill"]},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"status":{"initial":"draft","kind":"state","states":{"confirmed":{},"draft":{"to":["confirmed"]}}},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"title":{"kind":"text"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{"delivery_date":{"kind":"date","optional":true},"delivery_place":{"kind":"text","optional":true}},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"valid_from":{"kind":"date","optional":true},"valid_until":{"kind":"date","optional":true},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","status","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","status"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","title","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"computed":{"remaining_quantity":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},0,{"minus":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},"kind":"decimal","scale":3}},"fields":{"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"packaging":{"kind":"ref","optional":true,"to":"packagings","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"purchase_order_no":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"indexes":[{"on":["product"]},{"on":["remaining_quantity","order"]}],"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:orders.open_line_count (backfill)
-- operational risk: access-exclusive-lock
alter table "orders" add column "open_line_count" int default 0;

-- step create:column:orders.unreported_line_count (backfill)
-- operational risk: access-exclusive-lock
alter table "orders" add column "unreported_line_count" int default 0;

-- step create:column:order_lines.remaining_quantity (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "order_lines" add column "remaining_quantity" numeric generated always as (((case when (coalesce("line_closed", false) or ("quantity" <= "shipped_quantity")) then ((0))::numeric else ((("quantity")::numeric - ("shipped_quantity")::numeric))::numeric end))::numeric) stored;

-- step create:backfill:orders.open_line_count (backfill)
-- operational risk: writes-blocked, table-scan
update "orders" p set "open_line_count" = (select count(*)::int from "order_lines" c where c."order" = p.id and (coalesce(c."remaining_quantity" > '0'::numeric, false)));

-- step create:backfill:orders.unreported_line_count (backfill)
-- operational risk: writes-blocked, table-scan
update "orders" p set "unreported_line_count" = (select count(*)::int from "order_lines" c where c."order" = p.id and (c."remaining_quantity" is null));

-- step create:notNull:orders.open_line_count (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where "open_line_count" is null' into n;
	if n > 0 then raise exception 'notNull:orders.open_line_count refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" alter column "open_line_count" set not null;

-- step create:notNull:orders.unreported_line_count (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where "unreported_line_count" is null' into n;
	if n > 0 then raise exception 'notNull:orders.unreported_line_count refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" alter column "unreported_line_count" set not null;

-- step create:index:orders.orders__ix__98ab1533 (additive)
-- operational risk: writes-blocked, table-scan
create index "orders__ix__98ab1533" on "orders" ("direction", "active", "status");

-- step create:index:order_lines.order_lines__ix__85c2a610 (additive)
-- operational risk: writes-blocked, table-scan
create index "order_lines__ix__85c2a610" on "order_lines" ("remaining_quantity", "order");
