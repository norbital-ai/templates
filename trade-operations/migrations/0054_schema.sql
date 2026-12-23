-- 0054_schema.sql: 13 step(s), from 26b4140893be0736a994932290f004ff2eb1fb9fe48848179bee14b67ab6446a to bcae8fd5df1f38a47f03f1e69658d19d5add4945ba42f310b7e053e920ce237e.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:function:fus_record_label_selling_limits_0dad4a15 (additive)
create or replace function "fus_record_label_selling_limits_0dad4a15"(text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "sys_team" x WHERE x."id" = label_inputs."team") AS r0 FROM (SELECT $1 AS "team") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:selling_limits.fus_record_label (additive)
create or replace function "fus_record_label_selling_limits_0dad4a15_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_selling_limits_0dad4a15"(new."team"); return new; end $store_label$;

-- step create:table:selling_limits (additive)
create table "selling_limits" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"daily_quantity" numeric not null,
	"team" text not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	constraint "selling_limits__ck__25219c12" check ("daily_quantity" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("daily_quantity", 3) = "daily_quantity" and "daily_quantity" >= 0),
	constraint "selling_limits__uq__fb43d451" unique ("team") deferrable initially immediate
);

-- step create:history:schema:selling_limits (additive)
select fus_history_register('selling_limits','{"audit":true,"fields":{"daily_quantity":{"kind":"decimal","min":0,"scale":3},"team":{"kind":"ref","on_delete":"cascade","to":"sys_team"}},"record_label":"record.team.name","unique":[{"fields":["team"],"name":"one_a_team"}]}'::jsonb);

-- step create:fk:selling_limits.selling_limits__fk__033ab2d9 (additive)
alter table "selling_limits" add constraint "selling_limits__fk__033ab2d9" foreign key ("team") references "sys_team" ("id") on delete cascade on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_logistics','check_alerts','commercial_settings','commission_closings','commission_lines','commission_overrides','commission_rules','commission_runs','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_amendments','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','selling_limits','settlements','source_lot_costs','source_payments','source_purchase_orders','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));

-- step create:trigger:selling_limits.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "selling_limits" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:selling_limits.store_search (additive)
create trigger store_search before insert or update of "team" on "selling_limits" for each row execute function "fus_record_label_selling_limits_0dad4a15_row"();

-- step create:trigger:sys_team.fus_label_cbc47295_insert (additive)
create trigger fus_label_cbc47295_insert after insert on "sys_team" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"team","key":"id","set":"\"fus_record_label_selling_limits_0dad4a15\"(m.\"team\")","table":"selling_limits"}');

-- step create:trigger:sys_team.fus_label_cbc47295_update (additive)
create trigger fus_label_cbc47295_update after update of "name" on "sys_team" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"team","key":"id","set":"\"fus_record_label_selling_limits_0dad4a15\"(m.\"team\")","table":"selling_limits"}');

-- step create:index:selling_limits.selling_limits__gin__242392e1 (additive)
create index "selling_limits__gin__242392e1" on "selling_limits" using gin (fus_search);

-- step create:index:selling_limits.selling_limits__ix__c267c9e9 (additive)
create index "selling_limits__ix__c267c9e9" on "selling_limits" ("team");

-- step create:engine:audit:selling_limits (additive)
drop trigger if exists fus_audit on "selling_limits";
create trigger fus_audit after insert or update or delete on "selling_limits" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["team","sys_team"]]');
