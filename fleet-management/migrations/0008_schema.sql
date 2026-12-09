-- 0008_schema.sql: 16 step(s), from 1e1b035783091b97c61d88cafd5200303e8e56a916909e3f961fb9bebe0783bc to 71b8ca7141d61ec787b03729bbe1fc5dad9e7d975b4f5132689ba9435fc7fa67.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:trigger:tracking_lookups.store_row_rules (additive)
drop trigger if exists store_row_rules on "tracking_lookups";

-- step drop:index:tracking_lookups.tracking_lookups__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "tracking_lookups__gin__242392e1";

-- step drop:index:tracking_lookups.tracking_lookups__ix__a25ea8b3 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "tracking_lookups__ix__a25ea8b3";

-- step drop:index:tracking_lookups.tracking_lookups__ix__5e38f475 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "tracking_lookups__ix__5e38f475";

-- step drop:fk:tracking_lookups.tracking_lookups__fk__5cb6ad9e (additive)
-- operational risk: access-exclusive-lock
alter table "tracking_lookups" drop constraint if exists "tracking_lookups__fk__5cb6ad9e";

-- step drop:fk:tracking_lookups.tracking_lookups__fk__e8127085 (additive)
-- operational risk: access-exclusive-lock
alter table "tracking_lookups" drop constraint if exists "tracking_lookups__fk__e8127085";

-- step drop:notNull:tracking_lookups.token (additive)
-- operational risk: access-exclusive-lock
alter table "tracking_lookups" alter column "token" drop not null;

-- step drop:notNull:tracking_lookups.visitor (additive)
-- operational risk: access-exclusive-lock
alter table "tracking_lookups" alter column "visitor" drop not null;

-- step drop:column:tracking_lookups.token (destructive)
-- accept: drop:column:tracking_lookups.token
-- operational risk: access-exclusive-lock
alter table "tracking_lookups" drop column if exists "token" cascade;

-- step drop:column:tracking_lookups.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "tracking_lookups" drop column if exists "fus_record_label" cascade;

-- step drop:column:tracking_lookups.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "tracking_lookups" drop column if exists fus_search cascade;

-- step drop:column:tracking_lookups.delivery (destructive)
-- accept: drop:column:tracking_lookups.delivery
-- operational risk: access-exclusive-lock
alter table "tracking_lookups" drop column if exists "delivery" cascade;

-- step drop:column:tracking_lookups.visitor (destructive)
-- accept: drop:column:tracking_lookups.visitor
-- operational risk: access-exclusive-lock
alter table "tracking_lookups" drop column if exists "visitor" cascade;

-- step drop:table:tracking_lookups (destructive)
-- accept: drop:table:tracking_lookups
-- operational risk: access-exclusive-lock
drop table if exists "tracking_lookups" cascade;

-- step drop:function:fus_record_label_tracking_lookups_cebcfbe1 (additive)
drop function if exists "fus_record_label_tracking_lookups_cebcfbe1"(text) cascade;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['approval_request','deliveries','drivers','fleet_alerts','geofences','routes','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','vehicle_logs','vehicles']::text[]));
