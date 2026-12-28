-- 0065_schema.sql: 61 step(s), from f6123617fca99e25d76ed39115a5e23360ec81df49cf110fe2643a29275ba5d0 to 3f8a2f2cf3c6222419972739073a8db999ca04390f937f82501394e8422c1f77.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:trigger:order_changes.store_row_rules (additive)
drop trigger if exists store_row_rules on "order_changes";

-- step drop:index:order_changes.order_changes__gin__7d2c66ec (additive)
-- operational risk: access-exclusive-lock
drop index if exists "order_changes__gin__7d2c66ec";

-- step drop:index:order_changes.order_changes__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "order_changes__gin__242392e1";

-- step drop:index:order_changes.order_changes__ix__b12b4413 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "order_changes__ix__b12b4413";

-- step drop:index:order_changes.order_changes__ix__a439904b (additive)
-- operational risk: access-exclusive-lock
drop index if exists "order_changes__ix__a439904b";

-- step drop:index:order_changes.order_changes__ix__4d0bb674 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "order_changes__ix__4d0bb674";

-- step drop:index:order_changes.order_changes__ix__70da306a (additive)
-- operational risk: access-exclusive-lock
drop index if exists "order_changes__ix__70da306a";

-- step replace:index:commission_rules.commission_rules__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "commission_rules__gin__242392e1";

-- step replace:trigger:credit_releases.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "credit_releases";

-- step replace:trigger:credit_releases.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "credit_releases";

-- step drop:fk:order_changes.order_changes__fk__5daf2920 (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" drop constraint if exists "order_changes__fk__5daf2920";

-- step drop:fk:order_changes.order_changes__fk__fe06bf42 (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" drop constraint if exists "order_changes__fk__fe06bf42";

-- step drop:fk:order_changes.order_changes__fk__0a48e572 (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" drop constraint if exists "order_changes__fk__0a48e572";

-- step drop:fk:order_changes.order_changes__fk__09e9c581 (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" drop constraint if exists "order_changes__fk__09e9c581";

-- step drop:constraint:commission_lines.commission_lines__ck__97ad1b78 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_lines" drop constraint if exists "commission_lines__ck__97ad1b78";

-- step drop:constraint:order_changes.order_changes__ck__7930a0a4 (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" drop constraint if exists "order_changes__ck__7930a0a4";

-- step drop:constraint:order_changes.order_changes__ck__829339a6 (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" drop constraint if exists "order_changes__ck__829339a6";

-- step drop:notNull:order_changes.action (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" alter column "action" drop not null;

-- step drop:notNull:order_changes.facts (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" alter column "facts" drop not null;

-- step drop:notNull:order_changes.silent (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" alter column "silent" drop not null;

-- step drop:default:order_changes.facts (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" alter column "facts" drop default;

-- step drop:default:order_changes.silent (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" alter column "silent" drop default;

-- step drop:column:credit_releases.ageing_note (destructive)
-- accept: drop:column:credit_releases.ageing_note
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "ageing_note" cascade;

-- step drop:column:order_changes.action (destructive)
-- accept: drop:column:order_changes.action
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists "action" cascade;

-- step drop:column:order_changes.facts (destructive)
-- accept: drop:column:order_changes.facts
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists "facts" cascade;

-- step drop:column:order_changes.named (destructive)
-- accept: drop:column:order_changes.named
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists "named" cascade;

-- step drop:column:order_changes.silent (destructive)
-- accept: drop:column:order_changes.silent
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists "silent" cascade;

-- step drop:column:order_changes.subject (destructive)
-- accept: drop:column:order_changes.subject
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists "subject" cascade;

-- step drop:column:order_changes.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists "fus_record_label" cascade;

-- step drop:column:order_changes.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists fus_search cascade;

-- step drop:column:order_changes.by (destructive)
-- accept: drop:column:order_changes.by
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists "by" cascade;

-- step drop:column:order_changes.former_owner (destructive)
-- accept: drop:column:order_changes.former_owner
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists "former_owner" cascade;

-- step drop:column:order_changes.order (destructive)
-- accept: drop:column:order_changes.order
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists "order" cascade;

-- step drop:column:order_changes.release (destructive)
-- accept: drop:column:order_changes.release
-- operational risk: access-exclusive-lock
alter table "order_changes" drop column if exists "release" cascade;

-- step replace:column:commission_rules.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "commission_rules" drop column if exists "fus_record_label" cascade;

-- step replace:column:commission_rules.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "commission_rules" drop column if exists fus_search cascade;

-- step drop:table:order_changes (destructive)
-- accept: drop:table:order_changes
-- operational risk: access-exclusive-lock
drop table if exists "order_changes" cascade;

-- step drop:function:fus_record_label_commission_rules_1c5e4eec (additive)
drop function if exists "fus_record_label_commission_rules_1c5e4eec"(text, date) cascade;

-- step drop:function:fus_record_label_order_changes_e4113442 (additive)
drop function if exists "fus_record_label_order_changes_e4113442"(text) cascade;

-- step create:function:fus_record_label_commission_rules_a3d62cf7 (additive)
create or replace function "fus_record_label_commission_rules_a3d62cf7"(text, date, date) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb((coalesce((label_row.j #> ARRAY['currency']), 'null'::jsonb) #>> '{}')) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['effective_on']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_1) AS left_value, (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['effective_until']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['effective_until']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb(' – '::text) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['effective_until']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_2) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['effective_until']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['effective_until']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS right_value OFFSET 0) label_3) #>> '{}') AS value FROM (SELECT jsonb_build_object('currency', to_jsonb("currency"), 'effective_on', to_jsonb("effective_on"::text), 'effective_until', to_jsonb("effective_until"::text)) AS j FROM (SELECT $1 AS "currency", $2 AS "effective_on", $3 AS "effective_until") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:column:commission_rules.effective_until (additive)
-- operational risk: access-exclusive-lock
alter table "commission_rules" add column "effective_until" date;

-- step replace:column:commission_rules.fus_record_label (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "commission_rules" add column "fus_record_label" text generated always as ("fus_record_label_commission_rules_a3d62cf7"("currency", "effective_on", "effective_until")) stored;

-- step replace:column:commission_rules.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "commission_rules" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_commission_rules_a3d62cf7"("currency", "effective_on", "effective_until"), '') || ' ' || coalesce("basis_unit"::text, ''))) stored;

-- step replace:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"delivery_order_days":{"default":3,"kind":"int","max":60,"min":0},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"old_stock_days":{"default":[90,180],"kind":"int","many":true},"overdue_days":{"default":[0,30,60,90],"kind":"int","many":true},"prepayment_days":{"default":3,"kind":"int","max":60,"min":0},"product_hidden_when":{"default":"months_since_last_order >= 12 && months_since_added >= 12","kind":"text"},"product_new_when":{"default":"months_since_added < 1","kind":"text"},"remind_days":{"default":14,"kind":"int","max":60,"min":2},"reservation_release_days":{"default":1,"kind":"int","max":30,"min":0,"optional":true},"stock_fresh_minutes":{"default":30,"kind":"int","min":1},"unfulfilled_po_days":{"default":3,"kind":"int","max":60,"min":0},"unfulfilled_so_days":{"default":3,"kind":"int","max":60,"min":0},"validity_months":{"default":3,"kind":"int","max":24,"min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:commission_rules (additive)
select fus_history_register('commission_rules','{"audit":true,"check":{"fixed_rate_nonnegative":{"fixed_rate":{"gte":"0"}}},"fields":{"active":{"default":true,"kind":"bool"},"amount_expression":{"default":"basis_quantity * (rule.fixed_rate + max(spread, 0) * rule.spread_pct / 100)","format":"cel","kind":"text"},"basis_unit":{"kind":"text","optional":true},"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"currency":{"kind":"currency"},"effective_on":{"kind":"date"},"effective_until":{"kind":"date","optional":true},"eligibility_expression":{"default":"true","format":"cel","kind":"text"},"fixed_rate":{"currency":"currency","default":"0","kind":"money","scale":4},"paid_by":{"default":"payment_terms","kind":"enum","values":["payment_terms","thirty_days"]},"parameters":{"kind":"json","optional":true,"shape":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true}},"spread_pct":{"default":"0","kind":"decimal","max":100,"min":0,"scale":2}},"record_label":"string(record.currency) + '' · '' + string(record.effective_on) + (record.effective_until != null ? '' – '' + string(record.effective_until) : '''')","search":{"text":["basis_unit"]},"unique":[{"fields":["code","currency","effective_on"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:commission_lines (additive)
select fus_history_register('commission_lines','{"audit":true,"check":{"unresolved_has_no_amount":{"or":[{"amount":{"is_null":true},"status":{"eq":"unresolved"}},{"amount":{"is_null":false},"status":{"ne":"unresolved"}}]}},"fields":{"amount":{"currency":"currency","kind":"money","optional":true},"basis_unit":{"kind":"text","optional":true},"currency":{"kind":"currency"},"days_to_pay":{"kind":"int","optional":true},"due_on":{"kind":"date","optional":true},"floor_net":{"kind":"decimal","optional":true,"scale":8},"invoiced_on":{"kind":"date","optional":true},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"paid_before":{"currency":"currency","kind":"money","optional":true},"period":{"kind":"date","precision":"month"},"product":{"kind":"text","optional":true},"quantity":{"kind":"decimal","optional":true,"scale":3},"reason":{"kind":"enum","optional":true,"values":["paid_late","no_rule_gap","not_eligible","owner_unverified","rule_missing","floor_missing","unit_mismatch","expression_error","due_missing","receipt_unmatched"]},"receipt":{"kind":"text","optional":true},"received":{"currency":"currency","kind":"money","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"spread":{"kind":"decimal","optional":true,"scale":8},"statement":{"inverse":"lines","kind":"ref","owned":true,"to":"commission_statements"},"status":{"kind":"enum","values":["earned","ineligible","unresolved","adjustment"]},"subject":{"hidden":true,"kind":"text"},"unit":{"kind":"text","optional":true}},"indexes":[{"on":["period","subject"]}],"record_label":"record.reference"}'::jsonb);

-- step replace:history:schema:credit_releases (additive)
select fus_history_register('credit_releases','{"audit":true,"computed":{"status":{"expr":{"when":[{"and":[{"eq":[{"field":"source_status"},"blocked"]},{"eq":[{"field":"approval_status"},"approved"]}]},"approved",{"field":"source_status"}]},"kind":"text"}},"fields":{"approval_status":{"default":"none","kind":"enum","values":["none","approved"]},"approved_fids":{"kind":"text","many":true,"optional":true},"approved_hashes":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"fid":{"kind":"text"},"hash":{"kind":"text"}},"kind":"object","many":true}},"audit_asked_at":{"kind":"instant","optional":true},"bill_numbers":{"default":"","kind":"text"},"block_reasons":{"kind":"enum","many":true,"optional":true,"values":["over_limit","overdue"]},"currency":{"kind":"currency"},"deliveries":{"default":[],"kind":"json","shape":{"fields":{"bill_number":{"kind":"text"},"bill_on":{"kind":"text","optional":true},"block_reasons":{"kind":"enum","many":true,"values":["over_limit","overdue"]},"content_hash":{"kind":"text"},"delivery":{"kind":"text","optional":true},"fid":{"kind":"text"},"order":{"kind":"text","optional":true},"order_number":{"kind":"text","optional":true},"released_at":{"kind":"text","optional":true},"released_by":{"kind":"text","optional":true},"status":{"kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]}},"kind":"object","many":true}},"delivery_amounts":{"default":[],"kind":"json","shape":{"fields":{"amount":{"kind":"text"},"fid":{"kind":"text"}},"kind":"object","many":true}},"delivery_count":{"default":0,"kind":"int"},"external_code":{"hidden":true,"kind":"text"},"observed_at":{"kind":"instant"},"party":{"kind":"ref","to":"parties"},"raise_from":{"currency":"currency","kind":"money","optional":true},"raise_to":{"currency":"currency","kind":"money","optional":true},"reason":{"kind":"text","optional":true},"released_at":{"kind":"instant","optional":true},"released_by":{"kind":"text","optional":true},"route":{"kind":"enum","optional":true,"values":["one_time","permanent"]},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_status":{"default":"blocked","kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]},"total_amount":{"currency":"currency","kind":"money","optional":true}},"locks":{"applied_release":{"where":{"source_status":{"in":["released","bypassed"]}}}},"record_label":"record.party.name + (record.bill_numbers != '''' ? '' · '' + record.bill_numbers : '''')","search":{"text":["bill_numbers","released_by","party"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"},{"fields":["source","party"],"name":"one_open_per_party","where":{"source_status":{"eq":"blocked"}}}]}'::jsonb);

-- step create:column:commercial_settings.unfulfilled_so_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "unfulfilled_so_days" int default '3'::int;

-- step create:column:commercial_settings.unfulfilled_po_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "unfulfilled_po_days" int default '3'::int;

-- step create:column:commercial_settings.reservation_release_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "reservation_release_days" int default '1'::int;

-- step create:notNull:commercial_settings.unfulfilled_so_days (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "unfulfilled_so_days" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.unfulfilled_so_days refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "unfulfilled_so_days" set not null;

-- step create:notNull:commercial_settings.unfulfilled_po_days (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "unfulfilled_po_days" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.unfulfilled_po_days refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "unfulfilled_po_days" set not null;

-- step create:constraint:commercial_settings.commercial_settings__ck__d406a7b8 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where ("unfulfilled_so_days" >= 0 and "unfulfilled_so_days" <= 60) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__d406a7b8 refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__d406a7b8" check ("unfulfilled_so_days" >= 0 and "unfulfilled_so_days" <= 60);

-- step create:constraint:commercial_settings.commercial_settings__ck__c536991f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where ("unfulfilled_po_days" >= 0 and "unfulfilled_po_days" <= 60) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__c536991f refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__c536991f" check ("unfulfilled_po_days" >= 0 and "unfulfilled_po_days" <= 60);

-- step create:constraint:commercial_settings.commercial_settings__ck__69dbe297 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where ("reservation_release_days" >= 0 and "reservation_release_days" <= 30) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__69dbe297 refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__69dbe297" check ("reservation_release_days" >= 0 and "reservation_release_days" <= 30);

-- step create:constraint:commission_rules.commission_rules__ck__daddfbc4 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_rules" where (isfinite("effective_until")) is false' into n;
	if n > 0 then raise exception 'commission_rules__ck__daddfbc4 refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_rules" add constraint "commission_rules__ck__daddfbc4" check (isfinite("effective_until"));

-- step create:constraint:commission_lines.commission_lines__ck__1189ad76 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_lines" where ("reason" in (''paid_late'', ''no_rule_gap'', ''not_eligible'', ''owner_unverified'', ''rule_missing'', ''floor_missing'', ''unit_mismatch'', ''expression_error'', ''due_missing'', ''receipt_unmatched'')) is false' into n;
	if n > 0 then raise exception 'commission_lines__ck__1189ad76 refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_lines" add constraint "commission_lines__ck__1189ad76" check ("reason" in ('paid_late', 'no_rule_gap', 'not_eligible', 'owner_unverified', 'rule_missing', 'floor_missing', 'unit_mismatch', 'expression_error', 'due_missing', 'receipt_unmatched'));

-- step replace:index:commission_rules.commission_rules__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "commission_rules__gin__242392e1" on "commission_rules" using gin (fus_search);

-- step replace:trigger:credit_releases.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "credit_releases" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"approval_status":["approval_status"],"approved_fids":["approved_fids"],"approved_hashes":["approved_hashes"],"audit_asked_at":["audit_asked_at"],"bill_numbers":["bill_numbers"],"block_reasons":["block_reasons"],"currency":["currency"],"deliveries":["deliveries"],"delivery_amounts":["delivery_amounts"],"delivery_count":["delivery_count"],"external_code":["external_code"],"observed_at":["observed_at"],"party":["party"],"raise_from":["raise_from"],"raise_to":["raise_to"],"reason":["reason"],"released_at":["released_at"],"released_by":["released_by"],"route":["route"],"source":["source"],"source_status":["source_status"],"total_amount":["total_amount"]},"key":["id"],"locks":[{"constraint":"credit_releases__lock__a5d92722","except":[],"name":"applied_release","sql":"(coalesce(t.\"source_status\" = any(array[''released''::text, ''bypassed''::text]::text[]), false))"}],"parents":[],"states":{}}');

-- step replace:trigger:credit_releases.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "credit_releases" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"approval_status":["approval_status"],"approved_fids":["approved_fids"],"approved_hashes":["approved_hashes"],"audit_asked_at":["audit_asked_at"],"bill_numbers":["bill_numbers"],"block_reasons":["block_reasons"],"currency":["currency"],"deliveries":["deliveries"],"delivery_amounts":["delivery_amounts"],"delivery_count":["delivery_count"],"external_code":["external_code"],"observed_at":["observed_at"],"party":["party"],"raise_from":["raise_from"],"raise_to":["raise_to"],"reason":["reason"],"released_at":["released_at"],"released_by":["released_by"],"route":["route"],"source":["source"],"source_status":["source_status"],"total_amount":["total_amount"]},"key":["id"],"locks":[{"constraint":"credit_releases__lock__a5d92722","except":[],"name":"applied_release","sql":"(coalesce(t.\"source_status\" = any(array[''released''::text, ''bypassed''::text]::text[]), false))"}],"parents":[],"states":{}}');

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_assignments','brands','check_alerts','commercial_settings','commission_closings','commission_lines','commission_overrides','commission_rules','commission_runs','commission_statements','contacts','credit_controls','credit_release_orders','credit_releases','credit_snapshots','document_templates','order_amendments','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','selling_limits','settlements','source_lot_costs','source_payments','source_purchase_orders','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));
