-- 0062_schema.sql: 69 step(s), from 1854e26c7c0d5307f8cff7a6f9db84e008a12e9db907157b2f914cf38e3eb417 to 0c444c63b3796dc2bea1d9e0ec9e0ffcca08359b27816f13f66b3cbbcb5ca26d.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:index:credit_releases.credit_releases__ix__a25ea8b3 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "credit_releases__ix__a25ea8b3";

-- step drop:index:credit_releases.credit_releases__ix__4d0bb674 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "credit_releases__ix__4d0bb674";

-- step replace:trigger:credit_releases.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "credit_releases";

-- step replace:trigger:credit_releases.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "credit_releases";

-- step replace:index:credit_releases.credit_releases__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "credit_releases__gin__242392e1";

-- step drop:fk:credit_releases.credit_releases__fk__bfcbeeea (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__fk__bfcbeeea";

-- step drop:fk:credit_releases.credit_releases__fk__b4f64f88 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__fk__b4f64f88";

-- step drop:constraint:credit_releases.credit_releases__ck__4e9e80a0 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__4e9e80a0";

-- step drop:constraint:credit_releases.credit_releases__ck__c87d8053 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ck__c87d8053";

-- step drop:constraint:credit_releases.credit_releases__ex__ea2b5422 (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop constraint if exists "credit_releases__ex__ea2b5422";

-- step drop:notNull:credit_releases.bill_number (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" alter column "bill_number" drop not null;

-- step drop:notNull:credit_releases.delivery_fid (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" alter column "delivery_fid" drop not null;

-- step create:table:credit_release_orders (additive)
create table "credit_release_orders" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"order" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	"release" uuid not null,
	constraint "credit_release_orders__uq__2057ee00" unique nulls not distinct ("release", "order") deferrable initially immediate
);

-- step create:column:credit_releases.bill_numbers (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "bill_numbers" text default ''::text;

-- step create:column:credit_releases.deliveries (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "deliveries" jsonb default '[]'::jsonb;

-- step create:column:credit_releases.delivery_amounts (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "delivery_amounts" jsonb default '[]'::jsonb;

-- step create:column:credit_releases.delivery_count (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "delivery_count" int default '0'::int;

-- step create:column:credit_releases.total_amount (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "total_amount" numeric;

-- step create:column:credit_releases.approved_fids (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "approved_fids" text[];

-- step create:column:credit_releases.approved_hashes (additive)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "approved_hashes" jsonb;

-- step data:credit_releases_grouped (backfill)
-- operational risk: table-scan, writes-blocked
do $migrate$
declare
	kept text := current_setting('store.write', true);
begin
	perform set_config('store.write', '{"mode": "maintain"}', true);
	-- Populate grouped JSON deliveries and summary columns from each legacy single-DO row.
	update "credit_releases" cr
	set
		"deliveries" = jsonb_build_array(
			jsonb_build_object(
				'fid', cr."delivery_fid",
				'bill_number', cr."bill_number",
				'bill_on', case when cr."bill_on" is null then null else to_char(cr."bill_on", 'YYYY-MM-DD') end,
				'order', case when cr."order" is null then null else cr."order"::text end,
				'order_number', o."number",
				'delivery', case when cr."delivery" is null then null else cr."delivery"::text end,
				'block_reasons', coalesce(to_jsonb(cr."block_reasons"), '[]'::jsonb),
				'content_hash', coalesce(cr."content_hash", ''),
				'status', cr."source_status",
				'released_by', cr."released_by",
				'released_at', case when cr."released_at" is null then null else to_char(cr."released_at" at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end
			)
		),
		"delivery_amounts" = case
			when cr."bill_amount" is null then '[]'::jsonb
			else jsonb_build_array(jsonb_build_object('fid', cr."delivery_fid", 'amount', cr."bill_amount"::text))
		end,
		"delivery_count" = 1,
		"bill_numbers" = coalesce(cr."bill_number", ''),
		"total_amount" = cr."bill_amount",
		"approved_fids" = case
			when cr."approval_status" = 'approved' and cr."delivery_fid" is not null then array[cr."delivery_fid"]
			else null
		end,
		"approved_hashes" = case
			when cr."approval_status" = 'approved' and cr."delivery_fid" is not null and cr."approved_content_hash" is not null
			then jsonb_build_array(jsonb_build_object('fid', cr."delivery_fid", 'hash', cr."approved_content_hash"))
			else null
		end
	from (select id from "credit_releases" where "deliveries" = '[]'::jsonb and "delivery_fid" is not null) todo
	left join "orders" o on o."id" = (select "order" from "credit_releases" where id = todo.id)
	where cr.id = todo.id;

	-- Populate join rows linking credit releases to their sales orders.
	insert into "credit_release_orders" ("id", "release", "order")
	select gen_random_uuid(), cr."id", cr."order"
	from "credit_releases" cr
	where cr."order" is not null
	on conflict ("release", "order") do nothing;

	-- Merge any duplicate open (`blocked`) rows per (source, party) into the earliest open row so one_open_per_party holds.
	with ranked as (
		select
			id,
			source,
			party,
			first_value(id) over (partition by source, party order by created_at asc, id asc) as keeper,
			row_number() over (partition by source, party order by created_at asc, id asc) as rn
		from "credit_releases"
		where source_status = 'blocked'
	),
	dups as (select * from ranked where rn > 1),
	merged as (
		select
			r.keeper as id,
			(select jsonb_agg(elem order by coalesce(elem->>'bill_on', '9999-99-99'), elem->>'bill_number', elem->>'fid')
			 from "credit_releases" cr2, jsonb_array_elements(cr2."deliveries") elem
			 where cr2.id in (select id from ranked r2 where r2.keeper = r.keeper)) as deliveries,
			(select coalesce(jsonb_agg(elem), '[]'::jsonb)
			 from "credit_releases" cr2, jsonb_array_elements(cr2."delivery_amounts") elem
			 where cr2.id in (select id from ranked r2 where r2.keeper = r.keeper)) as delivery_amounts,
			(select sum(cr2."delivery_count")::int from "credit_releases" cr2 where cr2.id in (select id from ranked r2 where r2.keeper = r.keeper)) as delivery_count,
			(select string_agg(cr2."bill_numbers", ', ' order by cr2.created_at, cr2.id) from "credit_releases" cr2 where cr2."bill_numbers" <> '' and cr2.id in (select id from ranked r2 where r2.keeper = r.keeper)) as bill_numbers,
			(select sum(cr2."total_amount") from "credit_releases" cr2 where cr2.id in (select id from ranked r2 where r2.keeper = r.keeper)) as total_amount
		from (select distinct keeper from dups) r
	)
	update "credit_releases" cr
	set
		"deliveries" = coalesce(m.deliveries, cr."deliveries"),
		"delivery_amounts" = coalesce(m.delivery_amounts, cr."delivery_amounts"),
		"delivery_count" = coalesce(m.delivery_count, cr."delivery_count"),
		"bill_numbers" = coalesce(m.bill_numbers, cr."bill_numbers"),
		"total_amount" = m.total_amount
	from merged m
	where cr.id = m.id;

	with ranked as (
		select
			id,
			first_value(id) over (partition by source, party order by created_at asc, id asc) as keeper,
			row_number() over (partition by source, party order by created_at asc, id asc) as rn
		from "credit_releases"
		where source_status = 'blocked'
	),
	dups as (select id, keeper from ranked where rn > 1)
	insert into "credit_release_orders" ("id", "release", "order")
	select gen_random_uuid(), d.keeper, cro."order"
	from dups d
	join "credit_release_orders" cro on cro."release" = d.id
	on conflict ("release", "order") do nothing;

	with ranked as (
		select
			id,
			first_value(id) over (partition by source, party order by created_at asc, id asc) as keeper,
			row_number() over (partition by source, party order by created_at asc, id asc) as rn
		from "credit_releases"
		where source_status = 'blocked'
	),
	dups as (select id, keeper from ranked where rn > 1)
	update "order_changes" oc
	set "release" = d.keeper
	from dups d
	where oc."release" = d.id;

	with ranked as (
		select
			id,
			row_number() over (partition by source, party order by created_at asc, id asc) as rn
		from "credit_releases"
		where source_status = 'blocked'
	)
	delete from "credit_releases" where id in (select id from ranked where rn > 1);

	perform set_config('store.write', coalesce(kept, ''), true);
end $migrate$;

-- step drop:column:credit_releases.approved_content_hash (destructive)
-- accept: drop:column:credit_releases.approved_content_hash
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "approved_content_hash" cascade;

-- step drop:column:credit_releases.bill_amount (destructive)
-- accept: drop:column:credit_releases.bill_amount
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "bill_amount" cascade;

-- step drop:column:credit_releases.bill_number (destructive)
-- accept: drop:column:credit_releases.bill_number
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "bill_number" cascade;

-- step drop:column:credit_releases.bill_on (destructive)
-- accept: drop:column:credit_releases.bill_on
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "bill_on" cascade;

-- step drop:column:credit_releases.content_hash (destructive)
-- accept: drop:column:credit_releases.content_hash
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "content_hash" cascade;

-- step drop:column:credit_releases.delivery_fid (destructive)
-- accept: drop:column:credit_releases.delivery_fid
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "delivery_fid" cascade;

-- step drop:column:credit_releases.delivery (destructive)
-- accept: drop:column:credit_releases.delivery
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "delivery" cascade;

-- step drop:column:credit_releases.order (destructive)
-- accept: drop:column:credit_releases.order
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "order" cascade;

-- step replace:column:credit_releases.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists "fus_record_label" cascade;

-- step replace:column:credit_releases.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "credit_releases" drop column if exists fus_search cascade;

-- step drop:function:fus_record_label_credit_releases_2e91f22d (additive)
drop function if exists "fus_record_label_credit_releases_2e91f22d"(text) cascade;

-- step create:function:fus_record_label_credit_releases_f2fa9d57 (additive)
create or replace function "fus_record_label_credit_releases_f2fa9d57"(text, uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) AS left_value, (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['bill_numbers']), 'null'::jsonb) <> to_jsonb(''::text)))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['bill_numbers']), 'null'::jsonb) <> to_jsonb(''::text))) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb(' · '::text) AS left_value, coalesce((label_row.j #> ARRAY['bill_numbers']), 'null'::jsonb) AS right_value OFFSET 0) label_0) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['bill_numbers']), 'null'::jsonb) <> to_jsonb(''::text)))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['bill_numbers']), 'null'::jsonb) <> to_jsonb(''::text))) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('bill_numbers', to_jsonb("bill_numbers")) AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "parties" x WHERE x."id" = label_inputs."party") AS r0 FROM (SELECT $1 AS "bill_numbers", $2 AS "party") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:credit_releases.fus_record_label (additive)
create or replace function "fus_record_label_credit_releases_f2fa9d57_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_credit_releases_f2fa9d57"(new."bill_numbers", new."party"); return new; end $store_label$;

-- step create:function:fus_record_label_credit_release_orders_96021ec0 (additive)
create or replace function "fus_record_label_credit_release_orders_96021ec0"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['number']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('number', to_jsonb(x."number")) FROM "orders" x WHERE x."id" = label_inputs."order") AS r0 FROM (SELECT $1 AS "order") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:credit_release_orders.fus_record_label (additive)
create or replace function "fus_record_label_credit_release_orders_96021ec0_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_credit_release_orders_96021ec0"(new."order"); return new; end $store_label$;

-- step replace:column:credit_releases.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "credit_releases" add column "fus_record_label" text;

-- step replace:column:credit_releases.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "credit_releases" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("bill_numbers"::text, '') || ' ' || coalesce("released_by"::text, ''))) stored;

-- step replace:history:schema:credit_releases (additive)
select fus_history_register('credit_releases','{"audit":true,"computed":{"status":{"expr":{"when":[{"and":[{"eq":[{"field":"source_status"},"blocked"]},{"eq":[{"field":"approval_status"},"approved"]}]},"approved",{"field":"source_status"}]},"kind":"text"}},"fields":{"ageing_note":{"kind":"text","optional":true},"approval_status":{"default":"none","kind":"enum","values":["none","approved"]},"approved_fids":{"kind":"text","many":true,"optional":true},"approved_hashes":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"fid":{"kind":"text"},"hash":{"kind":"text"}},"kind":"object","many":true}},"audit_asked_at":{"kind":"instant","optional":true},"bill_numbers":{"default":"","kind":"text"},"block_reasons":{"kind":"enum","many":true,"optional":true,"values":["over_limit","overdue"]},"currency":{"kind":"currency"},"deliveries":{"default":[],"kind":"json","shape":{"fields":{"bill_number":{"kind":"text"},"bill_on":{"kind":"text","optional":true},"block_reasons":{"kind":"enum","many":true,"values":["over_limit","overdue"]},"content_hash":{"kind":"text"},"delivery":{"kind":"text","optional":true},"fid":{"kind":"text"},"order":{"kind":"text","optional":true},"order_number":{"kind":"text","optional":true},"released_at":{"kind":"text","optional":true},"released_by":{"kind":"text","optional":true},"status":{"kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]}},"kind":"object","many":true}},"delivery_amounts":{"default":[],"kind":"json","shape":{"fields":{"amount":{"kind":"text"},"fid":{"kind":"text"}},"kind":"object","many":true}},"delivery_count":{"default":0,"kind":"int"},"external_code":{"hidden":true,"kind":"text"},"observed_at":{"kind":"instant"},"party":{"kind":"ref","to":"parties"},"raise_from":{"currency":"currency","kind":"money","optional":true},"raise_to":{"currency":"currency","kind":"money","optional":true},"reason":{"kind":"text","optional":true},"released_at":{"kind":"instant","optional":true},"released_by":{"kind":"text","optional":true},"route":{"kind":"enum","optional":true,"values":["one_time","permanent"]},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_status":{"default":"blocked","kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]},"total_amount":{"currency":"currency","kind":"money","optional":true}},"locks":{"applied_release":{"where":{"source_status":{"in":["released","bypassed"]}}}},"record_label":"record.party.name + (record.bill_numbers != '''' ? '' · '' + record.bill_numbers : '''')","search":{"text":["bill_numbers","released_by","party"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"},{"fields":["source","party"],"name":"one_open_per_party","where":{"source_status":{"eq":"blocked"}}}]}'::jsonb);

-- step create:history:schema:credit_release_orders (additive)
select fus_history_register('credit_release_orders','{"audit":true,"fields":{"order":{"inverse":"credit_release_links","kind":"ref","on_delete":"cascade","to":"orders"},"release":{"inverse":"order_links","kind":"ref","on_delete":"cascade","to":"credit_releases"}},"record_label":"record.order.number","unique":[{"fields":["release","order"],"name":"release_order_unique"}]}'::jsonb);

-- step create:backfill:credit_releases.fus_record_label (backfill)
do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "credit_releases" m set "fus_record_label" = "fus_record_label_credit_releases_f2fa9d57"(m."bill_numbers", m."party"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

-- step create:notNull:credit_releases.deliveries (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where "deliveries" is null' into n;
	if n > 0 then raise exception 'notNull:credit_releases.deliveries refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" alter column "deliveries" set not null;

-- step create:notNull:credit_releases.delivery_amounts (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where "delivery_amounts" is null' into n;
	if n > 0 then raise exception 'notNull:credit_releases.delivery_amounts refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" alter column "delivery_amounts" set not null;

-- step create:notNull:credit_releases.delivery_count (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where "delivery_count" is null' into n;
	if n > 0 then raise exception 'notNull:credit_releases.delivery_count refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" alter column "delivery_count" set not null;

-- step create:notNull:credit_releases.bill_numbers (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where "bill_numbers" is null' into n;
	if n > 0 then raise exception 'notNull:credit_releases.bill_numbers refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" alter column "bill_numbers" set not null;

-- step create:constraint:credit_releases.credit_releases__ck__20a8b592 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where (("deliveries" is null or store_json_valid("deliveries", ''{"default":[],"kind":"json","shape":{"fields":{"bill_number":{"kind":"text"},"bill_on":{"kind":"text","optional":true},"block_reasons":{"kind":"enum","many":true,"values":["over_limit","overdue"]},"content_hash":{"kind":"text"},"delivery":{"kind":"text","optional":true},"fid":{"kind":"text"},"order":{"kind":"text","optional":true},"order_number":{"kind":"text","optional":true},"released_at":{"kind":"text","optional":true},"released_by":{"kind":"text","optional":true},"status":{"kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'credit_releases__ck__20a8b592 refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" add constraint "credit_releases__ck__20a8b592" check (("deliveries" is null or store_json_valid("deliveries", '{"default":[],"kind":"json","shape":{"fields":{"bill_number":{"kind":"text"},"bill_on":{"kind":"text","optional":true},"block_reasons":{"kind":"enum","many":true,"values":["over_limit","overdue"]},"content_hash":{"kind":"text"},"delivery":{"kind":"text","optional":true},"fid":{"kind":"text"},"order":{"kind":"text","optional":true},"order_number":{"kind":"text","optional":true},"released_at":{"kind":"text","optional":true},"released_by":{"kind":"text","optional":true},"status":{"kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:credit_releases.credit_releases__ck__5e776099 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where (("delivery_amounts" is null or store_json_valid("delivery_amounts", ''{"default":[],"kind":"json","shape":{"fields":{"amount":{"kind":"text"},"fid":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'credit_releases__ck__5e776099 refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" add constraint "credit_releases__ck__5e776099" check (("delivery_amounts" is null or store_json_valid("delivery_amounts", '{"default":[],"kind":"json","shape":{"fields":{"amount":{"kind":"text"},"fid":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:credit_releases.credit_releases__ck__b383822b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where ("total_amount" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("total_amount", fus_minor_units("currency")) = "total_amount") is false' into n;
	if n > 0 then raise exception 'credit_releases__ck__b383822b refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" add constraint "credit_releases__ck__b383822b" check ("total_amount" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("total_amount", fus_minor_units("currency")) = "total_amount");

-- step create:constraint:credit_releases.credit_releases__ck__0e653ddd (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where (not jsonb_path_exists(to_jsonb("approved_fids"), ''strict $[*] ? (@.type() != "string")'')) is false' into n;
	if n > 0 then raise exception 'credit_releases__ck__0e653ddd refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" add constraint "credit_releases__ck__0e653ddd" check (not jsonb_path_exists(to_jsonb("approved_fids"), 'strict $[*] ? (@.type() != "string")'));

-- step create:constraint:credit_releases.credit_releases__ck__e725ad15 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_releases" where (("approved_hashes" is null or store_json_valid("approved_hashes", ''{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"fid":{"kind":"text"},"hash":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'credit_releases__ck__e725ad15 refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" add constraint "credit_releases__ck__e725ad15" check (("approved_hashes" is null or store_json_valid("approved_hashes", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"fid":{"kind":"text"},"hash":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:credit_releases.credit_releases__ex__c284f6f8 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "credit_releases" where (coalesce("source_status" = ''blocked''::text, false)) group by "source", "party" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'credit_releases__ex__c284f6f8 refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_releases" add constraint "credit_releases__ex__c284f6f8" exclude using btree ("source" with =, "party" with =) where (coalesce("source_status" = 'blocked'::text, false)) deferrable initially immediate;

-- step create:fk:credit_release_orders.credit_release_orders__fk__09e9c581 (additive)
alter table "credit_release_orders" add constraint "credit_release_orders__fk__09e9c581" foreign key ("release") references "credit_releases" ("id") on delete cascade on update restrict;

-- step create:fk:credit_release_orders.credit_release_orders__fk__0a48e572 (additive)
alter table "credit_release_orders" add constraint "credit_release_orders__fk__0a48e572" foreign key ("order") references "orders" ("id") on delete cascade on update restrict;

-- step replace:trigger:credit_releases.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "credit_releases" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"ageing_note":["ageing_note"],"approval_status":["approval_status"],"approved_fids":["approved_fids"],"approved_hashes":["approved_hashes"],"audit_asked_at":["audit_asked_at"],"bill_numbers":["bill_numbers"],"block_reasons":["block_reasons"],"currency":["currency"],"deliveries":["deliveries"],"delivery_amounts":["delivery_amounts"],"delivery_count":["delivery_count"],"external_code":["external_code"],"observed_at":["observed_at"],"party":["party"],"raise_from":["raise_from"],"raise_to":["raise_to"],"reason":["reason"],"released_at":["released_at"],"released_by":["released_by"],"route":["route"],"source":["source"],"source_status":["source_status"],"total_amount":["total_amount"]},"key":["id"],"locks":[{"constraint":"credit_releases__lock__a5d92722","except":[],"name":"applied_release","sql":"(coalesce(t.\"source_status\" = any(array[''released''::text, ''bypassed''::text]::text[]), false))"}],"parents":[],"states":{}}');

-- step replace:trigger:credit_releases.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "credit_releases" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"ageing_note":["ageing_note"],"approval_status":["approval_status"],"approved_fids":["approved_fids"],"approved_hashes":["approved_hashes"],"audit_asked_at":["audit_asked_at"],"bill_numbers":["bill_numbers"],"block_reasons":["block_reasons"],"currency":["currency"],"deliveries":["deliveries"],"delivery_amounts":["delivery_amounts"],"delivery_count":["delivery_count"],"external_code":["external_code"],"observed_at":["observed_at"],"party":["party"],"raise_from":["raise_from"],"raise_to":["raise_to"],"reason":["reason"],"released_at":["released_at"],"released_by":["released_by"],"route":["route"],"source":["source"],"source_status":["source_status"],"total_amount":["total_amount"]},"key":["id"],"locks":[{"constraint":"credit_releases__lock__a5d92722","except":[],"name":"applied_release","sql":"(coalesce(t.\"source_status\" = any(array[''released''::text, ''bypassed''::text]::text[]), false))"}],"parents":[],"states":{}}');

-- step replace:index:credit_releases.credit_releases__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "credit_releases__gin__242392e1" on "credit_releases" using gin (fus_search);

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_assignments','brands','check_alerts','commercial_settings','commission_closings','commission_lines','commission_overrides','commission_rules','commission_runs','commission_statements','contacts','credit_controls','credit_release_orders','credit_releases','credit_snapshots','document_templates','order_amendments','order_changes','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','selling_limits','settlements','source_lot_costs','source_payments','source_purchase_orders','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));

-- step replace:engine:audit:credit_releases (additive)
drop trigger if exists fus_audit on "credit_releases";
create trigger fus_audit after insert or update or delete on "credit_releases" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["party","parties"],["source","sys_integration"]]');

-- step create:index:credit_releases.credit_releases__gin__3fa506cf (additive)
-- operational risk: writes-blocked, table-scan
create index "credit_releases__gin__3fa506cf" on "credit_releases" using gin ("approved_fids");

-- step create:trigger:credit_releases.store_search (additive)
create trigger store_search before insert or update of "bill_numbers", "party" on "credit_releases" for each row execute function "fus_record_label_credit_releases_f2fa9d57_row"();

-- step create:trigger:parties.fus_label_7cca55ae_insert (additive)
create trigger fus_label_7cca55ae_insert after insert on "parties" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"party","key":"id","set":"\"fus_record_label_credit_releases_f2fa9d57\"(m.\"bill_numbers\", m.\"party\")","table":"credit_releases"}');

-- step create:trigger:parties.fus_label_7cca55ae_update (additive)
create trigger fus_label_7cca55ae_update after update of "name" on "parties" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"party","key":"id","set":"\"fus_record_label_credit_releases_f2fa9d57\"(m.\"bill_numbers\", m.\"party\")","table":"credit_releases"}');

-- step create:trigger:credit_release_orders.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "credit_release_orders" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:credit_release_orders.store_search (additive)
create trigger store_search before insert or update of "order" on "credit_release_orders" for each row execute function "fus_record_label_credit_release_orders_96021ec0_row"();

-- step create:trigger:orders.fus_label_f914447e_insert (additive)
create trigger fus_label_f914447e_insert after insert on "orders" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"order","key":"id","set":"\"fus_record_label_credit_release_orders_96021ec0\"(m.\"order\")","table":"credit_release_orders"}');

-- step create:trigger:orders.fus_label_f914447e_update (additive)
create trigger fus_label_f914447e_update after update of "number" on "orders" for each row when (old."number" is distinct from new."number") execute function store_label_follow('{"fk":"order","key":"id","set":"\"fus_record_label_credit_release_orders_96021ec0\"(m.\"order\")","table":"credit_release_orders"}');

-- step create:index:credit_release_orders.credit_release_orders__gin__242392e1 (additive)
create index "credit_release_orders__gin__242392e1" on "credit_release_orders" using gin (fus_search);

-- step create:index:credit_release_orders.credit_release_orders__ix__70da306a (additive)
create index "credit_release_orders__ix__70da306a" on "credit_release_orders" ("release");

-- step create:index:credit_release_orders.credit_release_orders__ix__4d0bb674 (additive)
create index "credit_release_orders__ix__4d0bb674" on "credit_release_orders" ("order");

-- step create:engine:audit:credit_release_orders (additive)
drop trigger if exists fus_audit on "credit_release_orders";
create trigger fus_audit after insert or update or delete on "credit_release_orders" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["release","credit_releases"]]');
