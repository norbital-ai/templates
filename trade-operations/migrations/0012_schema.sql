-- 0012_schema.sql: 8 step(s), from 35a4b1e1e0c383040b487771b30e8fce1c4385133686f31a82e689a42558fa06 to 1020cc28372cac7f89c824ac78021456b7ba8591f9bea35dbb67a935db46fccf.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:source_payables (additive)
select fus_history_register('source_payables','{"audit":true,"fields":{"accruals":{"kind":"json","optional":true,"shape":{"fields":{"amount":{"kind":"text"},"period":{"kind":"text"}},"kind":"object","many":true}},"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"recent_entries":{"kind":"json","optional":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}},"recent_since":{"kind":"date","optional":true},"shard":{"default":0,"kind":"int"},"shard_count":{"default":1,"kind":"int","min":1},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","shard"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step replace:history:schema:source_receivables (additive)
select fus_history_register('source_receivables','{"audit":true,"fields":{"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true}},"kind":"object"}}},"observed_at":{"kind":"instant"},"recent_entries":{"kind":"json","optional":true,"shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true}},"kind":"object"}}},"recent_since":{"kind":"date","optional":true},"shard":{"default":0,"kind":"int"},"shard_count":{"default":1,"kind":"int","min":1},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","shard"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step create:column:source_payables.shard_count (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" add column "shard_count" int default '1'::int;

-- step create:column:source_receivables.shard_count (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" add column "shard_count" int default '1'::int;

-- The previous split writer always produced eight shards. A mid-refresh can still have just shard zero.
update "source_payables" set "shard_count" = 8
where "source" in (
	select "source" from "source_payables" where "shard" > 0
	union
	select instance from sys_sync where sync = 'source_payables.sync.kingdee'
	and cursor ->> 'mode' in ('sharded_whole', 'sharded_dirty', 'sharded_idle')
);

update "source_receivables" set "shard_count" = 8
where "source" in (
	select "source" from "source_receivables" where "shard" > 0
	union
	select instance from sys_sync where sync = 'source_receivables.sync.kingdee'
	and cursor ->> 'mode' in ('sharded_whole', 'sharded_dirty', 'sharded_idle')
);

-- step create:notNull:source_payables.shard_count (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_payables" where "shard_count" is null' into n;
	if n > 0 then raise exception 'notNull:source_payables.shard_count refuses % existing row(s)', n; end if;
end $store$;
alter table "source_payables" alter column "shard_count" set not null;

-- step create:notNull:source_receivables.shard_count (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_receivables" where "shard_count" is null' into n;
	if n > 0 then raise exception 'notNull:source_receivables.shard_count refuses % existing row(s)', n; end if;
end $store$;
alter table "source_receivables" alter column "shard_count" set not null;

-- step create:constraint:source_payables.source_payables__ck__c38e7568 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_payables" where ("shard_count" >= 1) is false' into n;
	if n > 0 then raise exception 'source_payables__ck__c38e7568 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_payables" add constraint "source_payables__ck__c38e7568" check ("shard_count" >= 1);

-- step create:constraint:source_receivables.source_receivables__ck__c38e7568 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_receivables" where ("shard_count" >= 1) is false' into n;
	if n > 0 then raise exception 'source_receivables__ck__c38e7568 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_receivables" add constraint "source_receivables__ck__c38e7568" check ("shard_count" >= 1);
