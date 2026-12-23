-- 0055_schema.sql: 23 step(s), from bcae8fd5df1f38a47f03f1e69658d19d5add4945ba42f310b7e053e920ce237e to cfc6f6c79332167e318e8ef713a5c44cd792bf4fbef35ae206d5725a323c020f.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:constraint:check_alerts.check_alerts__ck__afd4c7b8 (additive)
-- operational risk: access-exclusive-lock
alter table "check_alerts" drop constraint if exists "check_alerts__ck__afd4c7b8";

-- step create:function:fus_record_label_order_changes_e4113442 (additive)
create or replace function "fus_record_label_order_changes_e4113442"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['action']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('action', to_jsonb("action")) AS j FROM (SELECT $1 AS "action") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:order_changes (additive)
create table "order_changes" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"action" text not null,
	"facts" text[] default '{}'::text[] not null,
	"named" text,
	"fus_record_label" text generated always as ("fus_record_label_order_changes_e4113442"("action")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_order_changes_e4113442"("action"), ''))) stored,
	"by" text,
	"order" uuid,
	"release" uuid,
	"former_owner" text,
	constraint "order_changes__ck__7930a0a4" check ("action" in ('created', 'deleted', 'ended', 'archived', 'restored', 'sent', 'edited', 'over_shipped', 'credit_blocked', 'credit_bypassed', 'credit_approved', 'credit_superseded')),
	constraint "order_changes__ck__829339a6" check (not jsonb_path_exists(to_jsonb("facts"), 'strict $[*] ? (@.type() != "string")'))
);

-- step replace:history:schema:check_alerts (additive)
select fus_history_register('check_alerts','{"audit":true,"fields":{"check":{"kind":"enum","values":["short","reserved_short","old_stock","old_money"]},"stage":{"kind":"text"},"subject":{"kind":"text"}},"record_label":"record.check + '' · '' + record.subject","unique":[{"fields":["check","subject"],"import_key":true,"name":"one_per_subject"}]}'::jsonb);

-- step replace:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"delivery_order_days":{"default":3,"kind":"int","max":60,"min":0},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"old_stock_days":{"default":[90,180],"kind":"int","many":true},"overdue_days":{"default":[0,30,60,90],"kind":"int","many":true},"remind_days":{"default":14,"kind":"int","max":60,"min":2},"stock_fresh_minutes":{"default":30,"kind":"int","min":1},"validity_months":{"default":3,"kind":"int","max":24,"min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:commercial_settings.delivery_order_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "delivery_order_days" int default '3'::int;

-- step create:history:schema:order_changes (additive)
select fus_history_register('order_changes','{"audit":true,"fields":{"action":{"kind":"enum","values":["created","deleted","ended","archived","restored","sent","edited","over_shipped","credit_blocked","credit_bypassed","credit_approved","credit_superseded"]},"by":{"kind":"ref","optional":true,"to":"sys_user"},"facts":{"default":[],"kind":"text","many":true},"former_owner":{"kind":"ref","optional":true,"to":"sys_user"},"named":{"kind":"text","optional":true},"order":{"kind":"ref","on_delete":"cascade","optional":true,"to":"orders"},"release":{"kind":"ref","on_delete":"cascade","optional":true,"to":"credit_releases"}},"record_label":"record.action"}'::jsonb);

-- step create:notNull:commercial_settings.delivery_order_days (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "delivery_order_days" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.delivery_order_days refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "delivery_order_days" set not null;

-- a delivery that is fine is no longer announced, so what was announced of one is forgotten
delete from "check_alerts" where "check" = 'reminder';

-- step create:constraint:check_alerts.check_alerts__ck__38c836ba (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "check_alerts" where ("check" in (''short'', ''reserved_short'', ''old_stock'', ''old_money'')) is false' into n;
	if n > 0 then raise exception 'check_alerts__ck__38c836ba refuses % existing row(s)', n; end if;
end $store$;
alter table "check_alerts" add constraint "check_alerts__ck__38c836ba" check ("check" in ('short', 'reserved_short', 'old_stock', 'old_money'));

-- step create:constraint:commercial_settings.commercial_settings__ck__8abd6210 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where ("delivery_order_days" >= 0 and "delivery_order_days" <= 60) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__8abd6210 refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__8abd6210" check ("delivery_order_days" >= 0 and "delivery_order_days" <= 60);

-- step create:fk:order_changes.order_changes__fk__5daf2920 (additive)
alter table "order_changes" add constraint "order_changes__fk__5daf2920" foreign key ("by") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:order_changes.order_changes__fk__0a48e572 (additive)
alter table "order_changes" add constraint "order_changes__fk__0a48e572" foreign key ("order") references "orders" ("id") on delete cascade on update restrict;

-- step create:fk:order_changes.order_changes__fk__09e9c581 (additive)
alter table "order_changes" add constraint "order_changes__fk__09e9c581" foreign key ("release") references "credit_releases" ("id") on delete cascade on update restrict;

-- step create:fk:order_changes.order_changes__fk__fe06bf42 (additive)
alter table "order_changes" add constraint "order_changes__fk__fe06bf42" foreign key ("former_owner") references "sys_user" ("id") on delete restrict on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_logistics','check_alerts','commercial_settings','commission_closings','commission_lines','commission_overrides','commission_rules','commission_runs','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_amendments','order_changes','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','selling_limits','settlements','source_lot_costs','source_payments','source_purchase_orders','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));

-- step create:trigger:order_changes.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "order_changes" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:order_changes.order_changes__gin__7d2c66ec (additive)
create index "order_changes__gin__7d2c66ec" on "order_changes" using gin ("facts");

-- step create:index:order_changes.order_changes__gin__242392e1 (additive)
create index "order_changes__gin__242392e1" on "order_changes" using gin (fus_search);

-- step create:index:order_changes.order_changes__ix__b12b4413 (additive)
create index "order_changes__ix__b12b4413" on "order_changes" ("by");

-- step create:index:order_changes.order_changes__ix__4d0bb674 (additive)
create index "order_changes__ix__4d0bb674" on "order_changes" ("order");

-- step create:index:order_changes.order_changes__ix__70da306a (additive)
create index "order_changes__ix__70da306a" on "order_changes" ("release");

-- step create:index:order_changes.order_changes__ix__a439904b (additive)
create index "order_changes__ix__a439904b" on "order_changes" ("former_owner");

-- step create:engine:audit:order_changes (additive)
drop trigger if exists fus_audit on "order_changes";
create trigger fus_audit after insert or update or delete on "order_changes" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["by","sys_user"],["former_owner","sys_user"],["order","orders"],["release","credit_releases"]]');
