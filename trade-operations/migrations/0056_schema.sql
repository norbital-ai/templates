-- 0056_schema.sql: 9 step(s), from cfc6f6c79332167e318e8ef713a5c44cd792bf4fbef35ae206d5725a323c020f to 73dbb8af0820b9c945d94d3e987f9709d920c01ecf0d5100c10c6257c00eb579.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"delivery_order_days":{"default":3,"kind":"int","max":60,"min":0},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"old_stock_days":{"default":[90,180],"kind":"int","many":true},"overdue_days":{"default":[0,30,60,90],"kind":"int","many":true},"product_hidden_when":{"default":"months_since_last_order >= 12 && months_since_added >= 12","kind":"text"},"product_new_when":{"default":"months_since_added < 1","kind":"text"},"remind_days":{"default":14,"kind":"int","max":60,"min":2},"stock_fresh_minutes":{"default":30,"kind":"int","min":1},"validity_months":{"default":3,"kind":"int","max":24,"min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_changes (additive)
select fus_history_register('order_changes','{"audit":true,"fields":{"action":{"kind":"enum","values":["created","deleted","ended","archived","restored","sent","edited","over_shipped","credit_blocked","credit_bypassed","credit_approved","credit_superseded"]},"by":{"kind":"ref","optional":true,"to":"sys_user"},"facts":{"default":[],"kind":"text","many":true},"former_owner":{"kind":"ref","optional":true,"to":"sys_user"},"named":{"kind":"text","optional":true},"order":{"kind":"ref","on_delete":"cascade","optional":true,"to":"orders"},"release":{"kind":"ref","on_delete":"cascade","optional":true,"to":"credit_releases"},"silent":{"default":false,"kind":"bool"},"subject":{"kind":"text","optional":true}},"record_label":"record.action"}'::jsonb);

-- step create:column:commercial_settings.product_hidden_when (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "product_hidden_when" text default 'months_since_last_order >= 12 && months_since_added >= 12'::text;

-- step create:column:commercial_settings.product_new_when (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "product_new_when" text default 'months_since_added < 1'::text;

-- step create:column:order_changes.subject (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" add column "subject" text;

-- step create:column:order_changes.silent (additive)
-- operational risk: access-exclusive-lock
alter table "order_changes" add column "silent" boolean default false;

-- step create:notNull:commercial_settings.product_hidden_when (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "product_hidden_when" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.product_hidden_when refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "product_hidden_when" set not null;

-- step create:notNull:commercial_settings.product_new_when (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "product_new_when" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.product_new_when refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "product_new_when" set not null;

-- step create:notNull:order_changes.silent (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_changes" where "silent" is null' into n;
	if n > 0 then raise exception 'notNull:order_changes.silent refuses % existing row(s)', n; end if;
end $store$;
alter table "order_changes" alter column "silent" set not null;
