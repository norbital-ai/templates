-- 0026_schema.sql: 97 step(s), from ea322d9dfe3356d27d511b3600b16b79feb51a57b693b90502a0656043a1ce91 to dad69e73d20d79300f065c2b2582bb58619dd2c17d3d9f29ff3648fc7f3695f6.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:constraint:orders.orders__ck__dea113e2 (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__dea113e2";

-- step drop:constraint:orders.orders__ck__63a9790d (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__63a9790d";

-- step drop:constraint:source_payables.source_payables__ck__d1933f1e (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__ck__d1933f1e";

-- step drop:constraint:source_payables.source_payables__ck__e635bc0b (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__ck__e635bc0b";

-- step drop:constraint:source_receivables.source_receivables__ck__7801b14e (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__ck__7801b14e";

-- step drop:constraint:source_receivables.source_receivables__ck__a8fdb138 (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__ck__a8fdb138";

-- step drop:constraint:source_stock_commitments.source_stock_commitments__ck__e196a65b (additive)
-- operational risk: access-exclusive-lock
alter table "source_stock_commitments" drop constraint if exists "source_stock_commitments__ck__e196a65b";

-- step drop:constraint:transactions.transactions__ck__8a2cc47d (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" drop constraint if exists "transactions__ck__8a2cc47d";

-- step create:function:fus_record_label_brand_logistics_216e2c79 (additive)
create or replace function "fus_record_label_brand_logistics_216e2c79"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['brand']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('brand', to_jsonb("brand")) AS j FROM (SELECT $1 AS "brand") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_order_amendments_667558ac (additive)
create or replace function "fus_record_label_order_amendments_667558ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['field_name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('field_name', to_jsonb("field_name")) AS j FROM (SELECT $1 AS "field_name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_order_groups_f4ec8872 (additive)
create or replace function "fus_record_label_order_groups_f4ec8872"(date, text, int) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['label']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['label']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS TRUE THEN coalesce((label_row.j #> ARRAY['label']), 'null'::jsonb) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['label']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['label']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS FALSE THEN (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb('B'::text) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['sequence']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_0) ELSE 'null'::jsonb END) AS left_value, to_jsonb(' ('::text) AS right_value OFFSET 0) label_1) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['estimated_delivery_date']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_2) AS left_value, to_jsonb(')'::text) AS right_value OFFSET 0) label_3) #>> '{}') AS value FROM (SELECT jsonb_build_object('label', to_jsonb("label"), 'sequence', to_jsonb("sequence"), 'estimated_delivery_date', to_jsonb("estimated_delivery_date"::text)) AS j FROM (SELECT $1 AS "estimated_delivery_date", $2 AS "label", $3 AS "sequence") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_stock_balance_history_7dbd0bca (additive)
create or replace function "fus_record_label_stock_balance_history_7dbd0bca"(date, text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.j #> ARRAY['region_key']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['on_date']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_1) #>> '{}') AS value FROM (SELECT jsonb_build_object('region_key', to_jsonb("region_key"), 'on_date', to_jsonb("on_date"::text)) AS j FROM (SELECT $1 AS "on_date", $2 AS "region_key") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:brand_logistics (additive)
create table "brand_logistics" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"brand" text not null,
	"notes" text,
	"fus_record_label" text generated always as ("fus_record_label_brand_logistics_216e2c79"("brand")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_brand_logistics_216e2c79"("brand"), '') || ' ' || coalesce("brand"::text, ''))) stored,
	"logistics_handler" text not null,
	constraint "brand_logistics__uq__bba0978b" unique ("brand")
);

-- step create:table:order_amendments (additive)
create table "order_amendments" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"version" text not null,
	"changed_on" date not null,
	"changed_by" text,
	"change_type" text not null,
	"scope" text not null,
	"field_name" text not null,
	"item_code" text,
	"item_name" text,
	"line_no" text,
	"before_value" text,
	"after_value" text,
	"reason" text,
	"commercial" boolean default false not null,
	"source_updated_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_order_amendments_667558ac"("field_name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_order_amendments_667558ac"("field_name"), ''))) stored,
	"source" text not null,
	"order" uuid not null,
	constraint "order_amendments__ck__474998d2" check (isfinite("changed_on")),
	constraint "order_amendments__ck__c234725f" check ("change_type" in ('add', 'edit', 'delete')),
	constraint "order_amendments__ck__3f83ff13" check ("scope" in ('header', 'line')),
	constraint "order_amendments__ck__dcfa7025" check (isfinite("source_updated_at")),
	constraint "order_amendments__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:order_groups (additive)
create table "order_groups" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"sequence" int default '1'::int not null,
	"label" text,
	"estimated_delivery_date" date not null,
	"notes" text,
	"fus_record_label" text generated always as ("fus_record_label_order_groups_f4ec8872"("estimated_delivery_date", "label", "sequence")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_order_groups_f4ec8872"("estimated_delivery_date", "label", "sequence"), ''))) stored,
	"order" uuid not null,
	constraint "order_groups__ck__16704c99" check ("sequence" >= 1),
	constraint "order_groups__ck__fd41d461" check (isfinite("estimated_delivery_date")),
	constraint "order_groups__uq__a52c492a" unique nulls not distinct ("order", "estimated_delivery_date")
);

-- step create:table:stock_balance_history (additive)
create table "stock_balance_history" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"region_key" text not null,
	"on_date" date not null,
	"closing_on_hand" numeric not null,
	"unit" text,
	"fus_record_label" text generated always as ("fus_record_label_stock_balance_history_7dbd0bca"("on_date", "region_key")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_stock_balance_history_7dbd0bca"("on_date", "region_key"), ''))) stored,
	"source" text not null,
	"product" uuid not null,
	constraint "stock_balance_history__ck__57a86a05" check (isfinite("on_date")),
	constraint "stock_balance_history__ck__ee7c4a78" check ("closing_on_hand" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("closing_on_hand", 3) = "closing_on_hand"),
	constraint "stock_balance_history__uq__bb3e8e1d" unique nulls not distinct ("source", "product", "region_key", "on_date")
);

-- step replace:history:schema:sys_conversation (additive)
select fus_history_register('sys_conversation','{"fields":{"archived_at":{"kind":"instant","optional":true},"created_at":{"default":{"var":"now"},"kind":"instant"},"envoy":{"kind":"text","optional":true},"inputs":{"default":[],"kind":"json"},"integration":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_integration"},"kind":{"kind":"enum","optional":true,"values":["dm","group","email","task"]},"lease_turn":{"kind":"text","optional":true},"lease_until":{"kind":"instant","optional":true},"model":{"default":"default","kind":"text"},"outputs":{"default":[],"kind":"json"},"owner":{"kind":"text","optional":true},"parent":{"kind":"text","optional":true},"participants":{"kind":"json","optional":true},"plan":{"kind":"json","optional":true},"restart_at":{"kind":"text","optional":true},"restart_from":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"run":{"kind":"text","optional":true},"status":{"default":"idle","kind":"enum","values":["idle","running","stopped"]},"thread":{"kind":"text","optional":true},"title":{"kind":"text","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"indexes":[{"on":["owner","updated_at","id"],"where":{"archived_at":{"is_null":true},"envoy":{"is_null":true},"integration":{"is_null":true},"parent":{"is_null":true},"run":{"is_null":true}}}],"key":"text","record_label":"record.title"}'::jsonb);

-- step replace:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"freight_treatment":{"default":"deduct","kind":"enum","values":["deduct","include"]},"overdue_stale_days":{"default":30,"kind":"int","min":1},"reservation_window_days":{"default":7,"kind":"int","min":1},"stock_fresh_minutes":{"default":30,"kind":"int","min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:credit_releases (additive)
select fus_history_register('credit_releases','{"audit":true,"computed":{"status":{"expr":{"when":[{"and":[{"eq":[{"field":"source_status"},"blocked"]},{"eq":[{"field":"approval_status"},"approved"]}]},"approved",{"field":"source_status"}]},"kind":"text"}},"fields":{"ageing_note":{"kind":"text","optional":true},"approval_status":{"default":"none","kind":"enum","values":["none","approved"]},"approved_content_hash":{"hidden":true,"kind":"text","optional":true},"audit_seen_at":{"hidden":true,"kind":"instant","optional":true},"bill_amount":{"currency":"currency","kind":"money","optional":true},"bill_number":{"kind":"text"},"bill_on":{"kind":"date","optional":true},"block_reasons":{"kind":"enum","many":true,"optional":true,"values":["over_limit","overdue"]},"content_hash":{"hidden":true,"kind":"text","optional":true},"credit_days":{"kind":"int","optional":true},"credit_limit":{"currency":"currency","kind":"money","optional":true},"credit_used":{"currency":"currency","kind":"money","optional":true},"currency":{"kind":"currency"},"delivery":{"kind":"ref","optional":true,"to":"transactions"},"delivery_fid":{"kind":"text"},"external_code":{"hidden":true,"kind":"text"},"observed_at":{"kind":"instant"},"oldest_overdue_bill":{"kind":"text","optional":true},"order":{"kind":"ref","optional":true,"to":"orders"},"over_limit":{"currency":"currency","kind":"money","optional":true},"overdue_days":{"kind":"int","optional":true},"party":{"kind":"ref","to":"parties"},"proposed_limit":{"currency":"currency","kind":"money","optional":true},"reason":{"kind":"text","optional":true},"release_log_key":{"hidden":true,"kind":"text","optional":true},"released_at":{"kind":"instant","optional":true},"released_by":{"kind":"text","optional":true},"route":{"kind":"enum","optional":true,"values":["one_time","permanent"]},"settlement_name":{"kind":"text","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_oper_date":{"hidden":true,"kind":"text","optional":true},"source_status":{"default":"blocked","kind":"enum","values":["blocked","released","cleared","superseded","withdrawn","bypassed"]},"temp_bump_amount":{"currency":"currency","kind":"money","optional":true},"temp_bump_days":{"kind":"int","optional":true},"temp_bump_restore":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"bump_amount":{"kind":"text"},"bump_days":{"kind":"text"},"floor_amount":{"kind":"text"},"floor_days":{"kind":"text"},"party":{"kind":"text"}},"kind":"object"}},"temp_bump_status":{"default":"none","kind":"enum","values":["none","active","restored"]}},"record_label":"record.bill_number","search":{"text":["bill_number","delivery_fid","oldest_overdue_bill","released_by"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"}},"fields":{"ai_remarks":{"kind":"text","optional":true},"archived":{"default":false,"kind":"bool"},"buyer_contact":{"kind":"ref","optional":true,"to":"contacts"},"commission":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount_expression":{"kind":"text","optional":true},"basis_unit":{"kind":"text"},"currency":{"kind":"text"},"effective_on":{"kind":"text"},"eligibility_expression":{"kind":"text","optional":true},"engine_version":{"kind":"text","optional":true},"fixed_rate":{"kind":"text"},"parameters":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"rule_id":{"kind":"text"},"spread_pct":{"kind":"text"}},"kind":"object"}},"contract_remarks":{"kind":"text","optional":true,"was":"notes"},"currency":{"kind":"currency"},"customer_po_no":{"kind":"text","optional":true},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"estimated_delivery_date":{"kind":"date","optional":true},"freight_treatment":{"default":"deduct","kind":"enum","values":["deduct","include"]},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amended_on":{"kind":"date","optional":true},"biller":{"kind":"text","optional":true},"checked_on":{"kind":"date","optional":true},"checker":{"kind":"text","optional":true},"closed":{"kind":"bool"},"department_id":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"owner_name":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"payment_method":{"kind":"enum","optional":true,"values":["wire_transfer","acceptance_bill"]},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"valid_until":{"kind":"date","optional":true},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"computed":{"open_qty":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},0,{"minus":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},"kind":"decimal","scale":3},"remaining_quantity":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},0,{"minus":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},"kind":"decimal","scale":3}},"fields":{"batch_sequence":{"hidden":true,"kind":"int","min":1,"optional":true},"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"group":{"inverse":"lines","kind":"ref","on_delete":"restrict","optional":true,"to":"order_groups"},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"packaging":{"kind":"ref","optional":true,"to":"packagings","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"purchase_order_no":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"reserve_on_approve":{"default":false,"hidden":true,"kind":"bool"},"reserved":{"default":false,"kind":"bool"},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"indexes":[{"on":["product"]},{"on":["remaining_quantity","order"]},{"on":["reserved","product"]}],"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:source_payments (additive)
select fus_history_register('source_payments','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"allocations":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount":{"kind":"decimal","scale":8},"gross":{"kind":"decimal","scale":8},"line":{"kind":"text"}},"kind":"object","many":true}},"amount":{"currency":"currency","kind":"money"},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"invoice":{"kind":"ref","optional":true,"to":"transactions"},"kind":{"kind":"enum","values":["receipt","payment","refund","offset"]},"offset_against":{"kind":"text","optional":true},"order":{"inverse":"source_payments","kind":"ref","to":"orders"},"reference":{"kind":"text"},"settled_on":{"kind":"date"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"}},"indexes":[{"on":["order","active"]},{"on":["invoice","active"]},{"on":["active","settled_on"]}],"record_label":"record.reference","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"},{"fields":["order","reference"],"name":"one_source_receipt_per_order"}]}'::jsonb);

-- step replace:history:schema:transactions (additive)
select fus_history_register('transactions','{"audit":true,"fields":{"credit_check":{"kind":"enum","optional":true,"values":["passed","failed","released","bypassed","unchecked"]},"credit_check_detail":{"kind":"text","optional":true},"credit_checked_at":{"kind":"instant","optional":true},"currency":{"kind":"currency"},"documents":{"kind":"json","optional":true,"shape":{"fields":{"name":{"kind":"text"},"sha256":{"kind":"text"},"url":{"kind":"text"}},"kind":"object","many":true}},"due_on":{"kind":"date","optional":true},"erp_id":{"hidden":true,"kind":"text"},"issued_on":{"kind":"date","optional":true},"items":{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"},"unit_cost":{"kind":"decimal","optional":true,"scale":8},"unit_price":{"kind":"decimal","optional":true,"scale":4}},"kind":"object","many":true}},"kind":{"kind":"enum","values":["invoice","delivery"]},"order":{"inverse":"transactions","kind":"ref","to":"orders"},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant","optional":true},"status":{"default":"issued","kind":"enum","values":["draft","issued","void"]},"total":{"currency":"currency","kind":"money","optional":true}},"indexes":[{"on":["order","kind","status"]},{"on":["kind","status","issued_on"]},{"on":["source","reference"]}],"record_label":"record.reference","search":{"text":["reference","kind"]},"unique":[{"fields":["source","erp_id"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:products (additive)
select fus_history_register('products','{"audit":true,"check":{"unit_price_nonnegative":{"or":[{"unit_price":{"is_null":true}},{"unit_price":{"gte":"0"}}]}},"fields":{"active":{"default":true,"kind":"bool"},"brand":{"kind":"text","optional":true},"brand_en":{"kind":"text","optional":true},"category":{"kind":"text","optional":true},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"name":{"kind":"text"},"producing_area":{"kind":"text","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"},"spec":{"kind":"text","optional":true},"tax_rate":{"kind":"decimal","max":100,"min":0,"optional":true,"scale":2},"unit":{"kind":"text","optional":true},"unit_price":{"currency":"currency","kind":"money","optional":true,"scale":4}},"record_label":"record.name","search":{"text":["name","external_code","source_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:source_payables (additive)
select fus_history_register('source_payables','{"audit":true,"fields":{"accruals":{"kind":"json","optional":true,"shape":{"fields":{"amount":{"kind":"text"},"period":{"kind":"text"}},"kind":"object","many":true}},"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"recent_entries":{"kind":"json","optional":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}},"recent_since":{"kind":"date","optional":true},"shard":{"default":0,"kind":"int"},"shard_count":{"default":1,"kind":"int","min":1},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","shard"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step replace:history:schema:source_receivables (additive)
select fus_history_register('source_receivables','{"audit":true,"fields":{"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true}},"kind":"object"}}},"observed_at":{"kind":"instant"},"recent_entries":{"kind":"json","optional":true,"shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true}},"kind":"object"}}},"recent_since":{"kind":"date","optional":true},"shard":{"default":0,"kind":"int"},"shard_count":{"default":1,"kind":"int","min":1},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","shard"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step replace:history:schema:source_stock_commitments (additive)
select fus_history_register('source_stock_commitments','{"audit":true,"fields":{"entries":{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"delivery_on":{"kind":"date","optional":true},"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step create:column:commercial_settings.reservation_window_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "reservation_window_days" int default '7'::int;

-- step create:column:commercial_settings.overdue_stale_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "overdue_stale_days" int default '30'::int;

-- step create:column:credit_releases.ageing_note (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "ageing_note" text;

-- step create:column:orders.estimated_delivery_date (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "estimated_delivery_date" date;

-- step create:column:orders.owner_name (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "owner_name" text;

-- step create:column:order_lines.batch_sequence (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "batch_sequence" int;

-- step create:column:order_lines.reserved (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "reserved" boolean default false;

-- step create:column:order_lines.reserve_on_approve (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "reserve_on_approve" boolean default false;

-- step create:column:order_lines.open_qty (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "order_lines" add column "open_qty" numeric generated always as (((case when (coalesce("line_closed", false) or ("quantity" <= coalesce(("shipped_quantity")::numeric, ((0))::numeric))) then ((0))::numeric else ((("quantity")::numeric - (coalesce(("shipped_quantity")::numeric, ((0))::numeric))::numeric))::numeric end))::numeric) stored;

-- step create:column:source_payments.offset_against (additive)
-- operational risk: access-exclusive-lock
alter table "source_payments" add column "offset_against" text;

-- step create:column:order_lines.group (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "group" uuid;

-- step create:column:products.logistics_handler (additive)
-- operational risk: access-exclusive-lock
alter table "products" add column "logistics_handler" text;

-- step create:history:schema:brand_logistics (additive)
select fus_history_register('brand_logistics','{"audit":true,"fields":{"brand":{"kind":"text"},"logistics_handler":{"kind":"ref","to":"sys_user","where":{"active":{"eq":true}}},"notes":{"kind":"text","optional":true}},"indexes":[{"on":["logistics_handler"]}],"record_label":"record.brand","search":{"text":["brand"]},"unique":[{"fields":["brand"],"import_key":true,"name":"unique_brand"}]}'::jsonb);

-- step create:history:schema:order_amendments (additive)
select fus_history_register('order_amendments','{"audit":true,"fields":{"after_value":{"kind":"text","optional":true},"before_value":{"kind":"text","optional":true},"change_type":{"kind":"enum","values":["add","edit","delete"]},"changed_by":{"kind":"text","optional":true},"changed_on":{"kind":"date"},"commercial":{"default":false,"kind":"bool"},"external_code":{"hidden":true,"kind":"text"},"field_name":{"kind":"text"},"item_code":{"kind":"text","optional":true},"item_name":{"kind":"text","optional":true},"line_no":{"kind":"text","optional":true},"order":{"inverse":"amendments","kind":"ref","to":"orders"},"reason":{"kind":"text","optional":true},"scope":{"kind":"enum","values":["header","line"]},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"},"version":{"kind":"text"}},"indexes":[{"on":["order","changed_on"]}],"record_label":"record.field_name","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:order_groups (additive)
select fus_history_register('order_groups','{"audit":true,"fields":{"estimated_delivery_date":{"kind":"date"},"label":{"kind":"text","optional":true},"notes":{"kind":"text","optional":true},"order":{"inverse":"groups","kind":"ref","owned":true,"to":"orders"},"sequence":{"default":1,"kind":"int","min":1}},"indexes":[{"on":["order","estimated_delivery_date"]},{"on":["estimated_delivery_date"]}],"record_label":"(record.label != null ? record.label : ''B'' + string(record.sequence)) + '' ('' + string(record.estimated_delivery_date) + '')''","unique":[{"fields":["order","estimated_delivery_date"],"import_key":true,"name":"one_batch_per_date"}]}'::jsonb);

-- step create:history:schema:stock_balance_history (additive)
select fus_history_register('stock_balance_history','{"audit":true,"fields":{"closing_on_hand":{"kind":"decimal","scale":3},"on_date":{"kind":"date"},"product":{"kind":"ref","to":"products"},"region_key":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true}},"indexes":[{"on":["source","product","region_key","on_date"]}],"record_label":"record.region_key + '' · '' + string(record.on_date)","unique":[{"fields":["source","product","region_key","on_date"],"import_key":true,"name":"one_per_pool_day"}]}'::jsonb);

-- step data:orders.trade (data)
-- hazard: the shape of orders.trade changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over orders); the check below counts the rows the new shape still refuses.
update "orders"
set
	"estimated_delivery_date" = coalesce(
		"estimated_delivery_date",
		case
			when "trade" ->> 'kind' = 'domestic' and nullif(btrim("trade" ->> 'delivery_date'), '') is not null
				then ("trade" ->> 'delivery_date')::date
			when "trade" ->> 'kind' = 'foreign' and nullif(btrim("trade" -> 'shipment' ->> 'to'), '') is not null
				then ("trade" -> 'shipment' ->> 'to')::date
			when "trade" ->> 'kind' = 'foreign' and nullif(btrim("trade" -> 'shipment' ->> 'from'), '') is not null
				then ("trade" -> 'shipment' ->> 'from')::date
			else null
		end
	),
	"trade" = case
		when "trade" ->> 'kind' = 'domestic' and "trade" ? 'delivery_date' then "trade" - 'delivery_date'
		else "trade"
	end
where "trade" is not null;

update "orders" o
set "owner_name" = u."name"
from "sys_user" u
where u."id" = o."owner" and o."owner_name" is null;

insert into "order_groups" ("id", "order", "sequence", "estimated_delivery_date")
select gen_random_uuid(), o."id", 1, coalesce(o."estimated_delivery_date", o."ordered_on", current_date)
from "orders" o
where not exists (select 1 from "order_groups" g where g."order" = o."id");

update "order_lines" l
set "group" = g."id"
from "order_groups" g
where g."order" = l."order" and g."sequence" = 1 and l."group" is null;
-- step check:orders.trade (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "orders" where "trade" is null or store_json_valid("trade", ''{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of orders.trade refuses % existing row(s)', n; end if;
end $store$;

-- step data:orders.kingdee (data)
-- hazard: the shape of orders.kingdee changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over orders); the check below counts the rows the new shape still refuses.
-- step check:orders.kingdee (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "orders" where "kingdee" is not null and store_json_valid("kingdee", ''{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amended_on":{"kind":"date","optional":true},"biller":{"kind":"text","optional":true},"checked_on":{"kind":"date","optional":true},"checker":{"kind":"text","optional":true},"closed":{"kind":"bool"},"department_id":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of orders.kingdee refuses % existing row(s)', n; end if;
end $store$;

-- step data:transactions.items (data)
-- hazard: the shape of transactions.items changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over transactions); the check below counts the rows the new shape still refuses.
-- step check:transactions.items (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "transactions" where "items" is not null and store_json_valid("items", ''{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"},"unit_cost":{"kind":"decimal","optional":true,"scale":8},"unit_price":{"kind":"decimal","optional":true,"scale":4}},"kind":"object","many":true}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of transactions.items refuses % existing row(s)', n; end if;
end $store$;

-- step data:source_payables.entries (data)
-- hazard: the shape of source_payables.entries changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over source_payables); the check below counts the rows the new shape still refuses.
-- step check:source_payables.entries (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_payables" where "entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_payables.entries refuses % existing row(s)', n; end if;
end $store$;

-- step data:source_payables.recent_entries (data)
-- hazard: the shape of source_payables.recent_entries changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over source_payables); the check below counts the rows the new shape still refuses.
-- step check:source_payables.recent_entries (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_payables" where "recent_entries" is not null and store_json_valid("recent_entries", ''{"kind":"json","optional":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_payables.recent_entries refuses % existing row(s)', n; end if;
end $store$;

-- step data:source_receivables.entries (data)
-- hazard: the shape of source_receivables.entries changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over source_receivables); the check below counts the rows the new shape still refuses.
-- step check:source_receivables.entries (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_receivables" where "entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true}},"kind":"object"}}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_receivables.entries refuses % existing row(s)', n; end if;
end $store$;

-- step data:source_receivables.recent_entries (data)
-- hazard: the shape of source_receivables.recent_entries changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over source_receivables); the check below counts the rows the new shape still refuses.
-- step check:source_receivables.recent_entries (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_receivables" where "recent_entries" is not null and store_json_valid("recent_entries", ''{"kind":"json","optional":true,"shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true}},"kind":"object"}}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_receivables.recent_entries refuses % existing row(s)', n; end if;
end $store$;

-- step data:source_stock_commitments.entries (data)
-- hazard: the shape of source_stock_commitments.entries changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over source_stock_commitments); the check below counts the rows the new shape still refuses.
-- step check:source_stock_commitments.entries (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "source_stock_commitments" where "entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"delivery_on":{"kind":"date","optional":true},"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of source_stock_commitments.entries refuses % existing row(s)', n; end if;
end $store$;

-- step create:notNull:commercial_settings.reservation_window_days (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "reservation_window_days" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.reservation_window_days refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "reservation_window_days" set not null;

-- step create:notNull:commercial_settings.overdue_stale_days (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "overdue_stale_days" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.overdue_stale_days refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "overdue_stale_days" set not null;

-- step create:notNull:order_lines.reserved (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_lines" where "reserved" is null' into n;
	if n > 0 then raise exception 'notNull:order_lines.reserved refuses % existing row(s)', n; end if;
end $store$;
alter table "order_lines" alter column "reserved" set not null;

-- step create:notNull:order_lines.reserve_on_approve (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_lines" where "reserve_on_approve" is null' into n;
	if n > 0 then raise exception 'notNull:order_lines.reserve_on_approve refuses % existing row(s)', n; end if;
end $store$;
alter table "order_lines" alter column "reserve_on_approve" set not null;

-- step create:constraint:commercial_settings.commercial_settings__ck__4f51621f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where ("reservation_window_days" >= 1) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__4f51621f refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__4f51621f" check ("reservation_window_days" >= 1);

-- step create:constraint:commercial_settings.commercial_settings__ck__7e36d12c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where ("overdue_stale_days" >= 1) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__7e36d12c refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__7e36d12c" check ("overdue_stale_days" >= 1);

-- step create:constraint:orders.orders__ck__fd41d461 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where (isfinite("estimated_delivery_date")) is false' into n;
	if n > 0 then raise exception 'orders__ck__fd41d461 refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__fd41d461" check (isfinite("estimated_delivery_date"));

-- step create:constraint:orders.orders__ck__999b8e6e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where (("trade" is null or store_json_valid("trade", ''{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'orders__ck__999b8e6e refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__999b8e6e" check (("trade" is null or store_json_valid("trade", '{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}}'::jsonb) is true));

-- step create:constraint:orders.orders__ck__ac6fc48c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where (("kingdee" is null or store_json_valid("kingdee", ''{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amended_on":{"kind":"date","optional":true},"biller":{"kind":"text","optional":true},"checked_on":{"kind":"date","optional":true},"checker":{"kind":"text","optional":true},"closed":{"kind":"bool"},"department_id":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'orders__ck__ac6fc48c refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__ac6fc48c" check (("kingdee" is null or store_json_valid("kingdee", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amended_on":{"kind":"date","optional":true},"biller":{"kind":"text","optional":true},"checked_on":{"kind":"date","optional":true},"checker":{"kind":"text","optional":true},"closed":{"kind":"bool"},"department_id":{"kind":"text","optional":true},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}}'::jsonb) is true));

-- step create:constraint:order_lines.order_lines__ck__c21f5f4a (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_lines" where ("batch_sequence" >= 1) is false' into n;
	if n > 0 then raise exception 'order_lines__ck__c21f5f4a refuses % existing row(s)', n; end if;
end $store$;
alter table "order_lines" add constraint "order_lines__ck__c21f5f4a" check ("batch_sequence" >= 1);

-- step create:constraint:transactions.transactions__ck__07db8ae1 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "transactions" where (("items" is null or store_json_valid("items", ''{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"},"unit_cost":{"kind":"decimal","optional":true,"scale":8},"unit_price":{"kind":"decimal","optional":true,"scale":4}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'transactions__ck__07db8ae1 refuses % existing row(s)', n; end if;
end $store$;
alter table "transactions" add constraint "transactions__ck__07db8ae1" check (("items" is null or store_json_valid("items", '{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"},"unit_cost":{"kind":"decimal","optional":true,"scale":8},"unit_price":{"kind":"decimal","optional":true,"scale":4}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:source_payables.source_payables__ck__98c346b3 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_payables" where (("entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_payables__ck__98c346b3 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_payables" add constraint "source_payables__ck__98c346b3" check (("entries" is null or store_json_valid("entries", '{"kind":"json","shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:source_payables.source_payables__ck__2380945c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_payables" where (("recent_entries" is null or store_json_valid("recent_entries", ''{"kind":"json","optional":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_payables__ck__2380945c refuses % existing row(s)', n; end if;
end $store$;
alter table "source_payables" add constraint "source_payables__ck__2380945c" check (("recent_entries" is null or store_json_valid("recent_entries", '{"kind":"json","optional":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:source_receivables.source_receivables__ck__82322caf (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_receivables" where (("entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true}},"kind":"object"}}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_receivables__ck__82322caf refuses % existing row(s)', n; end if;
end $store$;
alter table "source_receivables" add constraint "source_receivables__ck__82322caf" check (("entries" is null or store_json_valid("entries", '{"kind":"json","shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true}},"kind":"object"}}}'::jsonb) is true));

-- step create:constraint:source_receivables.source_receivables__ck__d3ddc785 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_receivables" where (("recent_entries" is null or store_json_valid("recent_entries", ''{"kind":"json","optional":true,"shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true}},"kind":"object"}}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_receivables__ck__d3ddc785 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_receivables" add constraint "source_receivables__ck__d3ddc785" check (("recent_entries" is null or store_json_valid("recent_entries", '{"kind":"json","optional":true,"shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"linked_contact_id":{"kind":"text","optional":true},"offsets":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"},"target_contact_id":{"kind":"text"}},"kind":"object","many":true,"optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"standalone":{"kind":"bool","optional":true}},"kind":"object"}}}'::jsonb) is true));

-- step create:constraint:source_stock_commitments.source_stock_commitments__ck__b8756178 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_stock_commitments" where (("entries" is null or store_json_valid("entries", ''{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"delivery_on":{"kind":"date","optional":true},"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_stock_commitments__ck__b8756178 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_stock_commitments" add constraint "source_stock_commitments__ck__b8756178" check (("entries" is null or store_json_valid("entries", '{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"delivery_on":{"kind":"date","optional":true},"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:fk:brand_logistics.brand_logistics__fk__20de0683 (additive)
alter table "brand_logistics" add constraint "brand_logistics__fk__20de0683" foreign key ("logistics_handler") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:order_amendments.order_amendments__fk__5ddafbd8 (additive)
alter table "order_amendments" add constraint "order_amendments__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:order_amendments.order_amendments__fk__b4f64f88 (additive)
alter table "order_amendments" add constraint "order_amendments__fk__b4f64f88" foreign key ("order") references "orders" ("id") on delete restrict on update restrict;

-- step create:fk:order_groups.order_groups__fk__0a48e572 (additive)
alter table "order_groups" add constraint "order_groups__fk__0a48e572" foreign key ("order") references "orders" ("id") on delete cascade on update restrict;

-- step create:fk:order_lines.order_lines__fk__76db0d50 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_lines" c where c."group" is not null and not exists (select 1 from "order_groups" p where p."id" = c."group")' into n;
	if n > 0 then raise exception 'order_lines__fk__76db0d50 refuses % existing row(s)', n; end if;
end $store$;
alter table "order_lines" add constraint "order_lines__fk__76db0d50" foreign key ("group") references "order_groups" ("id") on delete restrict on update restrict;

-- step create:fk:products.products__fk__20de0683 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "products" c where c."logistics_handler" is not null and not exists (select 1 from "sys_user" p where p."id" = c."logistics_handler")' into n;
	if n > 0 then raise exception 'products__fk__20de0683 refuses % existing row(s)', n; end if;
end $store$;
alter table "products" add constraint "products__fk__20de0683" foreign key ("logistics_handler") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:stock_balance_history.stock_balance_history__fk__5ddafbd8 (additive)
alter table "stock_balance_history" add constraint "stock_balance_history__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:stock_balance_history.stock_balance_history__fk__add6e10f (additive)
alter table "stock_balance_history" add constraint "stock_balance_history__fk__add6e10f" foreign key ("product") references "products" ("id") on delete restrict on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','approval_request','brand_logistics','commercial_settings','commission_payouts','commission_rules','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_amendments','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','settlements','source_lot_costs','source_payables','source_payments','source_purchase_lines','source_purchase_orders','source_receivables','source_sales_lines','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','transactions','user_profiles','warehouses']::text[]));

-- step replace:engine:audit:order_lines (additive)
drop trigger if exists fus_audit on "order_lines";
create trigger fus_audit after insert or update or delete on "order_lines" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["order","orders"]]','[["group","order_groups"],["order","orders"],["packaging","packagings"],["product","products"]]');

-- step replace:engine:audit:products (additive)
drop trigger if exists fus_audit on "products";
create trigger fus_audit after insert or update or delete on "products" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["logistics_handler","sys_user"],["source","sys_integration"]]');

-- step create:index:sys_conversation.sys_conversation__ix__1c82aeaf (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_conversation__ix__1c82aeaf" on "sys_conversation" ("owner", "updated_at", "id") where ("archived_at" is null and "envoy" is null and "integration" is null and "parent" is null and "run" is null);

-- step create:index:sys_message.sys_message__ix__dcdc4a31 (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_message__ix__dcdc4a31" on "sys_message" ("created_at") where ("meta" @> '{"learned":{},"tag":"reply"}'::jsonb and "role" = 'assistant'::text);

-- step create:trigger:brand_logistics.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "brand_logistics" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:brand_logistics.brand_logistics__gin__242392e1 (additive)
create index "brand_logistics__gin__242392e1" on "brand_logistics" using gin (fus_search);

-- step create:index:brand_logistics.brand_logistics__ix__6f2f6ce2 (additive)
create index "brand_logistics__ix__6f2f6ce2" on "brand_logistics" ("logistics_handler");

-- step create:trigger:order_amendments.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "order_amendments" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:order_amendments.order_amendments__gin__242392e1 (additive)
create index "order_amendments__gin__242392e1" on "order_amendments" using gin (fus_search);

-- step create:index:order_amendments.order_amendments__ix__e16e6856 (additive)
create index "order_amendments__ix__e16e6856" on "order_amendments" ("order", "changed_on");

-- step create:trigger:order_groups.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "order_groups" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:order_groups.order_groups__gin__242392e1 (additive)
create index "order_groups__gin__242392e1" on "order_groups" using gin (fus_search);

-- step create:index:order_groups.order_groups__ix__1ec17c20 (additive)
create index "order_groups__ix__1ec17c20" on "order_groups" ("order", "estimated_delivery_date");

-- step create:index:order_groups.order_groups__ix__c03cc21b (additive)
create index "order_groups__ix__c03cc21b" on "order_groups" ("estimated_delivery_date");

-- step create:index:order_lines.order_lines__ix__52be19c6 (additive)
-- operational risk: writes-blocked, table-scan
create index "order_lines__ix__52be19c6" on "order_lines" ("reserved", "product");

-- step create:trigger:stock_balance_history.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "stock_balance_history" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:stock_balance_history.stock_balance_history__gin__242392e1 (additive)
create index "stock_balance_history__gin__242392e1" on "stock_balance_history" using gin (fus_search);

-- step create:index:stock_balance_history.stock_balance_history__ix__c76d6d0c (additive)
create index "stock_balance_history__ix__c76d6d0c" on "stock_balance_history" ("source", "product", "region_key", "on_date");

-- step create:index:order_amendments.order_amendments__ix__7703c55b (additive)
create index "order_amendments__ix__7703c55b" on "order_amendments" ("source");

-- step create:index:order_amendments.order_amendments__ix__4d0bb674 (additive)
create index "order_amendments__ix__4d0bb674" on "order_amendments" ("order");

-- step create:index:order_groups.order_groups__ix__4d0bb674 (additive)
create index "order_groups__ix__4d0bb674" on "order_groups" ("order");

-- step create:index:order_lines.order_lines__ix__f6e3a14c (additive)
-- operational risk: writes-blocked, table-scan
create index "order_lines__ix__f6e3a14c" on "order_lines" ("group");

-- step create:index:products.products__ix__6f2f6ce2 (additive)
-- operational risk: writes-blocked, table-scan
create index "products__ix__6f2f6ce2" on "products" ("logistics_handler");

-- step create:index:stock_balance_history.stock_balance_history__ix__7703c55b (additive)
create index "stock_balance_history__ix__7703c55b" on "stock_balance_history" ("source");

-- step create:index:stock_balance_history.stock_balance_history__ix__5eccff31 (additive)
create index "stock_balance_history__ix__5eccff31" on "stock_balance_history" ("product");

-- step create:engine:audit:brand_logistics (additive)
drop trigger if exists fus_audit on "brand_logistics";
create trigger fus_audit after insert or update or delete on "brand_logistics" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["logistics_handler","sys_user"]]');

-- step create:engine:audit:order_amendments (additive)
drop trigger if exists fus_audit on "order_amendments";
create trigger fus_audit after insert or update or delete on "order_amendments" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["source","sys_integration"]]');

-- step create:engine:audit:order_groups (additive)
drop trigger if exists fus_audit on "order_groups";
create trigger fus_audit after insert or update or delete on "order_groups" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["order","orders"]]','[["order","orders"]]');

-- step create:engine:audit:stock_balance_history (additive)
drop trigger if exists fus_audit on "stock_balance_history";
create trigger fus_audit after insert or update or delete on "stock_balance_history" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["product","products"],["source","sys_integration"]]');
