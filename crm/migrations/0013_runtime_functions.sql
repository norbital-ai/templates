-- 0013_runtime_functions.sql: runtime functions, triggers and derived columns this Fuselage release changed.

alter table "meeting_speakers" drop column if exists fus_search cascade;

alter table "cohort_members" add column "fus_record_label" text;

alter table "meeting_speakers" add column "fus_record_label" text;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "cohort_members" m set "fus_record_label" = "fus_record_label_cohort_members_55d5b525"(m."cohort", m."contact"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "meeting_speakers" m set "fus_record_label" = "fus_record_label_meeting_speakers_be57f4c8"(m."contact", m."label", m."name"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

alter table "cohort_members" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

alter table "meeting_speakers" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("label"::text, '') || ' ' || coalesce("name"::text, ''))) stored;

create index "cohort_members__gin__242392e1" on "cohort_members" using gin (fus_search);

create index "meeting_speakers__gin__242392e1" on "meeting_speakers" using gin (fus_search);

drop trigger if exists "store_search" on "cohort_members";

create trigger store_search before insert or update of "cohort", "contact" on "cohort_members" for each row execute function "fus_record_label_cohort_members_55d5b525_row"();

drop trigger if exists "fus_label_dc13250f_insert" on "cohorts";

create trigger fus_label_dc13250f_insert after insert on "cohorts" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"cohort","key":"id","set":"\"fus_record_label_cohort_members_55d5b525\"(m.\"cohort\", m.\"contact\")","table":"cohort_members"}');

drop trigger if exists "fus_label_dc13250f_update" on "cohorts";

create trigger fus_label_dc13250f_update after update of "name" on "cohorts" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"cohort","key":"id","set":"\"fus_record_label_cohort_members_55d5b525\"(m.\"cohort\", m.\"contact\")","table":"cohort_members"}');

drop trigger if exists "fus_label_6f3df410_insert" on "contacts";

create trigger fus_label_6f3df410_insert after insert on "contacts" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"contact","key":"id","set":"\"fus_record_label_meeting_speakers_be57f4c8\"(m.\"contact\", m.\"label\", m.\"name\")","table":"meeting_speakers"}');

drop trigger if exists "fus_label_6f3df410_update" on "contacts";

create trigger fus_label_6f3df410_update after update of "full_name" on "contacts" for each row when (old."full_name" is distinct from new."full_name") execute function store_label_follow('{"fk":"contact","key":"id","set":"\"fus_record_label_meeting_speakers_be57f4c8\"(m.\"contact\", m.\"label\", m.\"name\")","table":"meeting_speakers"}');

drop trigger if exists "fus_label_850f4c55_insert" on "contacts";

create trigger fus_label_850f4c55_insert after insert on "contacts" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"contact","key":"id","set":"\"fus_record_label_cohort_members_55d5b525\"(m.\"cohort\", m.\"contact\")","table":"cohort_members"}');

drop trigger if exists "fus_label_850f4c55_update" on "contacts";

create trigger fus_label_850f4c55_update after update of "full_name" on "contacts" for each row when (old."full_name" is distinct from new."full_name") execute function store_label_follow('{"fk":"contact","key":"id","set":"\"fus_record_label_cohort_members_55d5b525\"(m.\"cohort\", m.\"contact\")","table":"cohort_members"}');

drop trigger if exists "store_search" on "meeting_speakers";

create trigger store_search before insert or update of "contact", "label", "name" on "meeting_speakers" for each row execute function "fus_record_label_meeting_speakers_be57f4c8_row"();
