-- 0027_schema.sql: 17 step(s), from dad69e73d20d79300f065c2b2582bb58619dd2c17d3d9f29ff3648fc7f3695f6 to 51c7bca02df51b1b63237c5fb3c09ca1f5ae14c42f2b0d70535555db77623998.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.

-- step drop:index:order_lines.order_lines__ix__52be19c6 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "order_lines__ix__52be19c6";

-- step drop:constraint:commercial_settings.commercial_settings__ck__7e36d12c (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" drop constraint if exists "commercial_settings__ck__7e36d12c";

-- step drop:constraint:commercial_settings.commercial_settings__ck__4f51621f (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" drop constraint if exists "commercial_settings__ck__4f51621f";

-- step drop:notNull:commercial_settings.overdue_stale_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" alter column "overdue_stale_days" drop not null;

-- step drop:notNull:commercial_settings.reservation_window_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" alter column "reservation_window_days" drop not null;

-- step drop:notNull:order_lines.reserve_on_approve (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" alter column "reserve_on_approve" drop not null;

-- step drop:notNull:order_lines.reserved (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" alter column "reserved" drop not null;

-- step drop:default:commercial_settings.overdue_stale_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" alter column "overdue_stale_days" drop default;

-- step drop:default:commercial_settings.reservation_window_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" alter column "reservation_window_days" drop default;

-- step drop:default:order_lines.reserve_on_approve (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" alter column "reserve_on_approve" drop default;

-- step drop:default:order_lines.reserved (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" alter column "reserved" drop default;

-- step drop:column:commercial_settings.overdue_stale_days (destructive)
-- accept: drop:column:commercial_settings.overdue_stale_days
-- operational risk: access-exclusive-lock
alter table "commercial_settings" drop column if exists "overdue_stale_days" cascade;

-- step drop:column:commercial_settings.reservation_window_days (destructive)
-- accept: drop:column:commercial_settings.reservation_window_days
-- operational risk: access-exclusive-lock
alter table "commercial_settings" drop column if exists "reservation_window_days" cascade;

-- step drop:column:order_lines.reserve_on_approve (destructive)
-- accept: drop:column:order_lines.reserve_on_approve
-- operational risk: access-exclusive-lock
alter table "order_lines" drop column if exists "reserve_on_approve" cascade;

-- step drop:column:order_lines.reserved (destructive)
-- accept: drop:column:order_lines.reserved
-- operational risk: access-exclusive-lock
alter table "order_lines" drop column if exists "reserved" cascade;

-- step replace:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"freight_treatment":{"default":"deduct","kind":"enum","values":["deduct","include"]},"stock_fresh_minutes":{"default":30,"kind":"int","min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"computed":{"open_qty":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},0,{"minus":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},"kind":"decimal","scale":3},"remaining_quantity":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},0,{"minus":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},"kind":"decimal","scale":3}},"fields":{"batch_sequence":{"hidden":true,"kind":"int","min":1,"optional":true},"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"group":{"inverse":"lines","kind":"ref","on_delete":"restrict","optional":true,"to":"order_groups"},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"packaging":{"kind":"ref","optional":true,"to":"packagings","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"purchase_order_no":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"indexes":[{"on":["product"]},{"on":["remaining_quantity","order"]}],"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);
