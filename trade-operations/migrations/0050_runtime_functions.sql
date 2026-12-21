-- 0050_runtime_functions.sql: runtime functions, triggers and derived columns this Fuselage release changed.

alter table "order_lines" drop column if exists fus_search cascade;

alter table "credit_snapshots" drop column if exists fus_search cascade;

alter table "pricing_floors" drop column if exists fus_search cascade;

alter table "stock_snapshots" drop column if exists fus_search cascade;

alter table "commission_payouts" add column "fus_record_label" text;

alter table "credit_controls" add column "fus_record_label" text;

alter table "order_lines" add column "fus_record_label" text;

alter table "credit_snapshots" add column "fus_record_label" text;

alter table "pricing_floors" add column "fus_record_label" text;

alter table "stock_snapshots" add column "fus_record_label" text;

alter table "source_lot_costs" add column "fus_record_label" text;

alter table "source_purchase_orders" add column "fus_record_label" text;

alter table "source_stock_commitments" add column "fus_record_label" text;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "commission_payouts" m set "fus_record_label" = "fus_record_label_commission_payouts_96021ec0"(m."order"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "credit_controls" m set "fus_record_label" = "fus_record_label_credit_controls_da9bcaef"(m."source"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "order_lines" m set "fus_record_label" = "fus_record_label_order_lines_087e507b"(m."order", m."product_name"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "credit_snapshots" m set "fus_record_label" = "fus_record_label_credit_snapshots_e5948cc7"(m."party"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "pricing_floors" m set "fus_record_label" = "fus_record_label_pricing_floors_32018f56"(m."effective_on", m."group_code", m."product"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "stock_snapshots" m set "fus_record_label" = "fus_record_label_stock_snapshots_f5d856ac"(m."lot_number", m."product", m."warehouse"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "source_lot_costs" m set "fus_record_label" = "fus_record_label_source_lot_costs_da9bcaef"(m."source"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "source_purchase_orders" m set "fus_record_label" = "fus_record_label_source_purchase_orders_934a2312"(m."period", m."source"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "source_stock_commitments" m set "fus_record_label" = "fus_record_label_source_stock_commitmen_da9bcaef"(m."source"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

alter table "commission_payouts" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "credit_controls" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "order_lines" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("product_code"::text, ''))) stored;

alter table "credit_snapshots" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("external_code"::text, ''))) stored;

alter table "pricing_floors" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("group_code"::text, '') || ' ' || coalesce("unit"::text, ''))) stored;

alter table "stock_snapshots" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("lot_number"::text, '') || ' ' || coalesce("external_code"::text, ''))) stored;

alter table "source_lot_costs" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "source_purchase_orders" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "source_stock_commitments" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

create index "commission_payouts__gin__242392e1" on "commission_payouts" using gin (fus_search);

create index "credit_controls__gin__242392e1" on "credit_controls" using gin (fus_search);

create index "order_lines__gin__242392e1" on "order_lines" using gin (fus_search);

create index "credit_snapshots__gin__242392e1" on "credit_snapshots" using gin (fus_search);

create index "pricing_floors__gin__242392e1" on "pricing_floors" using gin (fus_search);

create index "stock_snapshots__gin__242392e1" on "stock_snapshots" using gin (fus_search);

create index "source_lot_costs__gin__242392e1" on "source_lot_costs" using gin (fus_search);

create index "source_purchase_orders__gin__242392e1" on "source_purchase_orders" using gin (fus_search);

create index "source_stock_commitments__gin__242392e1" on "source_stock_commitments" using gin (fus_search);

drop trigger if exists "store_search" on "commission_payouts";

create trigger store_search before insert or update of "order" on "commission_payouts" for each row execute function "fus_record_label_commission_payouts_96021ec0_row"();

drop trigger if exists "store_search" on "credit_controls";

create trigger store_search before insert or update of "source" on "credit_controls" for each row execute function "fus_record_label_credit_controls_da9bcaef_row"();

drop trigger if exists "store_search" on "credit_snapshots";

create trigger store_search before insert or update of "party" on "credit_snapshots" for each row execute function "fus_record_label_credit_snapshots_e5948cc7_row"();

drop trigger if exists "store_search" on "order_lines";

create trigger store_search before insert or update of "order", "product_name" on "order_lines" for each row execute function "fus_record_label_order_lines_087e507b_row"();

drop trigger if exists "fus_label_5cf10080_insert" on "orders";

create trigger fus_label_5cf10080_insert after insert on "orders" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"order","key":"id","set":"\"fus_record_label_commission_payouts_96021ec0\"(m.\"order\")","table":"commission_payouts"}');

drop trigger if exists "fus_label_5cf10080_update" on "orders";

create trigger fus_label_5cf10080_update after update of "number" on "orders" for each row when (old."number" is distinct from new."number") execute function store_label_follow('{"fk":"order","key":"id","set":"\"fus_record_label_commission_payouts_96021ec0\"(m.\"order\")","table":"commission_payouts"}');

drop trigger if exists "fus_label_bb23a954_insert" on "orders";

create trigger fus_label_bb23a954_insert after insert on "orders" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"order","key":"id","set":"\"fus_record_label_order_lines_087e507b\"(m.\"order\", m.\"product_name\")","table":"order_lines"}');

drop trigger if exists "fus_label_bb23a954_update" on "orders";

create trigger fus_label_bb23a954_update after update of "number" on "orders" for each row when (old."number" is distinct from new."number") execute function store_label_follow('{"fk":"order","key":"id","set":"\"fus_record_label_order_lines_087e507b\"(m.\"order\", m.\"product_name\")","table":"order_lines"}');

drop trigger if exists "fus_label_3fc6bc35_insert" on "parties";

create trigger fus_label_3fc6bc35_insert after insert on "parties" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"party","key":"id","set":"\"fus_record_label_credit_snapshots_e5948cc7\"(m.\"party\")","table":"credit_snapshots"}');

drop trigger if exists "fus_label_3fc6bc35_update" on "parties";

create trigger fus_label_3fc6bc35_update after update of "name" on "parties" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"party","key":"id","set":"\"fus_record_label_credit_snapshots_e5948cc7\"(m.\"party\")","table":"credit_snapshots"}');

drop trigger if exists "store_search" on "pricing_floors";

create trigger store_search before insert or update of "effective_on", "group_code", "product" on "pricing_floors" for each row execute function "fus_record_label_pricing_floors_32018f56_row"();

drop trigger if exists "fus_label_085ca8b4_insert" on "products";

create trigger fus_label_085ca8b4_insert after insert on "products" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"product","key":"id","set":"\"fus_record_label_pricing_floors_32018f56\"(m.\"effective_on\", m.\"group_code\", m.\"product\")","table":"pricing_floors"}');

drop trigger if exists "fus_label_085ca8b4_update" on "products";

create trigger fus_label_085ca8b4_update after update of "name" on "products" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"product","key":"id","set":"\"fus_record_label_pricing_floors_32018f56\"(m.\"effective_on\", m.\"group_code\", m.\"product\")","table":"pricing_floors"}');

drop trigger if exists "fus_label_f370197c_insert" on "products";

create trigger fus_label_f370197c_insert after insert on "products" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"product","key":"id","set":"\"fus_record_label_stock_snapshots_f5d856ac\"(m.\"lot_number\", m.\"product\", m.\"warehouse\")","table":"stock_snapshots"}');

drop trigger if exists "fus_label_f370197c_update" on "products";

create trigger fus_label_f370197c_update after update of "name" on "products" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"product","key":"id","set":"\"fus_record_label_stock_snapshots_f5d856ac\"(m.\"lot_number\", m.\"product\", m.\"warehouse\")","table":"stock_snapshots"}');

drop trigger if exists "store_search" on "source_lot_costs";

create trigger store_search before insert or update of "source" on "source_lot_costs" for each row execute function "fus_record_label_source_lot_costs_da9bcaef_row"();

drop trigger if exists "store_search" on "source_purchase_orders";

create trigger store_search before insert or update of "period", "source" on "source_purchase_orders" for each row execute function "fus_record_label_source_purchase_orders_934a2312_row"();

drop trigger if exists "store_search" on "source_stock_commitments";

create trigger store_search before insert or update of "source" on "source_stock_commitments" for each row execute function "fus_record_label_source_stock_commitmen_da9bcaef_row"();

drop trigger if exists "store_search" on "stock_snapshots";

create trigger store_search before insert or update of "lot_number", "product", "warehouse" on "stock_snapshots" for each row execute function "fus_record_label_stock_snapshots_f5d856ac_row"();

drop trigger if exists "fus_label_0607de23_insert" on "sys_integration";

create trigger fus_label_0607de23_insert after insert on "sys_integration" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_stock_commitmen_da9bcaef\"(m.\"source\")","table":"source_stock_commitments"}');

drop trigger if exists "fus_label_0607de23_update" on "sys_integration";

create trigger fus_label_0607de23_update after update of "name" on "sys_integration" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_stock_commitmen_da9bcaef\"(m.\"source\")","table":"source_stock_commitments"}');

drop trigger if exists "fus_label_0cc045ad_insert" on "sys_integration";

create trigger fus_label_0cc045ad_insert after insert on "sys_integration" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_purchase_orders_934a2312\"(m.\"period\", m.\"source\")","table":"source_purchase_orders"}');

drop trigger if exists "fus_label_0cc045ad_update" on "sys_integration";

create trigger fus_label_0cc045ad_update after update of "name" on "sys_integration" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_purchase_orders_934a2312\"(m.\"period\", m.\"source\")","table":"source_purchase_orders"}');

drop trigger if exists "fus_label_a63f9b7e_insert" on "sys_integration";

create trigger fus_label_a63f9b7e_insert after insert on "sys_integration" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_credit_controls_da9bcaef\"(m.\"source\")","table":"credit_controls"}');

drop trigger if exists "fus_label_a63f9b7e_update" on "sys_integration";

create trigger fus_label_a63f9b7e_update after update of "name" on "sys_integration" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_credit_controls_da9bcaef\"(m.\"source\")","table":"credit_controls"}');

drop trigger if exists "fus_label_f1d91e89_insert" on "sys_integration";

create trigger fus_label_f1d91e89_insert after insert on "sys_integration" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_lot_costs_da9bcaef\"(m.\"source\")","table":"source_lot_costs"}');

drop trigger if exists "fus_label_f1d91e89_update" on "sys_integration";

create trigger fus_label_f1d91e89_update after update of "name" on "sys_integration" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_lot_costs_da9bcaef\"(m.\"source\")","table":"source_lot_costs"}');

drop trigger if exists "fus_label_bfeb4167_insert" on "warehouses";

create trigger fus_label_bfeb4167_insert after insert on "warehouses" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"warehouse","key":"id","set":"\"fus_record_label_stock_snapshots_f5d856ac\"(m.\"lot_number\", m.\"product\", m.\"warehouse\")","table":"stock_snapshots"}');

drop trigger if exists "fus_label_bfeb4167_update" on "warehouses";

create trigger fus_label_bfeb4167_update after update of "name" on "warehouses" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"warehouse","key":"id","set":"\"fus_record_label_stock_snapshots_f5d856ac\"(m.\"lot_number\", m.\"product\", m.\"warehouse\")","table":"stock_snapshots"}');
