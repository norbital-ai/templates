-- 0005_schema.sql: 7 step(s), from 24a901ec76980a86b7bddf6f5b7c56bf21f9807310f6d9239dd2f5ecee1778ec to 08e5d90040087584c4f8fb9f22e1de4274899f646a9832df45912969bb4a06ee.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step create:column:customer_notices.whatsapp_error (additive)
-- operational risk: access-exclusive-lock
alter table "customer_notices" add column "whatsapp_error" text;

-- step create:column:customer_notices.whatsapp_message (additive)
-- operational risk: access-exclusive-lock
alter table "customer_notices" add column "whatsapp_message" text;

-- step data:customer_notices.whatsapp (data)
-- what the status text stood for: the queued message (its `about` names the notice), or why none was queued.
update "customer_notices" n set "whatsapp_message" = m."id" from "sys_message" m
where n."whatsapp" = 'queued' and m."direction" = 'outbound'
	and m."about" ->> 'model' = 'customer_notices' and m."about" ->> 'id' = n."id"::text;
update "customer_notices" set "whatsapp_error" = case "whatsapp"
	when 'failed: errors.no_whatsapp_account' then 'No active workspace WhatsApp account is connected.'
	else substring("whatsapp" from 9) end
where "whatsapp" like 'failed: %';

-- step drop:column:customer_notices.whatsapp (destructive)
-- accept: drop:column:customer_notices.whatsapp
-- operational risk: access-exclusive-lock
alter table "customer_notices" drop column if exists "whatsapp" cascade;

-- step replace:history:schema:customer_notices (additive)
select fus_history_register('customer_notices','{"audit":true,"fields":{"appointment":{"kind":"ref","on_delete":"set_null","optional":true,"to":"appointments"},"auto_replied_at":{"kind":"instant","optional":true},"body":{"kind":"text","max":4000},"customer":{"inverse":"notices","kind":"ref","owned":true,"to":"customers"},"delivered_at":{"kind":"instant","optional":true},"delivery":{"kind":"enum","optional":true,"values":["queued","sent","deferred","delivered","opened","replied","bounced","failed"]},"delivery_presumed":{"kind":"bool","optional":true},"delivery_reason":{"kind":"text","optional":true},"opened_at":{"kind":"instant","optional":true},"replied_at":{"kind":"instant","optional":true},"reply_excerpt":{"kind":"text","optional":true},"sent_at":{"kind":"instant","optional":true},"subject":{"kind":"text","max":300},"to_address":{"kind":"text","optional":true},"whatsapp_error":{"kind":"text","optional":true},"whatsapp_message":{"inverse":"customer_notices","kind":"ref","on_delete":"set_null","optional":true,"to":"sys_message"}},"record_label":"record.subject","search":{"text":["subject","appointment"]}}'::jsonb);

-- step create:fk:customer_notices.customer_notices__fk__17e6021b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "customer_notices" c where c."whatsapp_message" is not null and not exists (select 1 from "sys_message" p where p."id" = c."whatsapp_message")' into n;
	if n > 0 then raise exception 'customer_notices__fk__17e6021b refuses % existing row(s)', n; end if;
end $store$;
alter table "customer_notices" add constraint "customer_notices__fk__17e6021b" foreign key ("whatsapp_message") references "sys_message" ("id") on delete set null on update restrict;

-- step replace:engine:audit:customer_notices (additive)
drop trigger if exists fus_audit on "customer_notices";
create trigger fus_audit after insert or update or delete on "customer_notices" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["customer","customers"]]','[["appointment","appointments"],["customer","customers"],["whatsapp_message","sys_message"]]');

-- step create:index:customer_notices.customer_notices__ix__9baf2466 (additive)
-- operational risk: writes-blocked, table-scan
create index "customer_notices__ix__9baf2466" on "customer_notices" ("whatsapp_message");
