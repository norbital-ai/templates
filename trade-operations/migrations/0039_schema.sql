-- 0039_schema.sql: 23 step(s), from ad0aa7e0f92bef0727f76105eab9f2328cedd60d9f7334c06c78c04f611b09ab to 7715a62f1b0a4c46a5df0b4fd9d856ceaf97e70334be529581cbe24e17bae6ef.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:credit_releases.credit_releases__ck__1cdc5961 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__1cdc5961";

-- step drop:constraint:credit_releases.credit_releases__ck__b2186d3b (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__b2186d3b";

-- step drop:constraint:credit_releases.credit_releases__ck__029cb170 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__029cb170";

-- step drop:constraint:credit_releases.credit_releases__ck__5be593e4 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__5be593e4";

-- step drop:constraint:credit_releases.credit_releases__ck__bd82f6bc (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__bd82f6bc";

-- step drop:constraint:transactions.transactions__ck__08b51055 (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" drop constraint if exists "transactions__ck__08b51055";

-- step drop:constraint:transactions.transactions__ck__97606d30 (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" drop constraint if exists "transactions__ck__97606d30";

-- step drop:notNull:credit_releases.temp_bump_status (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" alter column "temp_bump_status" drop not null;

-- step drop:default:credit_releases.temp_bump_status (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" alter column "temp_bump_status" drop default;

-- step drop:column:credit_releases.audit_seen_at (destructive)
-- accept: drop:column:credit_releases.audit_seen_at
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "audit_seen_at" cascade;

-- step drop:column:credit_releases.release_log_key (destructive)
-- accept: drop:column:credit_releases.release_log_key
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "release_log_key" cascade;

-- step drop:column:credit_releases.temp_bump_amount (destructive)
-- accept: drop:column:credit_releases.temp_bump_amount
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "temp_bump_amount" cascade;

-- step drop:column:credit_releases.temp_bump_days (destructive)
-- accept: drop:column:credit_releases.temp_bump_days
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "temp_bump_days" cascade;

-- step drop:column:credit_releases.temp_bump_restore (destructive)
-- accept: drop:column:credit_releases.temp_bump_restore
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "temp_bump_restore" cascade;

-- step drop:column:credit_releases.temp_bump_status (destructive)
-- accept: drop:column:credit_releases.temp_bump_status
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "temp_bump_status" cascade;

-- step drop:column:transactions.credit_check (destructive)
-- accept: drop:column:transactions.credit_check
-- operational risk: access-exclusive-lock
alter table "transactions" drop column if exists "credit_check" cascade;

-- step drop:column:transactions.credit_check_detail (destructive)
-- accept: drop:column:transactions.credit_check_detail
-- operational risk: access-exclusive-lock
alter table "transactions" drop column if exists "credit_check_detail" cascade;

-- step drop:column:transactions.credit_checked_at (destructive)
-- accept: drop:column:transactions.credit_checked_at
-- operational risk: access-exclusive-lock
alter table "transactions" drop column if exists "credit_checked_at" cascade;

-- step replace:history:schema:credit_releases (additive)
select fus_history_register('credit_releases','{"audit":true,"computed":{"status":{"expr":{"when":[{"and":[{"eq":[{"field":"source_status"},"blocked"]},{"eq":[{"field":"approval_status"},"approved"]}]},"approved",{"field":"source_status"}]},"kind":"text"}},"fields":{"ageing_note":{"kind":"text","optional":true},"approval_status":{"default":"none","kind":"enum","values":["none","approved"]},"approved_content_hash":{"hidden":true,"kind":"text","optional":true},"audit_asked_at":{"kind":"instant","optional":true},"bill_amount":{"currency":"currency","kind":"money","optional":true},"bill_number":{"kind":"text"},"bill_on":{"kind":"date","optional":true},"block_reasons":{"kind":"enum","many":true,"optional":true,"values":["over_limit","overdue"]},"content_hash":{"hidden":true,"kind":"text","optional":true},"credit_days":{"kind":"int","optional":true},"credit_limit":{"currency":"currency","kind":"money","optional":true},"credit_used":{"currency":"currency","kind":"money","optional":true},"currency":{"kind":"currency"},"delivery":{"kind":"ref","optional":true,"to":"transactions"},"delivery_fid":{"kind":"text"},"external_code":{"hidden":true,"kind":"text"},"observed_at":{"kind":"instant"},"oldest_overdue_bill":{"kind":"text","optional":true},"order":{"kind":"ref","optional":true,"to":"orders"},"over_limit":{"currency":"currency","kind":"money","optional":true},"overdue_days":{"kind":"int","optional":true},"party":{"kind":"ref","to":"parties"},"proposed_limit":{"currency":"currency","kind":"money","optional":true},"reason":{"kind":"text","optional":true},"released_at":{"kind":"instant","optional":true},"released_by":{"kind":"text","optional":true},"route":{"kind":"enum","optional":true,"values":["one_time","permanent"]},"settlement_name":{"kind":"text","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_oper_date":{"hidden":true,"kind":"text","optional":true},"source_status":{"default":"blocked","kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]}},"record_label":"record.bill_number","search":{"text":["bill_number","delivery_fid","oldest_overdue_bill","released_by"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:transactions (additive)
select fus_history_register('transactions','{"audit":true,"fields":{"currency":{"kind":"currency"},"documents":{"kind":"json","optional":true,"shape":{"fields":{"name":{"kind":"text"},"sha256":{"kind":"text"},"url":{"kind":"text"}},"kind":"object","many":true}},"due_on":{"kind":"date","optional":true},"erp_id":{"hidden":true,"kind":"text"},"issued_on":{"kind":"date","optional":true},"items":{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"},"unit_cost":{"kind":"decimal","optional":true,"scale":8},"unit_price":{"kind":"decimal","optional":true,"scale":4}},"kind":"object","many":true}},"kind":{"kind":"enum","values":["invoice","delivery"]},"order":{"inverse":"transactions","kind":"ref","to":"orders"},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant","optional":true},"status":{"default":"issued","kind":"enum","values":["draft","issued","void"]},"total":{"currency":"currency","kind":"money","optional":true}},"indexes":[{"on":["order","kind","status"]},{"on":["kind","status","issued_on"]},{"on":["source","reference"]}],"record_label":"record.reference","search":{"text":["reference","kind"]},"unique":[{"fields":["source","erp_id"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:credit_releases.audit_asked_at (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "audit_asked_at" timestamptz;

-- step create:constraint:credit_releases.credit_releases__ck__c031b818 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where ("source_status" in (''blocked'', ''released'', ''cleared'', ''withdrawn'', ''bypassed'')) is false' into n;
	if n > 0 then raise exception 'credit_releases__ck__c031b818 refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" add constraint "credit_releases__ck__c031b818" check ("source_status" in ('blocked', 'released', 'cleared', 'withdrawn', 'bypassed'));

-- step create:constraint:credit_releases.credit_releases__ck__a4f6331f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where (isfinite("audit_asked_at")) is false' into n;
	if n > 0 then raise exception 'credit_releases__ck__a4f6331f refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" add constraint "credit_releases__ck__a4f6331f" check (isfinite("audit_asked_at"));
