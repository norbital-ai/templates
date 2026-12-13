-- 0020_schema.sql: 11 step(s), from 19a35e31b8a83420aefe8e129314cf24955465100208da687163806563574dc6 to 0521ec882d4d5cb0750c4c765735adfc69326b0a7eec581f88950b0fe0177d44.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:table:commission_payouts (additive)
create table "commission_payouts" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"paid_at" timestamptz not null,
	"statement" uuid not null,
	"order" uuid not null,
	"paid_by" text not null,
	constraint "commission_payouts__ck__5d935bc4" check (isfinite("paid_at")),
	constraint "commission_payouts__uq__75486ef7" unique ("order") deferrable initially immediate
);

-- step create:history:schema:commission_payouts (additive)
select fus_history_register('commission_payouts','{"audit":true,"fields":{"order":{"inverse":"commission_payouts","kind":"ref","to":"orders"},"paid_at":{"kind":"instant"},"paid_by":{"kind":"ref","to":"sys_user"},"statement":{"inverse":"payouts","kind":"ref","to":"commission_statements"}},"record_label":"record.order.number","unique":[{"fields":["order"],"name":"one_payout_per_order"}]}'::jsonb);

-- step create:fk:commission_payouts.commission_payouts__fk__ef680e0b (additive)
alter table "commission_payouts" add constraint "commission_payouts__fk__ef680e0b" foreign key ("statement") references "commission_statements" ("id") on delete restrict on update restrict;

-- step create:fk:commission_payouts.commission_payouts__fk__b4f64f88 (additive)
alter table "commission_payouts" add constraint "commission_payouts__fk__b4f64f88" foreign key ("order") references "orders" ("id") on delete restrict on update restrict;

-- step create:fk:commission_payouts.commission_payouts__fk__e3e83cf2 (additive)
alter table "commission_payouts" add constraint "commission_payouts__fk__e3e83cf2" foreign key ("paid_by") references "sys_user" ("id") on delete restrict on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','approval_request','commercial_settings','commission_payouts','commission_rules','commission_statements','contacts','credit_releases','credit_snapshots','document_templates','order_files','order_lines','orders','packagings','parties','pricing_floors','products','settlements','source_lot_costs','source_payables','source_payments','source_purchase_lines','source_purchase_orders','source_receivables','source_sales_lines','source_stock_commitments','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','transactions','user_profiles','warehouses']::text[]));

-- step create:trigger:commission_payouts.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_payouts" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:commission_payouts.commission_payouts__ix__8e7d4d16 (additive)
create index "commission_payouts__ix__8e7d4d16" on "commission_payouts" ("statement");

-- step create:index:commission_payouts.commission_payouts__ix__4d0bb674 (additive)
create index "commission_payouts__ix__4d0bb674" on "commission_payouts" ("order");

-- step create:index:commission_payouts.commission_payouts__ix__1300944c (additive)
create index "commission_payouts__ix__1300944c" on "commission_payouts" ("paid_by");

-- step create:engine:audit:commission_payouts (additive)
drop trigger if exists fus_audit on "commission_payouts";
create trigger fus_audit after insert or update or delete on "commission_payouts" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["paid_by","sys_user"],["statement","commission_statements"]]');
