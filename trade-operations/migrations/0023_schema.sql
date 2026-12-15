-- 0023_schema.sql: 18 step(s), from 1cf5127614306d4ea07a78cb43850cf82da1f4b915dddbafcc7ea88bcf8fde83 to afe478f3d3c493737e3d1be82501a72fb484e58106f9ef1aeaa673ddfbe754ae.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: rename: readers of the old name break; the data stays.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step replace:index:orders.orders__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "orders__gin__242392e1";

-- step drop:constraint:orders.orders__ck__4e504d63 (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__4e504d63";

-- step drop:constraint:orders.orders__ck__d0fad340 (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__d0fad340";

-- step drop:constraint:orders.orders__ck__80fce070 (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__80fce070";

-- step drop:notNull:orders.document_language (additive)
-- operational risk: access-exclusive-lock
alter table "orders" alter column "document_language" drop not null;

-- step drop:notNull:orders.title (additive)
-- operational risk: access-exclusive-lock
alter table "orders" alter column "title" drop not null;

-- step drop:default:orders.document_language (additive)
-- operational risk: access-exclusive-lock
alter table "orders" alter column "document_language" drop default;

-- step drop:column:orders.document_language (destructive)
-- accept: drop:column:orders.document_language
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "document_language" cascade;

-- step drop:column:orders.packaging (destructive)
-- accept: drop:column:orders.packaging
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "packaging" cascade;

-- step drop:column:orders.title (destructive)
-- accept: drop:column:orders.title
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "title" cascade;

-- step drop:column:orders.valid_from (destructive)
-- accept: drop:column:orders.valid_from
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "valid_from" cascade;

-- step replace:column:orders.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists fus_search cascade;

-- step rename:orders.notes->contract_remarks (rename)
-- operational risk: access-exclusive-lock
alter table "orders" rename column "notes" to "contract_remarks";

-- step replace:column:orders.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "orders" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_orders_dfa6c159"("number"), '') || ' ' || coalesce("number"::text, '') || ' ' || coalesce("party_name"::text, ''))) stored;

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"}},"fields":{"ai_remarks":{"kind":"text","optional":true},"archived":{"default":false,"kind":"bool"},"buyer_contact":{"kind":"ref","optional":true,"to":"contacts"},"commission":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount_expression":{"kind":"text","optional":true},"basis_unit":{"kind":"text"},"currency":{"kind":"text"},"effective_on":{"kind":"text"},"eligibility_expression":{"kind":"text","optional":true},"engine_version":{"kind":"text","optional":true},"fixed_rate":{"kind":"text"},"parameters":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"rule_id":{"kind":"text"},"spread_pct":{"kind":"text"}},"kind":"object"}},"contract_remarks":{"kind":"text","optional":true,"was":"notes"},"currency":{"kind":"currency"},"customer_po_no":{"kind":"text","optional":true},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"freight_treatment":{"default":"deduct","kind":"enum","values":["deduct","include"]},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"department_id":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"payment_method":{"kind":"enum","optional":true,"values":["wire_transfer","acceptance_bill"]},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{"delivery_date":{"kind":"date","optional":true}},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"valid_until":{"kind":"date","optional":true},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:orders.ai_remarks (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "ai_remarks" text;

-- step data:orders.trade (data)
-- hazard: the shape of orders.trade changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over orders); the check below counts the rows the new shape still refuses.
update "orders"
set
	"delivery_address" = coalesce(nullif(btrim("delivery_address"), ''), nullif(btrim("trade" ->> 'delivery_place'), '')),
	"trade" = "trade" - 'delivery_place'
where "trade" ->> 'kind' = 'domestic' and "trade" ? 'delivery_place';
-- step check:orders.trade (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "orders" where "trade" is null or store_json_valid("trade", ''{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{"delivery_date":{"kind":"date","optional":true}},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of orders.trade refuses % existing row(s)', n; end if;
end $store$;

-- step create:constraint:orders.orders__ck__63a9790d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where (("trade" is null or store_json_valid("trade", ''{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{"delivery_date":{"kind":"date","optional":true}},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'orders__ck__63a9790d refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__63a9790d" check (("trade" is null or store_json_valid("trade", '{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{"delivery_date":{"kind":"date","optional":true}},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}}'::jsonb) is true));

-- step replace:index:orders.orders__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "orders__gin__242392e1" on "orders" using gin (fus_search);
