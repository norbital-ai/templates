-- 0013_schema.sql: 20 step(s), from f5825c95952a39450caaba3534b9a01213fea500e99ac2efafee1d3a3dfb4e60 to a8548bc4bdd3a6557166725bf0b89bee7738b99cba845a832b69f762517736ad.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step replace:index:sys_memory.sys_memory__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "sys_memory__gin__242392e1";

-- step replace:column:sys_memory.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "sys_memory" drop column if exists fus_search cascade;

-- step create:extension:vector (additive)
create extension if not exists vector;

-- step create:column:sys_memory.concepts (additive)
-- operational risk: access-exclusive-lock
alter table "sys_memory" add column "concepts" text[] default '{}'::text[];

-- step replace:column:sys_memory.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "sys_memory" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_memory_5885c30b"("title"), '') || ' ' || coalesce("text"::text, '') || ' ' || coalesce(fus_search_join("concepts"::text[]), ''))) stored;

-- step replace:history:schema:sys_memory (additive)
select fus_history_register('sys_memory','{"check":{"replaced":{"or":[{"superseded_by":{"is_null":true}},{"status":{"eq":"superseded"}}]}},"fields":{"concepts":{"default":[],"kind":"text","many":true},"created_at":{"default":{"var":"now"},"kind":"instant"},"owner":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_user"},"reviewed":{"kind":"int","optional":true},"revision":{"default":1,"kind":"int"},"saved_by":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_user"},"status":{"default":"current","kind":"enum","values":["current","superseded","obsolete"]},"superseded_by":{"kind":"text","optional":true},"text":{"kind":"text","max":2000},"title":{"kind":"text","max":120},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"indexes":[{"on":["owner","updated_at"]},{"on":["owner","created_at"]}],"key":"uuid","record_label":"record.title","search":{"semantic":{"dim":1536,"fields":["title","text"],"model":"default"},"text":["text","concepts"]},"unique":[{"fields":["owner","title"],"name":"title"}]}'::jsonb);

-- step create:column:sys_memory.status (additive)
-- operational risk: access-exclusive-lock
alter table "sys_memory" add column "status" text default 'current'::text;

-- step create:column:sys_memory.superseded_by (additive)
-- operational risk: access-exclusive-lock
alter table "sys_memory" add column "superseded_by" text;

-- step create:column:sys_memory.reviewed (additive)
-- operational risk: access-exclusive-lock
alter table "sys_memory" add column "reviewed" int;

-- step create:column:sys_memory.fus_embedding (backfill)
-- operational risk: access-exclusive-lock
alter table "sys_memory" add column fus_embedding vector(1536);

-- step create:notNull:sys_memory.concepts (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_memory" where "concepts" is null' into n;
	if n > 0 then raise exception 'notNull:sys_memory.concepts refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_memory" alter column "concepts" set not null;

-- step create:notNull:sys_memory.status (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_memory" where "status" is null' into n;
	if n > 0 then raise exception 'notNull:sys_memory.status refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_memory" alter column "status" set not null;

-- step create:constraint:sys_memory.sys_memory__ck__ea7e531f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_memory" where (not jsonb_path_exists(to_jsonb("concepts"), ''strict $[*] ? (@.type() != "string")'')) is false' into n;
	if n > 0 then raise exception 'sys_memory__ck__ea7e531f refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_memory" add constraint "sys_memory__ck__ea7e531f" check (not jsonb_path_exists(to_jsonb("concepts"), 'strict $[*] ? (@.type() != "string")'));

-- step create:constraint:sys_memory.sys_memory__ck__78a6e00c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_memory" where ("status" in (''current'', ''superseded'', ''obsolete'')) is false' into n;
	if n > 0 then raise exception 'sys_memory__ck__78a6e00c refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_memory" add constraint "sys_memory__ck__78a6e00c" check ("status" in ('current', 'superseded', 'obsolete'));

-- step create:constraint:sys_memory.sys_memory__ck__c68ccdbc (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_memory" where (("superseded_by" is null or coalesce("status" = ''superseded''::text, false))) is false' into n;
	if n > 0 then raise exception 'sys_memory__ck__c68ccdbc refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_memory" add constraint "sys_memory__ck__c68ccdbc" check (("superseded_by" is null or coalesce("status" = 'superseded'::text, false)));

-- step replace:index:sys_memory.sys_memory__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_memory__gin__242392e1" on "sys_memory" using gin (fus_search);

-- step create:index:sys_memory.sys_memory__gin__debefa95 (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_memory__gin__debefa95" on "sys_memory" using gin ("concepts");

-- step create:index:sys_memory.sys_memory__hnsw__6b8a17de (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_memory__hnsw__6b8a17de" on "sys_memory" using hnsw (fus_embedding vector_cosine_ops);

-- step create:index:sys_memory.sys_memory__ix__d5a86513 (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_memory__ix__d5a86513" on "sys_memory" ("owner", "updated_at");

-- step create:index:sys_memory.sys_memory__ix__e01434ed (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_memory__ix__e01434ed" on "sys_memory" ("owner", "created_at");
