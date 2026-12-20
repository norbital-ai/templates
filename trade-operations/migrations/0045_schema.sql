-- 0045_schema.sql: 15 step(s), from be1b270ba3617cfdb9153212fee679e93b8b460987d505e104503343459ff316 to 758154dc21532d7b48daae33e498331973d5823d8430bd58ff5ccc2a7642a922.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:function:fus_record_label_account_entries_adab4a93 (additive)
create or replace function "fus_record_label_account_entries_adab4a93"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['reference']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('reference', to_jsonb("reference")) AS j FROM (SELECT $1 AS "reference") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:account_entries (additive)
create table "account_entries" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"direction" text not null,
	"kind" text not null,
	"reference" text not null,
	"dated_on" date not null,
	"due_on" date,
	"settlement" text,
	"delivered_on" date,
	"currency" text not null,
	"remaining" numeric not null,
	"settled_on" date,
	"settlements" jsonb not null,
	"reverses" text,
	"offsets" jsonb,
	"standalone" boolean default false not null,
	"fus_record_label" text generated always as ("fus_record_label_account_entries_adab4a93"("reference")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_account_entries_adab4a93"("reference"), '') || ' ' || coalesce("reference"::text, ''))) stored,
	"source" text not null,
	"party" uuid,
	"order" uuid,
	constraint "account_entries__ck__107d7293" check ("direction" in ('sales', 'purchasing')),
	constraint "account_entries__ck__9a94f479" check ("kind" in ('invoice', 'expense', 'receipt', 'payment', 'accrual')),
	constraint "account_entries__ck__0e70e78c" check (isfinite("dated_on")),
	constraint "account_entries__ck__b0edcbda" check (isfinite("due_on")),
	constraint "account_entries__ck__ca521eb8" check (isfinite("delivered_on")),
	constraint "account_entries__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "account_entries__ck__53857c1d" check ("remaining" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("remaining", fus_minor_units("currency")) = "remaining"),
	constraint "account_entries__ck__d669d8ca" check (isfinite("settled_on")),
	constraint "account_entries__ck__6d93a9a5" check (("settlements" is null or store_json_valid("settlements", '{"hidden":true,"kind":"json","shape":{"fields":{"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "account_entries__ck__17b25779" check (("offsets" is null or store_json_valid("offsets", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"against":{"kind":"text"},"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "account_entries__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:history:schema:account_entries (additive)
select fus_history_register('account_entries','{"audit":true,"fields":{"currency":{"kind":"currency"},"dated_on":{"kind":"date"},"delivered_on":{"kind":"date","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"due_on":{"kind":"date","optional":true},"external_code":{"hidden":true,"kind":"text"},"kind":{"kind":"enum","values":["invoice","expense","receipt","payment","accrual"]},"offsets":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"against":{"kind":"text"},"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"party":{"kind":"ref","optional":true,"to":"parties"},"reference":{"kind":"text"},"remaining":{"currency":"currency","kind":"money"},"reverses":{"hidden":true,"kind":"text","optional":true},"settled_on":{"kind":"date","optional":true},"settlement":{"kind":"text","optional":true},"settlements":{"hidden":true,"kind":"json","shape":{"fields":{"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"standalone":{"default":false,"hidden":true,"kind":"bool"}},"indexes":[{"on":["direction","remaining"]},{"on":["direction","settled_on"]},{"on":["party"]},{"on":["order"]}],"record_label":"record.reference","search":{"text":["reference"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:fk:account_entries.account_entries__fk__5ddafbd8 (additive)
alter table "account_entries" add constraint "account_entries__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:account_entries.account_entries__fk__33fd37de (additive)
alter table "account_entries" add constraint "account_entries__fk__33fd37de" foreign key ("party") references "parties" ("id") on delete restrict on update restrict;

-- step create:fk:account_entries.account_entries__fk__c7ead3b4 (additive)
alter table "account_entries" add constraint "account_entries__fk__c7ead3b4" foreign key ("order") references "orders" ("id") on delete set null on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_logistics','check_alerts','commercial_settings','commission_payouts','commission_rules','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_amendments','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','settlements','source_lot_costs','source_payables','source_payments','source_purchase_orders','source_receivables','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));

-- step create:trigger:account_entries.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "account_entries" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:account_entries.account_entries__gin__242392e1 (additive)
create index "account_entries__gin__242392e1" on "account_entries" using gin (fus_search);

-- step create:index:account_entries.account_entries__ix__cd2ced31 (additive)
create index "account_entries__ix__cd2ced31" on "account_entries" ("direction", "remaining");

-- step create:index:account_entries.account_entries__ix__c732fb85 (additive)
create index "account_entries__ix__c732fb85" on "account_entries" ("direction", "settled_on");

-- step create:index:account_entries.account_entries__ix__0152d43f (additive)
create index "account_entries__ix__0152d43f" on "account_entries" ("party");

-- step create:index:account_entries.account_entries__ix__4d0bb674 (additive)
create index "account_entries__ix__4d0bb674" on "account_entries" ("order");

-- step create:index:account_entries.account_entries__ix__7703c55b (additive)
create index "account_entries__ix__7703c55b" on "account_entries" ("source");

-- step create:engine:audit:account_entries (additive)
drop trigger if exists fus_audit on "account_entries";
create trigger fus_audit after insert or update or delete on "account_entries" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["party","parties"],["source","sys_integration"]]');
