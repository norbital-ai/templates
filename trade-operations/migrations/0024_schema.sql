-- 0024_schema.sql: 20 step(s), from afe478f3d3c493737e3d1be82501a72fb484e58106f9ef1aeaa673ddfbe754ae to 0ffcb31620af2123b49bd8b66eae0288a9d826bcad168e12323adc10e6785f4e.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step create:table:credit_controls (additive)
create table "credit_controls" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"enforcement" text default 'disabled'::text not null,
	"control_scope" text default 'none'::text not null,
	"customer_targeted" boolean default false not null,
	"formula_mask" text,
	"observed_at" timestamptz not null,
	"source" text not null,
	constraint "credit_controls__ck__0da3043f" check ("enforcement" in ('disabled', 'off', 'warn', 'password', 'block')),
	constraint "credit_controls__ck__a07c6d20" check ("control_scope" in ('none', 'amount', 'term', 'both')),
	constraint "credit_controls__ck__50d89d25" check (isfinite("observed_at")),
	constraint "credit_controls__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step replace:history:schema:credit_snapshots (additive)
select fus_history_register('credit_snapshots','{"audit":true,"computed":{"credit_available":{"expr":{"minus":[{"field":"credit_limit"},{"field":"credit_used"}]},"kind":"decimal","scale":2}},"fields":{"as_of":{"kind":"instant"},"control_mode":{"default":"block","kind":"enum","values":["disabled","off","warn","password","block"]},"control_scope":{"default":"amount","kind":"enum","values":["none","amount","term","both"]},"credit_days":{"kind":"int","optional":true},"credit_hold":{"default":false,"kind":"bool"},"credit_limit":{"currency":"currency","kind":"money","optional":true},"credit_managed":{"default":true,"kind":"bool"},"credit_object_present":{"default":false,"kind":"bool"},"credit_used":{"currency":"currency","kind":"money","optional":true},"currency":{"kind":"currency"},"day_control":{"default":false,"kind":"bool"},"external_code":{"kind":"text"},"party":{"kind":"ref","to":"parties"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"indexes":[{"on":["party"]}],"record_label":"record.party.name","search":{"text":["party","external_code"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:credit_snapshots.credit_managed (additive)
-- operational risk: access-exclusive-lock
alter table "credit_snapshots" add column "credit_managed" boolean default true;

-- step create:column:credit_snapshots.credit_object_present (additive)
-- operational risk: access-exclusive-lock
alter table "credit_snapshots" add column "credit_object_present" boolean default false;

-- step create:column:credit_snapshots.day_control (additive)
-- operational risk: access-exclusive-lock
alter table "credit_snapshots" add column "day_control" boolean default false;

-- step create:column:credit_snapshots.control_mode (additive)
-- operational risk: access-exclusive-lock
alter table "credit_snapshots" add column "control_mode" text default 'block'::text;

-- step create:column:credit_snapshots.control_scope (additive)
-- operational risk: access-exclusive-lock
alter table "credit_snapshots" add column "control_scope" text default 'amount'::text;

-- step create:history:schema:credit_controls (additive)
select fus_history_register('credit_controls','{"audit":true,"fields":{"control_scope":{"default":"none","kind":"enum","values":["none","amount","term","both"]},"customer_targeted":{"default":false,"kind":"bool"},"enforcement":{"default":"disabled","kind":"enum","values":["disabled","off","warn","password","block"]},"external_code":{"hidden":true,"kind":"text"},"formula_mask":{"kind":"text","optional":true},"observed_at":{"kind":"instant"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:notNull:credit_snapshots.credit_managed (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_snapshots" where "credit_managed" is null' into n;
	if n > 0 then raise exception 'notNull:credit_snapshots.credit_managed refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_snapshots" alter column "credit_managed" set not null;

-- step create:notNull:credit_snapshots.credit_object_present (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_snapshots" where "credit_object_present" is null' into n;
	if n > 0 then raise exception 'notNull:credit_snapshots.credit_object_present refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_snapshots" alter column "credit_object_present" set not null;

-- step create:notNull:credit_snapshots.day_control (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_snapshots" where "day_control" is null' into n;
	if n > 0 then raise exception 'notNull:credit_snapshots.day_control refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_snapshots" alter column "day_control" set not null;

-- step create:notNull:credit_snapshots.control_mode (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_snapshots" where "control_mode" is null' into n;
	if n > 0 then raise exception 'notNull:credit_snapshots.control_mode refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_snapshots" alter column "control_mode" set not null;

-- step create:notNull:credit_snapshots.control_scope (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_snapshots" where "control_scope" is null' into n;
	if n > 0 then raise exception 'notNull:credit_snapshots.control_scope refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_snapshots" alter column "control_scope" set not null;

-- step create:constraint:credit_snapshots.credit_snapshots__ck__b3385d6f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_snapshots" where ("control_mode" in (''disabled'', ''off'', ''warn'', ''password'', ''block'')) is false' into n;
	if n > 0 then raise exception 'credit_snapshots__ck__b3385d6f refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_snapshots" add constraint "credit_snapshots__ck__b3385d6f" check ("control_mode" in ('disabled', 'off', 'warn', 'password', 'block'));

-- step create:constraint:credit_snapshots.credit_snapshots__ck__a07c6d20 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "credit_snapshots" where ("control_scope" in (''none'', ''amount'', ''term'', ''both'')) is false' into n;
	if n > 0 then raise exception 'credit_snapshots__ck__a07c6d20 refuses % existing row(s)', n; end if;
end $store$;
alter table "credit_snapshots" add constraint "credit_snapshots__ck__a07c6d20" check ("control_scope" in ('none', 'amount', 'term', 'both'));

-- step create:fk:credit_controls.credit_controls__fk__5ddafbd8 (additive)
alter table "credit_controls" add constraint "credit_controls__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','approval_request','commercial_settings','commission_payouts','commission_rules','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_files','order_lines','orders','packagings','parties','pricing_floors','products','settlements','source_lot_costs','source_payables','source_payments','source_purchase_lines','source_purchase_orders','source_receivables','source_sales_lines','source_stock_commitments','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','transactions','user_profiles','warehouses']::text[]));

-- step create:trigger:credit_controls.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "credit_controls" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:credit_controls.credit_controls__ix__7703c55b (additive)
create index "credit_controls__ix__7703c55b" on "credit_controls" ("source");

-- step create:engine:audit:credit_controls (additive)
drop trigger if exists fus_audit on "credit_controls";
create trigger fus_audit after insert or update or delete on "credit_controls" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');
