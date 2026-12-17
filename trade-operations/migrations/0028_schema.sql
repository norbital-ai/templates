-- 0028_schema.sql: 20 step(s), from 51c7bca02df51b1b63237c5fb3c09ca1f5ae14c42f2b0d70535555db77623998 to e4e3ac247ed0edae9c7a8525751b767c2f765e947775ad0f0ac16af6bf989f08.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step create:function:fus_record_label_check_alerts_c1e4961e (additive)
create or replace function "fus_record_label_check_alerts_c1e4961e"(text, text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.j #> ARRAY['check']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['subject']), 'null'::jsonb) AS right_value OFFSET 0) label_1) #>> '{}') AS value FROM (SELECT jsonb_build_object('check', to_jsonb("check"), 'subject', to_jsonb("subject")) AS j FROM (SELECT $1 AS "check", $2 AS "subject") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:check_alerts (additive)
create table "check_alerts" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"check" text not null,
	"subject" text not null,
	"stage" text not null,
	"fus_record_label" text generated always as ("fus_record_label_check_alerts_c1e4961e"("check", "subject")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_check_alerts_c1e4961e"("check", "subject"), ''))) stored,
	constraint "check_alerts__ck__044e5487" check ("check" in ('reminder', 'clash_now', 'clash_coming', 'old_stock', 'old_money')),
	constraint "check_alerts__uq__c126cd82" unique nulls not distinct ("check", "subject")
);

-- step replace:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"freight_treatment":{"default":"deduct","kind":"enum","values":["deduct","include"]},"old_stock_days":{"default":[90,180],"kind":"int","many":true},"overdue_days":{"default":[0,30,60,90],"kind":"int","many":true},"remind_days":{"default":14,"kind":"int","max":60,"min":2},"stock_fresh_minutes":{"default":30,"kind":"int","min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:stock_snapshots (additive)
select fus_history_register('stock_snapshots','{"audit":true,"fields":{"as_of":{"kind":"instant"},"currency":{"kind":"currency","optional":true},"external_code":{"kind":"text"},"lot_number":{"kind":"text","optional":true},"on_hand":{"kind":"decimal","scale":3},"product":{"kind":"ref","to":"products"},"received_on":{"kind":"date","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true},"unit_cost":{"kind":"decimal","optional":true,"scale":8},"warehouse":{"kind":"ref","to":"warehouses"}},"indexes":[{"on":["product","warehouse"]}],"record_label":"record.product.name + '' · '' + record.warehouse.name + (record.lot_number != null ? '' · '' + record.lot_number : '''')","search":{"text":["product","warehouse","lot_number","external_code"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:commercial_settings.remind_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "remind_days" int default '14'::int;

-- step create:column:commercial_settings.old_stock_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "old_stock_days" jsonb default '[90,180]'::jsonb;

-- step create:column:commercial_settings.overdue_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "overdue_days" jsonb default '[0,30,60,90]'::jsonb;

-- step create:column:stock_snapshots.received_on (additive)
-- operational risk: access-exclusive-lock
alter table "stock_snapshots" add column "received_on" date;

-- step create:history:schema:check_alerts (additive)
select fus_history_register('check_alerts','{"audit":true,"fields":{"check":{"kind":"enum","values":["reminder","clash_now","clash_coming","old_stock","old_money"]},"stage":{"kind":"text"},"subject":{"kind":"text"}},"record_label":"record.check + '' · '' + record.subject","unique":[{"fields":["check","subject"],"import_key":true,"name":"one_per_subject"}]}'::jsonb);

-- step create:notNull:commercial_settings.remind_days (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "remind_days" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.remind_days refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "remind_days" set not null;

-- step create:notNull:commercial_settings.old_stock_days (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "old_stock_days" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.old_stock_days refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "old_stock_days" set not null;

-- step create:notNull:commercial_settings.overdue_days (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "overdue_days" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.overdue_days refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "overdue_days" set not null;

-- step create:constraint:commercial_settings.commercial_settings__ck__44503058 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where ("remind_days" >= 2 and "remind_days" <= 60) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__44503058 refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__44503058" check ("remind_days" >= 2 and "remind_days" <= 60);

-- step create:constraint:commercial_settings.commercial_settings__ck__4514626b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where (("old_stock_days" is null or store_json_valid("old_stock_days", ''{"default":[90,180],"kind":"int","many":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__4514626b refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__4514626b" check (("old_stock_days" is null or store_json_valid("old_stock_days", '{"default":[90,180],"kind":"int","many":true}'::jsonb) is true));

-- step create:constraint:commercial_settings.commercial_settings__ck__04a99e84 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where (("overdue_days" is null or store_json_valid("overdue_days", ''{"default":[0,30,60,90],"kind":"int","many":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__04a99e84 refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__04a99e84" check (("overdue_days" is null or store_json_valid("overdue_days", '{"default":[0,30,60,90],"kind":"int","many":true}'::jsonb) is true));

-- step create:constraint:stock_snapshots.stock_snapshots__ck__c88b8d10 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "stock_snapshots" where (isfinite("received_on")) is false' into n;
	if n > 0 then raise exception 'stock_snapshots__ck__c88b8d10 refuses % existing row(s)', n; end if;
end $store$;
alter table "stock_snapshots" add constraint "stock_snapshots__ck__c88b8d10" check (isfinite("received_on"));

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','approval_request','brand_logistics','check_alerts','commercial_settings','commission_payouts','commission_rules','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_amendments','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','settlements','source_lot_costs','source_payables','source_payments','source_purchase_lines','source_purchase_orders','source_receivables','source_sales_lines','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','transactions','user_profiles','warehouses']::text[]));

-- step create:trigger:check_alerts.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "check_alerts" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:check_alerts.check_alerts__gin__242392e1 (additive)
create index "check_alerts__gin__242392e1" on "check_alerts" using gin (fus_search);

-- step create:engine:audit:check_alerts (additive)
drop trigger if exists fus_audit on "check_alerts";
create trigger fus_audit after insert or update or delete on "check_alerts" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');
