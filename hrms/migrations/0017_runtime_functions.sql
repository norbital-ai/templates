-- 0017_runtime_functions.sql: runtime functions, triggers and derived columns this Fuselage release changed.

alter table "employment" drop column if exists fus_search cascade;

alter table "adhoc_catalog_entry" drop column if exists fus_search cascade;

alter table "claim_catalog_entry" drop column if exists fus_search cascade;

alter table "leave_catalog_entry" drop column if exists fus_search cascade;

alter table "loan_catalog_entry" drop column if exists fus_search cascade;

alter table "employee_balance" add column "fus_record_label" text;

alter table "employment" add column "fus_record_label" text;

alter table "adhoc_catalog_entry" add column "fus_record_label" text;

alter table "claim_catalog_entry" add column "fus_record_label" text;

alter table "leave_catalog_entry" add column "fus_record_label" text;

alter table "loan_catalog_entry" add column "fus_record_label" text;

alter table "loan_catalog_entry_repayment" add column "fus_record_label" text;

alter table "pay_amendment" add column "fus_record_label" text;

alter table "payslip" add column "fus_record_label" text;

alter table "roster_entry" add column "fus_record_label" text;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "employee_balance" m set "fus_record_label" = "fus_record_label_employee_balance_df67665a"(m."employee_id"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "employment" m set "fus_record_label" = "fus_record_label_employment_c1e153e8"(m."effective_range", m."employee_id", m."employee_number"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "adhoc_catalog_entry" m set "fus_record_label" = "fus_record_label_adhoc_catalog_entry_e531e885"(m."catalog_code", m."employment_id", m."quantity"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "claim_catalog_entry" m set "fus_record_label" = "fus_record_label_claim_catalog_entry_7b9dcd72"(m."catalog_code", m."employment_id", m."quantity", m."unit"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "leave_catalog_entry" m set "fus_record_label" = "fus_record_label_leave_catalog_entry_6d164390"(m."catalog_code", m."employment_id"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "loan_catalog_entry" m set "fus_record_label" = "fus_record_label_loan_catalog_entry_6d164390"(m."catalog_code", m."employment_id"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "loan_catalog_entry_repayment" m set "fus_record_label" = "fus_record_label_loan_catalog_entry_rep_7732c9b5"(m."amount", m."employment_id", m."paid_on"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "pay_amendment" m set "fus_record_label" = "fus_record_label_pay_amendment_8b718ce0"(m."employee_id", m."period"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "payslip" m set "fus_record_label" = "fus_record_label_payslip_ff8fa9ff"(m."employee_id", m."period"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "roster_entry" m set "fus_record_label" = "fus_record_label_roster_entry_ab9433d0"(m."employment_id", m."work_date"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

alter table "employee_balance" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "employment" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("employee_number"::text, ''))) stored;

alter table "adhoc_catalog_entry" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "claim_catalog_entry" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "leave_catalog_entry" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "loan_catalog_entry" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "loan_catalog_entry_repayment" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "pay_amendment" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "payslip" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "roster_entry" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

create index "employee_balance__gin__242392e1" on "employee_balance" using gin (fus_search);

create index "employment__gin__242392e1" on "employment" using gin (fus_search);

create index "adhoc_catalog_entry__gin__242392e1" on "adhoc_catalog_entry" using gin (fus_search);

create index "claim_catalog_entry__gin__242392e1" on "claim_catalog_entry" using gin (fus_search);

create index "leave_catalog_entry__gin__242392e1" on "leave_catalog_entry" using gin (fus_search);

create index "loan_catalog_entry__gin__242392e1" on "loan_catalog_entry" using gin (fus_search);

create index "loan_catalog_entry_repayment__gin__242392e1" on "loan_catalog_entry_repayment" using gin (fus_search);

create index "pay_amendment__gin__242392e1" on "pay_amendment" using gin (fus_search);

create index "payslip__gin__242392e1" on "payslip" using gin (fus_search);

create index "roster_entry__gin__242392e1" on "roster_entry" using gin (fus_search);

drop trigger if exists "store_search" on "adhoc_catalog_entry";

create trigger store_search before insert or update of "catalog_code", "employment_id", "quantity" on "adhoc_catalog_entry" for each row execute function "fus_record_label_adhoc_catalog_entry_e531e885_row"();

drop trigger if exists "store_search" on "claim_catalog_entry";

create trigger store_search before insert or update of "catalog_code", "employment_id", "quantity", "unit" on "claim_catalog_entry" for each row execute function "fus_record_label_claim_catalog_entry_7b9dcd72_row"();

drop trigger if exists "store_search" on "employee_balance";

create trigger store_search before insert or update of "employee_id" on "employee_balance" for each row execute function "fus_record_label_employee_balance_df67665a_row"();

drop trigger if exists "fus_label_ac647f8e_insert" on "employee_profile";

create trigger fus_label_ac647f8e_insert after insert on "employee_profile" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employee_id","key":"id","set":"\"fus_record_label_employee_balance_df67665a\"(m.\"employee_id\")","table":"employee_balance"}');

drop trigger if exists "fus_label_ac647f8e_update" on "employee_profile";

create trigger fus_label_ac647f8e_update after update of "name" on "employee_profile" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"employee_id","key":"id","set":"\"fus_record_label_employee_balance_df67665a\"(m.\"employee_id\")","table":"employee_balance"}');

drop trigger if exists "fus_label_d2cfd4a3_insert" on "employee_profile";

create trigger fus_label_d2cfd4a3_insert after insert on "employee_profile" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employee_id","key":"id","set":"\"fus_record_label_employment_c1e153e8\"(m.\"effective_range\", m.\"employee_id\", m.\"employee_number\")","table":"employment"}');

drop trigger if exists "fus_label_d2cfd4a3_update" on "employee_profile";

create trigger fus_label_d2cfd4a3_update after update of "name" on "employee_profile" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"employee_id","key":"id","set":"\"fus_record_label_employment_c1e153e8\"(m.\"effective_range\", m.\"employee_id\", m.\"employee_number\")","table":"employment"}');

drop trigger if exists "fus_label_e11aae72_insert" on "employee_profile";

create trigger fus_label_e11aae72_insert after insert on "employee_profile" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employee_id","key":"id","set":"\"fus_record_label_payslip_ff8fa9ff\"(m.\"employee_id\", m.\"period\")","table":"payslip"}');

drop trigger if exists "fus_label_e11aae72_update" on "employee_profile";

create trigger fus_label_e11aae72_update after update of "name" on "employee_profile" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"employee_id","key":"id","set":"\"fus_record_label_payslip_ff8fa9ff\"(m.\"employee_id\", m.\"period\")","table":"payslip"}');

drop trigger if exists "fus_label_e640c546_insert" on "employee_profile";

create trigger fus_label_e640c546_insert after insert on "employee_profile" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employee_id","key":"id","set":"\"fus_record_label_pay_amendment_8b718ce0\"(m.\"employee_id\", m.\"period\")","table":"pay_amendment"}');

drop trigger if exists "fus_label_e640c546_update" on "employee_profile";

create trigger fus_label_e640c546_update after update of "name" on "employee_profile" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"employee_id","key":"id","set":"\"fus_record_label_pay_amendment_8b718ce0\"(m.\"employee_id\", m.\"period\")","table":"pay_amendment"}');

drop trigger if exists "fus_label_0bdd6359_insert" on "employment";

create trigger fus_label_0bdd6359_insert after insert on "employment" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_roster_entry_ab9433d0\"(m.\"employment_id\", m.\"work_date\")","table":"roster_entry"}');

drop trigger if exists "fus_label_0bdd6359_update" on "employment";

create trigger fus_label_0bdd6359_update after update of "employee_number" on "employment" for each row when (old."employee_number" is distinct from new."employee_number") execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_roster_entry_ab9433d0\"(m.\"employment_id\", m.\"work_date\")","table":"roster_entry"}');

drop trigger if exists "fus_label_55761f40_insert" on "employment";

create trigger fus_label_55761f40_insert after insert on "employment" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_loan_catalog_entry_rep_7732c9b5\"(m.\"amount\", m.\"employment_id\", m.\"paid_on\")","table":"loan_catalog_entry_repayment"}');

drop trigger if exists "fus_label_55761f40_update" on "employment";

create trigger fus_label_55761f40_update after update of "employee_number" on "employment" for each row when (old."employee_number" is distinct from new."employee_number") execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_loan_catalog_entry_rep_7732c9b5\"(m.\"amount\", m.\"employment_id\", m.\"paid_on\")","table":"loan_catalog_entry_repayment"}');

drop trigger if exists "fus_label_7311361d_insert" on "employment";

create trigger fus_label_7311361d_insert after insert on "employment" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_loan_catalog_entry_6d164390\"(m.\"catalog_code\", m.\"employment_id\")","table":"loan_catalog_entry"}');

drop trigger if exists "fus_label_7311361d_update" on "employment";

create trigger fus_label_7311361d_update after update of "employee_number" on "employment" for each row when (old."employee_number" is distinct from new."employee_number") execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_loan_catalog_entry_6d164390\"(m.\"catalog_code\", m.\"employment_id\")","table":"loan_catalog_entry"}');

drop trigger if exists "fus_label_d6a5fd96_insert" on "employment";

create trigger fus_label_d6a5fd96_insert after insert on "employment" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_claim_catalog_entry_7b9dcd72\"(m.\"catalog_code\", m.\"employment_id\", m.\"quantity\", m.\"unit\")","table":"claim_catalog_entry"}');

drop trigger if exists "fus_label_d6a5fd96_update" on "employment";

create trigger fus_label_d6a5fd96_update after update of "employee_number" on "employment" for each row when (old."employee_number" is distinct from new."employee_number") execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_claim_catalog_entry_7b9dcd72\"(m.\"catalog_code\", m.\"employment_id\", m.\"quantity\", m.\"unit\")","table":"claim_catalog_entry"}');

drop trigger if exists "fus_label_e7394505_insert" on "employment";

create trigger fus_label_e7394505_insert after insert on "employment" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_adhoc_catalog_entry_e531e885\"(m.\"catalog_code\", m.\"employment_id\", m.\"quantity\")","table":"adhoc_catalog_entry"}');

drop trigger if exists "fus_label_e7394505_update" on "employment";

create trigger fus_label_e7394505_update after update of "employee_number" on "employment" for each row when (old."employee_number" is distinct from new."employee_number") execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_adhoc_catalog_entry_e531e885\"(m.\"catalog_code\", m.\"employment_id\", m.\"quantity\")","table":"adhoc_catalog_entry"}');

drop trigger if exists "fus_label_ea97d671_insert" on "employment";

create trigger fus_label_ea97d671_insert after insert on "employment" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_leave_catalog_entry_6d164390\"(m.\"catalog_code\", m.\"employment_id\")","table":"leave_catalog_entry"}');

drop trigger if exists "fus_label_ea97d671_update" on "employment";

create trigger fus_label_ea97d671_update after update of "employee_number" on "employment" for each row when (old."employee_number" is distinct from new."employee_number") execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_leave_catalog_entry_6d164390\"(m.\"catalog_code\", m.\"employment_id\")","table":"leave_catalog_entry"}');

drop trigger if exists "store_search" on "employment";

create trigger store_search before insert or update of "effective_range", "employee_id", "employee_number" on "employment" for each row execute function "fus_record_label_employment_c1e153e8_row"();

drop trigger if exists "store_search" on "leave_catalog_entry";

create trigger store_search before insert or update of "catalog_code", "employment_id" on "leave_catalog_entry" for each row execute function "fus_record_label_leave_catalog_entry_6d164390_row"();

drop trigger if exists "store_search" on "loan_catalog_entry";

create trigger store_search before insert or update of "catalog_code", "employment_id" on "loan_catalog_entry" for each row execute function "fus_record_label_loan_catalog_entry_6d164390_row"();

drop trigger if exists "store_search" on "loan_catalog_entry_repayment";

create trigger store_search before insert or update of "amount", "employment_id", "paid_on" on "loan_catalog_entry_repayment" for each row execute function "fus_record_label_loan_catalog_entry_rep_7732c9b5_row"();

drop trigger if exists "store_search" on "pay_amendment";

create trigger store_search before insert or update of "employee_id", "period" on "pay_amendment" for each row execute function "fus_record_label_pay_amendment_8b718ce0_row"();

drop trigger if exists "store_search" on "payslip";

create trigger store_search before insert or update of "employee_id", "period" on "payslip" for each row execute function "fus_record_label_payslip_ff8fa9ff_row"();

drop trigger if exists "store_search" on "roster_entry";

create trigger store_search before insert or update of "employment_id", "work_date" on "roster_entry" for each row execute function "fus_record_label_roster_entry_ab9433d0_row"();
