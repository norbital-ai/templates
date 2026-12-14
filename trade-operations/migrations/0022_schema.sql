-- 0022_schema.sql: 23 step(s), from 40c28a81988a2a20f1c42e5f79e58f8530dc61da4c520d09271c2f5e961a8836 to 1cf5127614306d4ea07a78cb43850cf82da1f4b915dddbafcc7ea88bcf8fde83.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:index:orders.orders__ix__6a0fb92f (additive)
-- operational risk: access-exclusive-lock
drop index if exists "orders__ix__6a0fb92f";

-- step drop:index:orders.orders__ix__98ab1533 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "orders__ix__98ab1533";

-- step replace:trigger:orders.store_row_rules (additive)
drop trigger if exists store_row_rules on "orders";

-- step drop:constraint:orders.orders__ck__2a213db2 (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__2a213db2";

-- step drop:constraint:parties.parties__ck__3a63c384 (additive)
-- operational risk: access-exclusive-lock
alter table "parties" drop constraint if exists "parties__ck__3a63c384";

-- step drop:constraint:parties.parties__ck__65bcbdab (additive)
-- operational risk: access-exclusive-lock
alter table "parties" drop constraint if exists "parties__ck__65bcbdab";

-- step drop:notNull:orders.reviewed (additive)
-- operational risk: access-exclusive-lock
alter table "orders" alter column "reviewed" drop not null;

-- step drop:notNull:orders.status (additive)
-- operational risk: access-exclusive-lock
alter table "orders" alter column "status" drop not null;

-- step drop:default:orders.reviewed (additive)
-- operational risk: access-exclusive-lock
alter table "orders" alter column "reviewed" drop default;

-- step drop:default:orders.status (additive)
-- operational risk: access-exclusive-lock
alter table "orders" alter column "status" drop default;

-- step create:column:orders.linked (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "linked" boolean default false;

-- step backfill:orders.linked (backfill)
-- operational risk: writes-blocked, table-scan
update "orders" set "linked" = true where "status" = 'confirmed';

-- step drop:column:orders.reviewed (destructive)
-- accept: drop:column:orders.reviewed
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "reviewed" cascade;

-- step drop:column:orders.status (destructive)
-- accept: drop:column:orders.status
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "status" cascade;

-- step drop:column:parties.credit_days_target (destructive)
-- accept: drop:column:parties.credit_days_target
-- operational risk: access-exclusive-lock
alter table "parties" drop column if exists "credit_days_target" cascade;

-- step drop:column:parties.credit_limit_target (destructive)
-- accept: drop:column:parties.credit_limit_target
-- operational risk: access-exclusive-lock
alter table "parties" drop column if exists "credit_limit_target" cascade;

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"}},"fields":{"archived":{"default":false,"kind":"bool"},"buyer_contact":{"kind":"ref","optional":true,"to":"contacts"},"commission":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount_expression":{"kind":"text","optional":true},"basis_unit":{"kind":"text"},"currency":{"kind":"text"},"effective_on":{"kind":"text"},"eligibility_expression":{"kind":"text","optional":true},"engine_version":{"kind":"text","optional":true},"fixed_rate":{"kind":"text"},"parameters":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"rule_id":{"kind":"text"},"spread_pct":{"kind":"text"}},"kind":"object"}},"currency":{"kind":"currency"},"customer_po_no":{"kind":"text","optional":true},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"document_language":{"default":"en","kind":"enum","values":["en","zh"]},"freight_treatment":{"default":"deduct","kind":"enum","values":["deduct","include"]},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"department_id":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"notes":{"kind":"text","optional":true},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"packaging":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"payment_method":{"kind":"enum","optional":true,"values":["wire_transfer","acceptance_bill"]},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"title":{"kind":"text"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{"delivery_date":{"kind":"date","optional":true},"delivery_place":{"kind":"text","optional":true}},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"valid_from":{"kind":"date","optional":true},"valid_until":{"kind":"date","optional":true},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","title","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:parties (additive)
select fus_history_register('parties','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"address":{"kind":"text","optional":true},"bank_account":{"kind":"text","optional":true},"bank_name":{"kind":"text","optional":true},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"kind":{"kind":"enum","values":["customer","supplier","both"]},"name":{"kind":"text"},"phone":{"format":"phone","kind":"text","optional":true},"profile_notes":{"kind":"text","optional":true},"region":{"kind":"text","optional":true},"related_party":{"default":false,"kind":"bool"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"},"tax_id":{"kind":"text","optional":true}},"record_label":"record.name","search":{"text":["name","external_code","source_number","tax_id"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:credit_snapshots (additive)
select fus_history_register('credit_snapshots','{"audit":true,"computed":{"credit_available":{"expr":{"minus":[{"field":"credit_limit"},{"field":"credit_used"}]},"kind":"decimal","scale":2}},"fields":{"as_of":{"kind":"instant"},"credit_days":{"kind":"int","optional":true},"credit_hold":{"default":false,"kind":"bool"},"credit_limit":{"currency":"currency","kind":"money","optional":true},"credit_used":{"currency":"currency","kind":"money","optional":true},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"party":{"kind":"ref","to":"parties"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"indexes":[{"on":["party"]}],"record_label":"record.party.name","search":{"text":["party","external_code"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:credit_snapshots.credit_days (additive)
-- operational risk: access-exclusive-lock
alter table "credit_snapshots" add column "credit_days" int;

-- step create:notNull:orders.linked (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where "linked" is null' into n;
	if n > 0 then raise exception 'notNull:orders.linked refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" alter column "linked" set not null;

-- step replace:trigger:orders.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "orders" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:orders.orders__ix__cf002ad1 (additive)
-- operational risk: writes-blocked, table-scan
create index "orders__ix__cf002ad1" on "orders" ("direction", "linked", "ordered_on");

-- step create:index:orders.orders__ix__b94d62d6 (additive)
-- operational risk: writes-blocked, table-scan
create index "orders__ix__b94d62d6" on "orders" ("direction", "active", "linked");
