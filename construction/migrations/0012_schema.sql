-- 0012_schema.sql: 10 step(s), from 235356949789284849638fb832e066f23108b7e2a6720a3342ed69f190fc51bf to 3eb095c4152212e00ad230404edf98eebc43ba78f71f768b55da4b72ff8e023d.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:index:activities.activities__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "activities__gin__242392e1";

-- step replace:column:activities.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "activities" drop column if exists fus_search cascade;

-- step create:function:activities.fus_i18n (additive)
create or replace function "activities__i18n__624c9554"() returns trigger language plpgsql as $store_i18n$ begin if new."title" is distinct from old."title" then new."fus_i18n" := new."fus_i18n" - 'title'; end if; if new."description" is distinct from old."description" then new."fus_i18n" := new."fus_i18n" - 'description'; end if; return new; end $store_i18n$;

-- step create:function:store_i18n_text (additive)
create or replace function store_i18n_text(i18n jsonb, field text) returns text language sql immutable parallel safe return (select string_agg(value, ' ' order by key) from jsonb_each_text(i18n -> field) where key <> 'of');

-- step create:column:activities.fus_i18n (backfill)
-- operational risk: access-exclusive-lock
alter table "activities" add column "fus_i18n" jsonb;

-- step replace:column:activities.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "activities" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_activities_5885c30b"("title"), '') || ' ' || coalesce("title"::text, '') || ' ' || coalesce("description"::text, '') || ' ' || coalesce(store_i18n_text("fus_i18n", 'title'), '') || ' ' || coalesce(store_i18n_text("fus_i18n", 'description'), ''))) stored;

-- step replace:history:schema:activities (additive)
select fus_history_register('activities','{"audit":true,"fields":{"about":{"inverse":"activities","kind":"ref","on_delete":"cascade","to":["projects","tasks","contracts","contacts"]},"attachments":{"accept":["*/*"],"kind":"file","many":true,"max":"20MiB","optional":true},"author":{"kind":"ref","optional":true,"to":"sys_user"},"description":{"kind":"text","optional":true,"translate":true},"occurred_at":{"default":{"var":"now"},"kind":"instant"},"project_id":{"inverse":"project_activities","kind":"ref","on_delete":"cascade","optional":true,"to":"projects"},"source_message_id":{"inverse":"activities","kind":"ref","on_delete":"set_null","optional":true,"to":"project_messages"},"title":{"kind":"text","translate":true}},"indexes":[{"on":["occurred_at"]},{"on":["project_id","occurred_at"]}],"record_label":"record.title","search":{"text":["title","description"]}}'::jsonb);

-- step replace:index:activities.activities__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "activities__gin__242392e1" on "activities" using gin (fus_search);

-- step create:trigger:activities.store_i18n (additive)
create trigger store_i18n before update of "title", "description" on "activities" for each row execute function "activities__i18n__624c9554"();

-- step create:index:activities.activities__ix__5aef6b5d (additive)
-- operational risk: writes-blocked, table-scan
create index "activities__ix__5aef6b5d" on "activities" ("id") where ((btrim("title") <> '' and not coalesce("fus_i18n" ? 'title', false)) or (btrim("description") <> '' and not coalesce("fus_i18n" ? 'description', false)));
