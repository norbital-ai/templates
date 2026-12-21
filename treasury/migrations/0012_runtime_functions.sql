-- 0012_runtime_functions.sql: runtime functions, triggers and derived columns this Fuselage release changed.

alter table "supplier_bank" add column "fus_record_label" text;

alter table "invoice_line" add column "fus_record_label" text;

alter table "po_financing" add column "fus_record_label" text;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "supplier_bank" m set "fus_record_label" = "fus_record_label_supplier_bank_3d3260a2"(m."bank"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "invoice_line" m set "fus_record_label" = "fus_record_label_invoice_line_1923ce59"(m."po_line"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "po_financing" m set "fus_record_label" = "fus_record_label_po_financing_1e33bdb6"(m."drawdown", m."purchase_order"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

alter table "supplier_bank" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "invoice_line" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "po_financing" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

create index "supplier_bank__gin__242392e1" on "supplier_bank" using gin (fus_search);

create index "invoice_line__gin__242392e1" on "invoice_line" using gin (fus_search);

create index "po_financing__gin__242392e1" on "po_financing" using gin (fus_search);

drop trigger if exists "fus_label_dd824958_insert" on "bank";

create trigger fus_label_dd824958_insert after insert on "bank" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"bank","key":"id","set":"\"fus_record_label_supplier_bank_3d3260a2\"(m.\"bank\")","table":"supplier_bank"}');

drop trigger if exists "fus_label_dd824958_update" on "bank";

create trigger fus_label_dd824958_update after update of "code" on "bank" for each row when (old."code" is distinct from new."code") execute function store_label_follow('{"fk":"bank","key":"id","set":"\"fus_record_label_supplier_bank_3d3260a2\"(m.\"bank\")","table":"supplier_bank"}');

drop trigger if exists "fus_label_0cddab03_insert" on "drawdown";

create trigger fus_label_0cddab03_insert after insert on "drawdown" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"drawdown","key":"id","set":"\"fus_record_label_po_financing_1e33bdb6\"(m.\"drawdown\", m.\"purchase_order\")","table":"po_financing"}');

drop trigger if exists "fus_label_0cddab03_update" on "drawdown";

create trigger fus_label_0cddab03_update after update of "bank_reference", "product" on "drawdown" for each row when (old."bank_reference" is distinct from new."bank_reference" or old."product" is distinct from new."product") execute function store_label_follow('{"fk":"drawdown","key":"id","set":"\"fus_record_label_po_financing_1e33bdb6\"(m.\"drawdown\", m.\"purchase_order\")","table":"po_financing"}');

drop trigger if exists "store_search" on "invoice_line";

create trigger store_search before insert or update of "po_line" on "invoice_line" for each row execute function "fus_record_label_invoice_line_1923ce59_row"();

drop trigger if exists "store_search" on "po_financing";

create trigger store_search before insert or update of "drawdown", "purchase_order" on "po_financing" for each row execute function "fus_record_label_po_financing_1e33bdb6_row"();

drop trigger if exists "fus_label_6e1dfc5a_insert" on "po_line";

create trigger fus_label_6e1dfc5a_insert after insert on "po_line" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"po_line","key":"id","set":"\"fus_record_label_invoice_line_1923ce59\"(m.\"po_line\")","table":"invoice_line"}');

drop trigger if exists "fus_label_6e1dfc5a_update" on "po_line";

create trigger fus_label_6e1dfc5a_update after update of "item" on "po_line" for each row when (old."item" is distinct from new."item") execute function store_label_follow('{"fk":"po_line","key":"id","set":"\"fus_record_label_invoice_line_1923ce59\"(m.\"po_line\")","table":"invoice_line"}');

drop trigger if exists "fus_label_43d02371_insert" on "purchase_order";

create trigger fus_label_43d02371_insert after insert on "purchase_order" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"purchase_order","key":"id","set":"\"fus_record_label_po_financing_1e33bdb6\"(m.\"drawdown\", m.\"purchase_order\")","table":"po_financing"}');

drop trigger if exists "fus_label_43d02371_update" on "purchase_order";

create trigger fus_label_43d02371_update after update of "po_number" on "purchase_order" for each row when (old."po_number" is distinct from new."po_number") execute function store_label_follow('{"fk":"purchase_order","key":"id","set":"\"fus_record_label_po_financing_1e33bdb6\"(m.\"drawdown\", m.\"purchase_order\")","table":"po_financing"}');

drop trigger if exists "store_search" on "supplier_bank";

create trigger store_search before insert or update of "bank" on "supplier_bank" for each row execute function "fus_record_label_supplier_bank_3d3260a2_row"();
