-- 0046_schema.sql: 57 step(s), from 758154dc21532d7b48daae33e498331973d5823d8430bd58ff5ccc2a7642a922 to 3bb0b9ad52fe6891cfef971f00f43a3d862c978eba228a5922b168b1a0b9aa99.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:trigger:source_payables.store_row_rules (additive)
drop trigger if exists store_row_rules on "source_payables";

-- step drop:trigger:source_receivables.store_row_rules (additive)
drop trigger if exists store_row_rules on "source_receivables";

-- step drop:index:source_payables.source_payables__ix__7703c55b (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_payables__ix__7703c55b";

-- step drop:index:source_receivables.source_receivables__ix__7703c55b (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_receivables__ix__7703c55b";

-- step drop:fk:source_payables.source_payables__fk__5ddafbd8 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__fk__5ddafbd8";

-- step drop:fk:source_receivables.source_receivables__fk__5ddafbd8 (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__fk__5ddafbd8";

-- step drop:constraint:source_payables.source_payables__ck__83faede1 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__ck__83faede1";

-- step drop:constraint:source_payables.source_payables__ck__7414a4a0 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__ck__7414a4a0";

-- step drop:constraint:source_payables.source_payables__ck__98c346b3 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__ck__98c346b3";

-- step drop:constraint:source_payables.source_payables__ck__50d89d25 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__ck__50d89d25";

-- step drop:constraint:source_payables.source_payables__ck__2380945c (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__ck__2380945c";

-- step drop:constraint:source_payables.source_payables__ck__a46b0a73 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__ck__a46b0a73";

-- step drop:constraint:source_payables.source_payables__ck__c38e7568 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__ck__c38e7568";

-- step drop:constraint:source_payables.source_payables__uq__12a169a0 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" drop constraint if exists "source_payables__uq__12a169a0";

-- step drop:constraint:source_receivables.source_receivables__ck__7414a4a0 (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__ck__7414a4a0";

-- step drop:constraint:source_receivables.source_receivables__ck__82322caf (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__ck__82322caf";

-- step drop:constraint:source_receivables.source_receivables__ck__50d89d25 (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__ck__50d89d25";

-- step drop:constraint:source_receivables.source_receivables__ck__d3ddc785 (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__ck__d3ddc785";

-- step drop:constraint:source_receivables.source_receivables__ck__a46b0a73 (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__ck__a46b0a73";

-- step drop:constraint:source_receivables.source_receivables__ck__c38e7568 (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__ck__c38e7568";

-- step drop:constraint:source_receivables.source_receivables__uq__12a169a0 (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop constraint if exists "source_receivables__uq__12a169a0";

-- step drop:notNull:source_payables.currency (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" alter column "currency" drop not null;

-- step drop:notNull:source_payables.entries (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" alter column "entries" drop not null;

-- step drop:notNull:source_payables.observed_at (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" alter column "observed_at" drop not null;

-- step drop:notNull:source_payables.shard (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" alter column "shard" drop not null;

-- step drop:notNull:source_payables.shard_count (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" alter column "shard_count" drop not null;

-- step drop:notNull:source_payables.source (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" alter column "source" drop not null;

-- step drop:notNull:source_receivables.currency (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" alter column "currency" drop not null;

-- step drop:notNull:source_receivables.entries (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" alter column "entries" drop not null;

-- step drop:notNull:source_receivables.observed_at (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" alter column "observed_at" drop not null;

-- step drop:notNull:source_receivables.shard (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" alter column "shard" drop not null;

-- step drop:notNull:source_receivables.shard_count (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" alter column "shard_count" drop not null;

-- step drop:notNull:source_receivables.source (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" alter column "source" drop not null;

-- step drop:default:source_payables.shard (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" alter column "shard" drop default;

-- step drop:default:source_payables.shard_count (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" alter column "shard_count" drop default;

-- step drop:default:source_receivables.shard (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" alter column "shard" drop default;

-- step drop:default:source_receivables.shard_count (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" alter column "shard_count" drop default;

-- step drop:column:source_payables.accruals (destructive)
-- accept: drop:column:source_payables.accruals
-- operational risk: access-exclusive-lock
alter table "source_payables" drop column if exists "accruals" cascade;

-- step drop:column:source_payables.currency (destructive)
-- accept: drop:column:source_payables.currency
-- operational risk: access-exclusive-lock
alter table "source_payables" drop column if exists "currency" cascade;

-- step drop:column:source_payables.entries (destructive)
-- accept: drop:column:source_payables.entries
-- operational risk: access-exclusive-lock
alter table "source_payables" drop column if exists "entries" cascade;

-- step drop:column:source_payables.observed_at (destructive)
-- accept: drop:column:source_payables.observed_at
-- operational risk: access-exclusive-lock
alter table "source_payables" drop column if exists "observed_at" cascade;

-- step drop:column:source_payables.recent_entries (destructive)
-- accept: drop:column:source_payables.recent_entries
-- operational risk: access-exclusive-lock
alter table "source_payables" drop column if exists "recent_entries" cascade;

-- step drop:column:source_payables.recent_since (destructive)
-- accept: drop:column:source_payables.recent_since
-- operational risk: access-exclusive-lock
alter table "source_payables" drop column if exists "recent_since" cascade;

-- step drop:column:source_payables.shard (destructive)
-- accept: drop:column:source_payables.shard
-- operational risk: access-exclusive-lock
alter table "source_payables" drop column if exists "shard" cascade;

-- step drop:column:source_payables.shard_count (destructive)
-- accept: drop:column:source_payables.shard_count
-- operational risk: access-exclusive-lock
alter table "source_payables" drop column if exists "shard_count" cascade;

-- step drop:column:source_receivables.currency (destructive)
-- accept: drop:column:source_receivables.currency
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop column if exists "currency" cascade;

-- step drop:column:source_receivables.entries (destructive)
-- accept: drop:column:source_receivables.entries
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop column if exists "entries" cascade;

-- step drop:column:source_receivables.observed_at (destructive)
-- accept: drop:column:source_receivables.observed_at
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop column if exists "observed_at" cascade;

-- step drop:column:source_receivables.recent_entries (destructive)
-- accept: drop:column:source_receivables.recent_entries
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop column if exists "recent_entries" cascade;

-- step drop:column:source_receivables.recent_since (destructive)
-- accept: drop:column:source_receivables.recent_since
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop column if exists "recent_since" cascade;

-- step drop:column:source_receivables.shard (destructive)
-- accept: drop:column:source_receivables.shard
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop column if exists "shard" cascade;

-- step drop:column:source_receivables.shard_count (destructive)
-- accept: drop:column:source_receivables.shard_count
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop column if exists "shard_count" cascade;

-- step drop:column:source_payables.source (destructive)
-- accept: drop:column:source_payables.source
-- operational risk: access-exclusive-lock
alter table "source_payables" drop column if exists "source" cascade;

-- step drop:column:source_receivables.source (destructive)
-- accept: drop:column:source_receivables.source
-- operational risk: access-exclusive-lock
alter table "source_receivables" drop column if exists "source" cascade;

-- step drop:table:source_payables (destructive)
-- accept: drop:table:source_payables
-- operational risk: access-exclusive-lock
drop table if exists "source_payables" cascade;

-- step drop:table:source_receivables (destructive)
-- accept: drop:table:source_receivables
-- operational risk: access-exclusive-lock
drop table if exists "source_receivables" cascade;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_logistics','check_alerts','commercial_settings','commission_payouts','commission_rules','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_amendments','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','settlements','source_lot_costs','source_payments','source_purchase_orders','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));
