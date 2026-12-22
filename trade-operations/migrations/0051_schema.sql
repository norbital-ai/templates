-- 0051_schema.sql: 31 step(s), from d34534be79f21020899d01edb9ceb53336a517bf26eb14ccb5717678607f8c8b to 9aa6bd8f54005b4d931eb40a17ccba42542f21a65e3b1708c6b1686c45ae9f28.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step replace:index:credit_releases.credit_releases__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "credit_releases__gin__242392e1";

-- step drop:constraint:credit_releases.credit_releases__ck__7490b6c3 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__7490b6c3";

-- step drop:constraint:credit_releases.credit_releases__ck__bbbdf384 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__bbbdf384";

-- step drop:constraint:credit_releases.credit_releases__ck__17488f01 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__17488f01";

-- step drop:constraint:credit_releases.credit_releases__ck__0930c105 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__0930c105";

-- step drop:constraint:orders.orders__ck__9a119358 (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__9a119358";

-- step drop:column:credit_releases.credit_days (destructive)
-- accept: drop:column:credit_releases.credit_days
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "credit_days" cascade;

-- step drop:column:credit_releases.credit_limit (destructive)
-- accept: drop:column:credit_releases.credit_limit
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "credit_limit" cascade;

-- step drop:column:credit_releases.credit_used (destructive)
-- accept: drop:column:credit_releases.credit_used
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "credit_used" cascade;

-- step drop:column:credit_releases.oldest_overdue_bill (destructive)
-- accept: drop:column:credit_releases.oldest_overdue_bill
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "oldest_overdue_bill" cascade;

-- step drop:column:credit_releases.over_limit (destructive)
-- accept: drop:column:credit_releases.over_limit
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "over_limit" cascade;

-- step drop:column:credit_releases.overdue_days (destructive)
-- accept: drop:column:credit_releases.overdue_days
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "overdue_days" cascade;

-- step drop:column:credit_releases.proposed_limit (destructive)
-- accept: drop:column:credit_releases.proposed_limit
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "proposed_limit" cascade;

-- step drop:column:credit_releases.source_oper_date (destructive)
-- accept: drop:column:credit_releases.source_oper_date
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "source_oper_date" cascade;

-- step drop:column:orders.valid_until (destructive)
-- accept: drop:column:orders.valid_until
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "valid_until" cascade;

-- step replace:column:credit_releases.fus_search (backfill)
-- operational risk: access-exclusive-lock, table-rewrite
alter table "credit_releases" drop column if exists fus_search cascade;
alter table "credit_releases" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_credit_releases_2e91f22d"("bill_number"), '') || ' ' || coalesce("bill_number"::text, '') || ' ' || coalesce("delivery_fid"::text, '') || ' ' || coalesce("released_by"::text, ''))) stored;

-- step replace:history:schema:account_entries (additive)
select fus_history_register('account_entries','{"audit":true,"fields":{"currency":{"kind":"currency"},"dated_on":{"kind":"date"},"delivered_on":{"kind":"date","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"due_on":{"kind":"date","optional":true},"external_code":{"hidden":true,"kind":"text"},"kind":{"kind":"enum","values":["invoice","expense","receipt","payment","accrual"]},"offsets":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"against":{"kind":"text"},"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"party":{"kind":"ref","optional":true,"to":"parties"},"reference":{"kind":"text"},"remaining":{"currency":"currency","kind":"money"},"reverses":{"hidden":true,"kind":"text","optional":true},"settled_on":{"kind":"date","optional":true},"settlement":{"kind":"text","optional":true},"settlements":{"hidden":true,"kind":"json","shape":{"fields":{"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"staff_name":{"kind":"text","optional":true},"standalone":{"default":false,"hidden":true,"kind":"bool"}},"indexes":[{"on":["direction","remaining"]},{"on":["direction","settled_on"]},{"on":["party"]},{"on":["order"]}],"record_label":"record.reference","search":{"text":["reference"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"old_stock_days":{"default":[90,180],"kind":"int","many":true},"overdue_days":{"default":[0,30,60,90],"kind":"int","many":true},"remind_days":{"default":14,"kind":"int","max":60,"min":2},"stock_fresh_minutes":{"default":30,"kind":"int","min":1},"validity_months":{"default":3,"kind":"int","max":24,"min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:credit_releases (additive)
select fus_history_register('credit_releases','{"audit":true,"computed":{"status":{"expr":{"when":[{"and":[{"eq":[{"field":"source_status"},"blocked"]},{"eq":[{"field":"approval_status"},"approved"]}]},"approved",{"field":"source_status"}]},"kind":"text"}},"fields":{"ageing_note":{"kind":"text","optional":true},"approval_status":{"default":"none","kind":"enum","values":["none","approved"]},"approved_content_hash":{"hidden":true,"kind":"text","optional":true},"audit_asked_at":{"kind":"instant","optional":true},"bill_amount":{"currency":"currency","kind":"money","optional":true},"bill_number":{"kind":"text"},"bill_on":{"kind":"date","optional":true},"block_reasons":{"kind":"enum","many":true,"optional":true,"values":["over_limit","overdue"]},"content_hash":{"hidden":true,"kind":"text","optional":true},"currency":{"kind":"currency"},"delivery":{"kind":"ref","optional":true,"to":"transactions"},"delivery_fid":{"kind":"text"},"external_code":{"hidden":true,"kind":"text"},"observed_at":{"kind":"instant"},"order":{"kind":"ref","optional":true,"to":"orders"},"party":{"kind":"ref","to":"parties"},"raise_from":{"currency":"currency","kind":"money","optional":true},"raise_to":{"currency":"currency","kind":"money","optional":true},"reason":{"kind":"text","optional":true},"released_at":{"kind":"instant","optional":true},"released_by":{"kind":"text","optional":true},"route":{"kind":"enum","optional":true,"values":["one_time","permanent"]},"settlement_name":{"kind":"text","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_status":{"default":"blocked","kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]}},"record_label":"record.bill_number","search":{"text":["bill_number","delivery_fid","released_by"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"},"unaudited":{"expr":{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"draft"]},"kind":"bool"},"voided":{"expr":{"or":[{"field":"archived"},{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]}]},"kind":"bool"}},"fields":{"ai_remarks":{"kind":"text","optional":true},"archived":{"default":false,"kind":"bool"},"buyer_contact":{"kind":"ref","optional":true,"to":"contacts"},"commission":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount_expression":{"kind":"text","optional":true},"basis_unit":{"kind":"text"},"currency":{"kind":"text"},"effective_on":{"kind":"text"},"eligibility_expression":{"kind":"text","optional":true},"engine_version":{"kind":"text","optional":true},"fixed_rate":{"kind":"text"},"parameters":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"rule_id":{"kind":"text"},"spread_pct":{"kind":"text"}},"kind":"object"}},"contract_remarks":{"kind":"text","optional":true},"currency":{"kind":"currency"},"customer_po_no":{"kind":"text","max":100,"optional":true},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"estimated_delivery_date":{"kind":"date","optional":true},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"owner_name":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"payment_method":{"kind":"enum","optional":true,"values":["wire_transfer","acceptance_bill"]},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_groups (additive)
select fus_history_register('order_groups','{"audit":true,"fields":{"estimated_delivery_date":{"kind":"date"},"label":{"kind":"text","optional":true},"notes":{"kind":"text","optional":true},"order":{"inverse":"groups","kind":"ref","owned":true,"to":"orders"},"sequence":{"default":1,"kind":"int","min":1},"source_key":{"hidden":true,"kind":"text","optional":true}},"indexes":[{"on":["order","estimated_delivery_date"]},{"on":["estimated_delivery_date"]}],"record_label":"(record.label != null ? record.label : ''B'' + string(record.sequence)) + '' ('' + string(record.estimated_delivery_date) + '')''","unique":[{"fields":["order","estimated_delivery_date"],"import_key":true,"name":"one_batch_per_date"}]}'::jsonb);

-- step create:column:account_entries.staff_name (additive)
-- operational risk: access-exclusive-lock
alter table "account_entries" add column "staff_name" text;

-- step create:column:commercial_settings.validity_months (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "validity_months" int default '3'::int;

-- step create:column:credit_releases.raise_from (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "raise_from" numeric;

-- step create:column:credit_releases.raise_to (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "raise_to" numeric;

-- step create:column:order_groups.source_key (additive)
-- operational risk: access-exclusive-lock
alter table "order_groups" add column "source_key" text;

-- step create:notNull:commercial_settings.validity_months (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "validity_months" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.validity_months refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "validity_months" set not null;

-- step create:constraint:commercial_settings.commercial_settings__ck__b82cea2c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where ("validity_months" >= 1 and "validity_months" <= 24) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__b82cea2c refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__b82cea2c" check ("validity_months" >= 1 and "validity_months" <= 24);

-- step create:constraint:credit_releases.credit_releases__ck__2477b79d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where ("raise_from" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("raise_from", fus_minor_units("currency")) = "raise_from") is false' into n;
	if n > 0 then raise exception 'credit_releases__ck__2477b79d refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" add constraint "credit_releases__ck__2477b79d" check ("raise_from" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("raise_from", fus_minor_units("currency")) = "raise_from");

-- step create:constraint:credit_releases.credit_releases__ck__9862dc34 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where ("raise_to" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("raise_to", fus_minor_units("currency")) = "raise_to") is false' into n;
	if n > 0 then raise exception 'credit_releases__ck__9862dc34 refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" add constraint "credit_releases__ck__9862dc34" check ("raise_to" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("raise_to", fus_minor_units("currency")) = "raise_to");

-- step replace:index:credit_releases.credit_releases__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "credit_releases__gin__242392e1" on "credit_releases" using gin (fus_search);
