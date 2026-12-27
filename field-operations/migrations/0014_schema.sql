-- 0014_schema.sql: 10 step(s), from 794f17098a8275a5cf0f0e020f2602eb5965e8405204456869b886f8812fb518 to b72cc5978aee57e3c0e1bbbcd79753066af3a700c80dc4ce9386fd12a822a1fb.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:index:job_assignments.job_assignments__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "job_assignments__gin__242392e1";

-- step replace:column:job_assignments.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "job_assignments" drop column if exists fus_search cascade;

-- step create:function:job_assignments.fus_i18n (additive)
create or replace function "job_assignments__i18n__28158d9d"() returns trigger language plpgsql as $store_i18n$ begin if new."title" is distinct from old."title" then new."fus_i18n" := new."fus_i18n" - 'title'; end if; if new."nature" is distinct from old."nature" then new."fus_i18n" := new."fus_i18n" - 'nature'; end if; if new."description" is distinct from old."description" then new."fus_i18n" := new."fus_i18n" - 'description'; end if; if new."summary" is distinct from old."summary" then new."fus_i18n" := new."fus_i18n" - 'summary'; end if; return new; end $store_i18n$;

-- step create:function:store_i18n_text (additive)
create or replace function store_i18n_text(i18n jsonb, field text) returns text language sql immutable parallel safe return (select string_agg(value, ' ' order by key) from jsonb_each_text(i18n -> field) where key <> 'of');

-- step create:column:job_assignments.fus_i18n (backfill)
-- operational risk: access-exclusive-lock
alter table "job_assignments" add column "fus_i18n" jsonb;

-- step replace:column:job_assignments.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "job_assignments" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_job_assignments_5885c30b"("title"), '') || ' ' || coalesce("title"::text, '') || ' ' || coalesce("nature"::text, '') || ' ' || coalesce("summary"::text, '') || ' ' || coalesce(store_i18n_text("fus_i18n", 'title'), '') || ' ' || coalesce(store_i18n_text("fus_i18n", 'nature'), '') || ' ' || coalesce(store_i18n_text("fus_i18n", 'summary'), ''))) stored;

-- step replace:history:schema:job_assignments (additive)
select fus_history_register('job_assignments','{"audit":true,"fields":{"amount_charged":{"currency":"SGD","kind":"money","optional":true},"assignee_contact":{"kind":"text","optional":true},"assignee_user_id":{"kind":"ref","optional":true,"to":"sys_user"},"completed_at":{"kind":"instant","optional":true},"description":{"kind":"text","translate":true},"dispatched_at":{"kind":"instant","optional":true},"external_ref":{"kind":"text","optional":true},"location":{"kind":"point","optional":true},"location_address":{"kind":"text","optional":true},"nature":{"kind":"text","optional":true,"translate":true},"open_findings":{"kind":"count","of":"suspicion_logs","where":{"status":{"eq":"open"}}},"scheduled_for":{"kind":"date"},"site_id":{"inverse":"job_assignments","kind":"ref","to":"sites"},"source_message_id":{"hidden":true,"kind":"text","optional":true},"status":{"initial":"pending","kind":"state","states":{"completed":{"stamp":"completed_at","to":["pending"]},"pending":{"to":["completed"]}}},"summary":{"kind":"text","optional":true,"translate":true},"suspicion_checked_at":{"hidden":true,"kind":"instant","optional":true},"title":{"kind":"text","translate":true}},"indexes":[{"on":["scheduled_for"]},{"on":["suspicion_checked_at"]}],"record_label":"record.title","search":{"semantic":{"dim":1536,"fields":["title","description","summary"],"model":"default"},"text":["title","nature","summary","site_id"]},"unique":[{"fields":["external_ref"],"name":"external_ref"},{"fields":["source_message_id"],"name":"source_message_id"}]}'::jsonb);

-- step replace:index:job_assignments.job_assignments__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "job_assignments__gin__242392e1" on "job_assignments" using gin (fus_search);

-- step create:trigger:job_assignments.store_i18n (additive)
create trigger store_i18n before update of "title", "nature", "description", "summary" on "job_assignments" for each row execute function "job_assignments__i18n__28158d9d"();

-- step create:index:job_assignments.job_assignments__ix__1d200d05 (additive)
-- operational risk: writes-blocked, table-scan
create index "job_assignments__ix__1d200d05" on "job_assignments" ("id") where ((btrim("title") <> '' and not coalesce("fus_i18n" ? 'title', false)) or (btrim("nature") <> '' and not coalesce("fus_i18n" ? 'nature', false)) or (btrim("description") <> '' and not coalesce("fus_i18n" ? 'description', false)) or (btrim("summary") <> '' and not coalesce("fus_i18n" ? 'summary', false)));
