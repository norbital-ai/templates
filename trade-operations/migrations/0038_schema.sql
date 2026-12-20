-- 0038_schema.sql: 10 step(s), from 34030c6d37c069b214b35e4f716846b64eccb97462d7742c89311f6d5dd0a0b9 to ffe84cd846abaae16e04b25b1c70c6679a1dd1623bff1b4df064fd9825ec584a.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:function:fus_record_label_sys_memory_5885c30b (additive)
create or replace function "fus_record_label_sys_memory_5885c30b"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['title']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('title', to_jsonb("title")) AS j FROM (SELECT $1 AS "title") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:sys_memory (additive)
create table "sys_memory" ("id" uuid primary key,
	"title" text not null,
	"text" text not null,
	"created_at" timestamptz default (now()) not null,
	"updated_at" timestamptz default (now()) not null,
	"revision" int default '1'::int not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_memory_5885c30b"("title")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_memory_5885c30b"("title"), ''))) stored,
	"owner" text,
	"saved_by" text,
	constraint "sys_memory__ck__10aed096" check (char_length("title") <= 120),
	constraint "sys_memory__ck__1a3dc7ce" check (char_length("text") <= 2000),
	constraint "sys_memory__ck__367d8eb4" check (isfinite("created_at")),
	constraint "sys_memory__ck__bfedbfd4" check (isfinite("updated_at")),
	constraint "sys_memory__uq__88d3fd73" unique nulls not distinct ("owner", "title")
);

-- step create:history:schema:sys_memory (additive)
select fus_history_register('sys_memory','{"fields":{"created_at":{"default":{"var":"now"},"kind":"instant"},"owner":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_user"},"revision":{"default":1,"kind":"int"},"saved_by":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_user"},"text":{"kind":"text","max":2000},"title":{"kind":"text","max":120},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"key":"uuid","record_label":"record.title","unique":[{"fields":["owner","title"],"name":"title"}]}'::jsonb);

-- step create:fk:sys_memory.sys_memory__fk__60a35da7 (additive)
alter table "sys_memory" add constraint "sys_memory__fk__60a35da7" foreign key ("owner") references "sys_user" ("id") on delete cascade on update restrict;

-- step create:fk:sys_memory.sys_memory__fk__45d605e7 (additive)
alter table "sys_memory" add constraint "sys_memory__fk__45d605e7" foreign key ("saved_by") references "sys_user" ("id") on delete set null on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','approval_request','brand_logistics','check_alerts','commercial_settings','commission_payouts','commission_rules','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_amendments','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','settlements','source_lot_costs','source_payables','source_payments','source_purchase_lines','source_purchase_orders','source_receivables','source_sales_lines','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','transactions','user_profiles','warehouses']::text[]));

-- step create:trigger:sys_memory.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_memory" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_memory.sys_memory__gin__242392e1 (additive)
create index "sys_memory__gin__242392e1" on "sys_memory" using gin (fus_search);

-- step create:index:sys_memory.sys_memory__ix__eb10cfe3 (additive)
create index "sys_memory__ix__eb10cfe3" on "sys_memory" ("owner");

-- step create:index:sys_memory.sys_memory__ix__66587853 (additive)
create index "sys_memory__ix__66587853" on "sys_memory" ("saved_by");
