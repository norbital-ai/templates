-- 0010_schema.sql: 10 step(s), from 7824ebf0b3a3bbd0bc1581ef25d5999e10517ca07e9d15acb94c3015e7818920 to 05ab2128fd834dcd4e5565059570f76a989060b8e5ed37623a6a9c07656e703e.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:source_payables (additive)
select fus_history_register('source_payables','{"audit":true,"fields":{"accruals":{"kind":"json","optional":true,"shape":{"fields":{"amount":{"kind":"text"},"period":{"kind":"text"}},"kind":"object","many":true}},"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"recent_entries":{"kind":"json","optional":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}},"recent_since":{"kind":"date","optional":true},"shard":{"default":0,"kind":"int"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","shard"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step replace:history:schema:source_receivables (additive)
select fus_history_register('source_receivables','{"audit":true,"fields":{"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true}},"kind":"object"}}},"observed_at":{"kind":"instant"},"recent_entries":{"kind":"json","optional":true,"shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true}},"kind":"object"}}},"recent_since":{"kind":"date","optional":true},"shard":{"default":0,"kind":"int"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","shard"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step create:column:source_payables.recent_since (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" add column "recent_since" date;

-- step create:column:source_payables.recent_entries (additive)
-- operational risk: access-exclusive-lock
alter table "source_payables" add column "recent_entries" jsonb;

-- step create:column:source_receivables.recent_since (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" add column "recent_since" date;

-- step create:column:source_receivables.recent_entries (additive)
-- operational risk: access-exclusive-lock
alter table "source_receivables" add column "recent_entries" jsonb;

-- step create:constraint:source_payables.source_payables__ck__a46b0a73 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_payables" where (isfinite("recent_since")) is false' into n;
	if n > 0 then raise exception 'source_payables__ck__a46b0a73 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_payables" add constraint "source_payables__ck__a46b0a73" check (isfinite("recent_since"));

-- step create:constraint:source_payables.source_payables__ck__e635bc0b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_payables" where (("recent_entries" is null or store_json_valid("recent_entries", ''{"kind":"json","optional":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_payables__ck__e635bc0b refuses % existing row(s)', n; end if;
end $store$;
alter table "source_payables" add constraint "source_payables__ck__e635bc0b" check (("recent_entries" is null or store_json_valid("recent_entries", '{"kind":"json","optional":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","expense","payment"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true},"supplier":{"kind":"text"},"supplier_id":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:source_receivables.source_receivables__ck__a46b0a73 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_receivables" where (isfinite("recent_since")) is false' into n;
	if n > 0 then raise exception 'source_receivables__ck__a46b0a73 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_receivables" add constraint "source_receivables__ck__a46b0a73" check (isfinite("recent_since"));

-- step create:constraint:source_receivables.source_receivables__ck__a8fdb138 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_receivables" where (("recent_entries" is null or store_json_valid("recent_entries", ''{"kind":"json","optional":true,"shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true}},"kind":"object"}}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'source_receivables__ck__a8fdb138 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_receivables" add constraint "source_receivables__ck__a8fdb138" check (("recent_entries" is null or store_json_valid("recent_entries", '{"kind":"json","optional":true,"shape":{"kind":"json","many":true,"shape":{"fields":{"business_on":{"kind":"date"},"contact_id":{"kind":"text"},"customer":{"kind":"text"},"customer_id":{"kind":"text"},"delivered_on":{"kind":"date","optional":true},"due_on":{"kind":"date","optional":true},"kind":{"kind":"enum","values":["invoice","receipt"]},"kingdee_due_on":{"kind":"date","optional":true},"order_number":{"kind":"text","optional":true},"reference":{"kind":"text"},"remaining":{"kind":"text"},"settlement":{"kind":"text","optional":true},"settlements":{"fields":{"amount":{"kind":"text"},"on":{"kind":"date"}},"kind":"object","many":true}},"kind":"object"}}}'::jsonb) is true));


-- Backfill recent_since and recent_entries on existing AR & AP snapshots so Dashboard and aging reports
-- switch to the compact ~16 KB / ~9 KB mirror immediately on cutover without waiting for the next sync.
update "source_receivables"
set
	"recent_since" = (date_trunc('month', "observed_at" at time zone 'UTC') - interval '2 months')::date,
	"recent_entries" = coalesce((
		select jsonb_agg(
			jsonb_set(
				entry,
				'{settlements}',
				coalesce((
					select jsonb_agg(s)
					from jsonb_array_elements(coalesce(entry->'settlements', '[]'::jsonb)) as s
					where (s->>'on')::date > (date_trunc('month', "observed_at" at time zone 'UTC') - interval '2 months')::date
				), '[]'::jsonb)
			)
		)
		from jsonb_array_elements("entries") as entry
		where (entry->>'remaining')::numeric <> 0
			or exists (
				select 1
				from jsonb_array_elements(coalesce(entry->'settlements', '[]'::jsonb)) as s
				where (s->>'on')::date > (date_trunc('month', "observed_at" at time zone 'UTC') - interval '2 months')::date
			)
	), '[]'::jsonb)
where "recent_since" is null;

update "source_payables"
set
	"recent_since" = (date_trunc('month', "observed_at" at time zone 'UTC') - interval '2 months')::date,
	"recent_entries" = coalesce((
		select jsonb_agg(
			jsonb_set(
				entry,
				'{settlements}',
				coalesce((
					select jsonb_agg(s)
					from jsonb_array_elements(coalesce(entry->'settlements', '[]'::jsonb)) as s
					where (s->>'on')::date > (date_trunc('month', "observed_at" at time zone 'UTC') - interval '2 months')::date
				), '[]'::jsonb)
			)
		)
		from jsonb_array_elements("entries") as entry
		where (entry->>'remaining')::numeric <> 0
			or exists (
				select 1
				from jsonb_array_elements(coalesce(entry->'settlements', '[]'::jsonb)) as s
				where (s->>'on')::date > (date_trunc('month', "observed_at" at time zone 'UTC') - interval '2 months')::date
			)
	), '[]'::jsonb)
where "recent_since" is null;
