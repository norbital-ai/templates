-- 0069_schema.sql: 5 step(s), from 669febe3bcc08d432134f60001120d000394b80e4c4bf54db8a6b30926259d94 to dff6af8bf7d894429dfbe98e15540730493f945f2a479877b78bc6f345f15d6b.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:trigger:orders.store_row_rules (additive)
drop trigger if exists store_row_rules on "orders";

-- step replace:column:orders.payment_time (destructive)
-- accept: replace:column:orders.payment_time
-- operational risk: access-exclusive-lock
alter table "orders" alter column "payment_time" type date using (case when "payment_time" ~ '^\d{4}-\d{2}-\d{2}$' then "payment_time"::date else null end);

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"},"unaudited":{"expr":{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"draft"]},"kind":"bool"},"voided":{"expr":{"or":[{"field":"archived"},{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]}]},"kind":"bool"}},"fields":{"acceptance_discount_fee":{"kind":"decimal","min":0,"optional":true,"scale":2},"archived":{"default":false,"kind":"bool"},"contact":{"kind":"ref","optional":true,"to":"contacts","was":"buyer_contact"},"contract_remarks":{"kind":"text","optional":true},"currency":{"kind":"currency"},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"estimated_delivery_date":{"kind":"date","optional":true},"estimated_fx_rate":{"kind":"decimal","min":0,"optional":true,"scale":6},"internal_memo":{"kind":"text","optional":true},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_fee":{"kind":"decimal","min":0,"optional":true,"scale":2},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"other_freight":{"kind":"decimal","min":0,"optional":true,"scale":2},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"owner_name":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"party_order_no":{"kind":"text","max":100,"optional":true,"was":"customer_po_no"},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"payment_time":{"kind":"date","optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:constraint:orders.orders__ck__3785db2e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where (isfinite("payment_time")) is false' into n;
	if n > 0 then raise exception 'orders__ck__3785db2e refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__3785db2e" check (isfinite("payment_time"));

-- step replace:trigger:orders.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "orders" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');
