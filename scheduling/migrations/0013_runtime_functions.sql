-- 0013_runtime_functions.sql: runtime functions, triggers and derived columns this Fuselage release changed.

alter table "booking_providers" add column "fus_record_label" text;

alter table "provider_time_off" add column "fus_record_label" text;

alter table "openings" add column "fus_record_label" text;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "booking_providers" m set "fus_record_label" = "fus_record_label_booking_providers_aa6b9e08"(m."booking", m."provider"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "provider_time_off" m set "fus_record_label" = "fus_record_label_provider_time_off_afccca9b"(m."period", m."provider"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "openings" m set "fus_record_label" = "fus_record_label_openings_97c6bb1b"(m."day", m."service"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

alter table "booking_providers" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "provider_time_off" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "openings" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

create index "booking_providers__gin__242392e1" on "booking_providers" using gin (fus_search);

create index "provider_time_off__gin__242392e1" on "provider_time_off" using gin (fus_search);

create index "openings__gin__242392e1" on "openings" using gin (fus_search);

drop trigger if exists "store_search" on "booking_providers";

create trigger store_search before insert or update of "booking", "provider" on "booking_providers" for each row execute function "fus_record_label_booking_providers_aa6b9e08_row"();

drop trigger if exists "fus_label_977ba2a4_insert" on "bookings";

create trigger fus_label_977ba2a4_insert after insert on "bookings" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"booking","key":"id","set":"\"fus_record_label_booking_providers_aa6b9e08\"(m.\"booking\", m.\"provider\")","table":"booking_providers"}');

drop trigger if exists "fus_label_977ba2a4_update" on "bookings";

create trigger fus_label_977ba2a4_update after update of "number" on "bookings" for each row when (old."number" is distinct from new."number") execute function store_label_follow('{"fk":"booking","key":"id","set":"\"fus_record_label_booking_providers_aa6b9e08\"(m.\"booking\", m.\"provider\")","table":"booking_providers"}');

drop trigger if exists "store_search" on "openings";

create trigger store_search before insert or update of "day", "service" on "openings" for each row execute function "fus_record_label_openings_97c6bb1b_row"();

drop trigger if exists "store_search" on "provider_time_off";

create trigger store_search before insert or update of "period", "provider" on "provider_time_off" for each row execute function "fus_record_label_provider_time_off_afccca9b_row"();

drop trigger if exists "fus_label_26c2b43a_insert" on "providers";

create trigger fus_label_26c2b43a_insert after insert on "providers" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"provider","key":"id","set":"\"fus_record_label_provider_time_off_afccca9b\"(m.\"period\", m.\"provider\")","table":"provider_time_off"}');

drop trigger if exists "fus_label_26c2b43a_update" on "providers";

create trigger fus_label_26c2b43a_update after update of "name" on "providers" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"provider","key":"id","set":"\"fus_record_label_provider_time_off_afccca9b\"(m.\"period\", m.\"provider\")","table":"provider_time_off"}');

drop trigger if exists "fus_label_dd53cbd2_insert" on "providers";

create trigger fus_label_dd53cbd2_insert after insert on "providers" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"provider","key":"id","set":"\"fus_record_label_booking_providers_aa6b9e08\"(m.\"booking\", m.\"provider\")","table":"booking_providers"}');

drop trigger if exists "fus_label_dd53cbd2_update" on "providers";

create trigger fus_label_dd53cbd2_update after update of "name" on "providers" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"provider","key":"id","set":"\"fus_record_label_booking_providers_aa6b9e08\"(m.\"booking\", m.\"provider\")","table":"booking_providers"}');

drop trigger if exists "fus_label_1fc82a48_insert" on "services";

create trigger fus_label_1fc82a48_insert after insert on "services" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"service","key":"id","set":"\"fus_record_label_openings_97c6bb1b\"(m.\"day\", m.\"service\")","table":"openings"}');

drop trigger if exists "fus_label_1fc82a48_update" on "services";

create trigger fus_label_1fc82a48_update after update of "name" on "services" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"service","key":"id","set":"\"fus_record_label_openings_97c6bb1b\"(m.\"day\", m.\"service\")","table":"openings"}');
