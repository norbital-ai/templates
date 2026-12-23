-- 0058_schema.sql: 7 step(s), from 75fb2dffab5b70a48a445e9bae9e2681f40bbfdb95a2da8e9de9141e3fb97035 to 284a7303fc07a8f1c4001386a761b2d761d2367d7e831c622d45b56054fb536a.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:check_alerts.check_alerts__ck__38c836ba (additive)
-- operational risk: access-exclusive-lock
alter table "check_alerts" drop constraint if exists "check_alerts__ck__38c836ba";

-- step replace:history:schema:check_alerts (additive)
select fus_history_register('check_alerts','{"audit":true,"fields":{"check":{"kind":"enum","values":["short","reserved_short","old_stock","old_money","unprepaid"]},"stage":{"kind":"text"},"subject":{"kind":"text"}},"record_label":"record.check + '' · '' + record.subject","unique":[{"fields":["check","subject"],"import_key":true,"name":"one_per_subject"}]}'::jsonb);

-- step replace:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"delivery_order_days":{"default":3,"kind":"int","max":60,"min":0},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"old_stock_days":{"default":[90,180],"kind":"int","many":true},"overdue_days":{"default":[0,30,60,90],"kind":"int","many":true},"prepayment_days":{"default":3,"kind":"int","max":60,"min":0},"product_hidden_when":{"default":"months_since_last_order >= 12 && months_since_added >= 12","kind":"text"},"product_new_when":{"default":"months_since_added < 1","kind":"text"},"remind_days":{"default":14,"kind":"int","max":60,"min":2},"stock_fresh_minutes":{"default":30,"kind":"int","min":1},"validity_months":{"default":3,"kind":"int","max":24,"min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:commercial_settings.prepayment_days (additive)
-- operational risk: access-exclusive-lock
alter table "commercial_settings" add column "prepayment_days" int default '3'::int;

-- step create:notNull:commercial_settings.prepayment_days (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where "prepayment_days" is null' into n;
	if n > 0 then raise exception 'notNull:commercial_settings.prepayment_days refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" alter column "prepayment_days" set not null;

-- step create:constraint:check_alerts.check_alerts__ck__4dd4333e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "check_alerts" where ("check" in (''short'', ''reserved_short'', ''old_stock'', ''old_money'', ''unprepaid'')) is false' into n;
	if n > 0 then raise exception 'check_alerts__ck__4dd4333e refuses % existing row(s)', n; end if;
end $store$;
alter table "check_alerts" add constraint "check_alerts__ck__4dd4333e" check ("check" in ('short', 'reserved_short', 'old_stock', 'old_money', 'unprepaid'));

-- step create:constraint:commercial_settings.commercial_settings__ck__c74f3468 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commercial_settings" where ("prepayment_days" >= 0 and "prepayment_days" <= 60) is false' into n;
	if n > 0 then raise exception 'commercial_settings__ck__c74f3468 refuses % existing row(s)', n; end if;
end $store$;
alter table "commercial_settings" add constraint "commercial_settings__ck__c74f3468" check ("prepayment_days" >= 0 and "prepayment_days" <= 60);
