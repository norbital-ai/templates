-- 0013_runtime_functions.sql: runtime functions, triggers and derived columns this Fuselage release changed.

alter table "report_subscription" add column "fus_record_label" text;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "report_subscription" m set "fus_record_label" = "fus_record_label_report_subscription_a617c25b"(m."user"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

alter table "report_subscription" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

create index "report_subscription__gin__242392e1" on "report_subscription" using gin (fus_search);

drop trigger if exists "store_search" on "report_subscription";

create trigger store_search before insert or update of "user" on "report_subscription" for each row execute function "fus_record_label_report_subscription_a617c25b_row"();

drop trigger if exists "fus_label_e4000c37_insert" on "sys_user";

create trigger fus_label_e4000c37_insert after insert on "sys_user" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"user","key":"id","set":"\"fus_record_label_report_subscription_a617c25b\"(m.\"user\")","table":"report_subscription"}');

drop trigger if exists "fus_label_e4000c37_update" on "sys_user";

create trigger fus_label_e4000c37_update after update of "name" on "sys_user" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"user","key":"id","set":"\"fus_record_label_report_subscription_a617c25b\"(m.\"user\")","table":"report_subscription"}');
