-- 0002_schema.sql: 21 step(s), from d2de3ec417792427dfc2d885d59fabc048dff0b347ebc6304704545efef975f7 to 2162f456e99eb162efa2b80c54b3e4dcd80b81e7d6be0b54259ff4cc4a4d1069.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:sys_conversation (additive)
select fus_history_register('sys_conversation','{"fields":{"archived_at":{"kind":"instant","optional":true},"created_at":{"default":{"var":"now"},"kind":"instant"},"envoy":{"kind":"text","optional":true},"inputs":{"default":[],"kind":"json"},"integration":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_integration"},"kind":{"kind":"enum","optional":true,"values":["dm","group","email","task"]},"lease_until":{"kind":"instant","optional":true},"model":{"default":"default","kind":"text"},"outputs":{"default":[],"kind":"json"},"owner":{"kind":"text","optional":true},"parent":{"kind":"text","optional":true},"participants":{"kind":"json","optional":true},"plan":{"kind":"json","optional":true},"read":{"default":{},"kind":"json"},"restart_at":{"kind":"text","optional":true},"restart_from":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"run":{"kind":"text","optional":true},"status":{"default":"idle","kind":"enum","values":["idle","running","stopped"]},"thread":{"kind":"text","optional":true},"title":{"kind":"text","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"key":"text","record_label":"record.title"}'::jsonb);

-- step replace:history:schema:sys_envoy (additive)
select fus_history_register('sys_envoy','{"check":{"triage_coherence":{"or":[{"triage":{"eq":true}},{"triage_scope":{"eq":"all"}}]}},"fields":{"active":{"default":true,"kind":"bool"},"audience":{"default":"private","kind":"enum","values":["private","public"]},"created_at":{"default":{"var":"now"},"kind":"instant"},"delegation":{"default":"disabled","kind":"enum","values":["enabled","disabled"]},"dm":{"default":"union","kind":"enum","values":["union","envoy"]},"group_messages":{"default":"mention_or_reply","kind":"enum","values":["disabled","mention_or_reply","all"]},"name":{"kind":"text"},"policies":{"default":[],"format":"policy","kind":"text","many":true},"revision":{"default":1,"kind":"int"},"task":{"default":"","format":"markdown","kind":"text"},"triage":{"default":false,"kind":"bool"},"triage_scope":{"default":"all","hidden":true,"kind":"enum","values":["dm","group","all"]}},"key":"uuid","record_label":"record.name"}'::jsonb);

-- step replace:history:schema:sys_invitation (additive)
select fus_history_register('sys_invitation','{"check":{"addressed":{"or":[{"email":{"is_null":false}},{"phone":{"is_null":false}}]},"exclusive_outcome":{"or":[{"accepted_at":{"is_null":true}},{"revoked_at":{"is_null":true}}]}},"fields":{"accepted_at":{"kind":"instant","optional":true},"email":{"kind":"text","optional":true},"expires_at":{"kind":"instant"},"external":{"default":false,"kind":"bool"},"invited_by":{"kind":"ref","optional":true,"to":"sys_user"},"party":{"kind":"json","optional":true},"phone":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"revoked_at":{"kind":"instant","optional":true},"team":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_team"}},"indexes":[{"on":[{"lower":"email"}]},{"on":["phone"]}],"key":"text","record_label":"record.email"}'::jsonb);

-- step replace:history:schema:source_purchase_lines (additive)
select fus_history_register('source_purchase_lines','{"audit":true,"check":{"invoice_no_order_reference":{"or":[{"kind":{"eq":"receipt"}},{"order_reference":{"is_null":true}}]},"receipt_no_payable":{"or":[{"kind":{"eq":"invoice"}},{"billed_amount":{"is_null":true},"due_on":{"is_null":true},"open_amount":{"is_null":true},"paid_on":{"is_null":true}}]}},"fields":{"active":{"default":true,"kind":"bool"},"billed_amount":{"currency":"currency","kind":"money","optional":true},"business_on":{"kind":"date"},"currency":{"kind":"currency"},"due_on":{"kind":"date","optional":true},"external_code":{"kind":"text"},"kind":{"kind":"enum","values":["receipt","invoice"]},"lot_number":{"kind":"text","optional":true},"net_amount":{"currency":"currency","kind":"money","optional":true},"open_amount":{"currency":"currency","kind":"money","optional":true},"order_reference":{"kind":"text","optional":true},"paid_on":{"kind":"date","optional":true},"product_code":{"kind":"text"},"product_name":{"kind":"text","optional":true},"quantity":{"kind":"decimal","scale":3},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"},"supplier_code":{"kind":"text","optional":true},"supplier_name":{"kind":"text","optional":true},"tax_amount":{"currency":"currency","kind":"money","optional":true},"unit":{"kind":"text"},"upstream":{"kind":"text","optional":true},"warehouse_code":{"kind":"text","optional":true}},"indexes":[{"on":["lot_number","active","kind"]},{"on":["source","product_code","lot_number"]},{"on":["source","kind","reference"]}],"record_label":"record.reference","search":{"text":["reference","supplier_name","product_name","lot_number","order_reference"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:constraint:sys_conversation.sys_conversation__ck__fb93ee62 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_conversation" where ("kind" in (''dm'', ''group'', ''email'', ''task'')) is false' into n;
	if n > 0 then raise exception 'sys_conversation__ck__fb93ee62 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_conversation" add constraint "sys_conversation__ck__fb93ee62" check ("kind" in ('dm', 'group', 'email', 'task'));

-- step create:constraint:sys_conversation.sys_conversation__ck__7f853ba6 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_conversation" where ("status" in (''idle'', ''running'', ''stopped'')) is false' into n;
	if n > 0 then raise exception 'sys_conversation__ck__7f853ba6 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_conversation" add constraint "sys_conversation__ck__7f853ba6" check ("status" in ('idle', 'running', 'stopped'));

-- step create:constraint:sys_envoy.sys_envoy__ck__c813bbcb (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_envoy" where ((coalesce("triage" = true, false) or coalesce("triage_scope" = ''all''::text, false))) is false' into n;
	if n > 0 then raise exception 'sys_envoy__ck__c813bbcb refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_envoy" add constraint "sys_envoy__ck__c813bbcb" check ((coalesce("triage" = true, false) or coalesce("triage_scope" = 'all'::text, false)));

-- step create:constraint:sys_invitation.sys_invitation__ck__e2d2706a (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_invitation" where (("accepted_at" is null or "revoked_at" is null)) is false' into n;
	if n > 0 then raise exception 'sys_invitation__ck__e2d2706a refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_invitation" add constraint "sys_invitation__ck__e2d2706a" check (("accepted_at" is null or "revoked_at" is null));

-- step create:constraint:sys_message.sys_message__ck__b261603c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("role" in (''user'', ''assistant'', ''system'', ''tool'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__b261603c refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__b261603c" check ("role" in ('user', 'assistant', 'system', 'tool'));

-- step create:constraint:sys_message.sys_message__ck__72297355 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("state" in (''pending'', ''queued'', ''scheduled'', ''consumed'', ''cancelled'', ''confirm'', ''approved'', ''streaming'', ''running'', ''job'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__72297355 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__72297355" check ("state" in ('pending', 'queued', 'scheduled', 'consumed', 'cancelled', 'confirm', 'approved', 'streaming', 'running', 'job'));

-- step create:constraint:sys_message.sys_message__ck__b52b9954 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("mode" in (''agent'', ''plan'', ''compact'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__b52b9954 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__b52b9954" check ("mode" in ('agent', 'plan', 'compact'));

-- step create:constraint:sys_message.sys_message__ck__1573b699 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("direction" in (''inbound'', ''outbound'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__1573b699 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__1573b699" check ("direction" in ('inbound', 'outbound'));

-- step create:constraint:sys_message.sys_message__ck__d40d36b1 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("origin" in (''live'', ''sync'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__d40d36b1 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__d40d36b1" check ("origin" in ('live', 'sync'));

-- step create:constraint:sys_message.sys_message__ck__ad7a04f4 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("status" in (''queued'', ''sending'', ''sent'', ''uncertain'', ''deferred'', ''delivered'', ''read'', ''opened'', ''replied'', ''bounced'', ''failed'', ''complained'', ''skipped'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__ad7a04f4 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__ad7a04f4" check ("status" in ('queued', 'sending', 'sent', 'uncertain', 'deferred', 'delivered', 'read', 'opened', 'replied', 'bounced', 'failed', 'complained', 'skipped'));

-- step create:constraint:sys_message.sys_message__ck__a4c99d24 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where (("direction" is null or "integration" is not null)) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__a4c99d24 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__a4c99d24" check (("direction" is null or "integration" is not null));

-- step create:constraint:sys_message.sys_message__ck__da4868a3 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where (("status" is null or coalesce("direction" = ''outbound''::text, false))) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__da4868a3 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__da4868a3" check (("status" is null or coalesce("direction" = 'outbound'::text, false)));

-- step create:constraint:sys_message.sys_message__ck__e1ef6fea (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where (("origin" is null or "direction" is not null)) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__e1ef6fea refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__e1ef6fea" check (("origin" is null or "direction" is not null));

-- step create:constraint:sys_run.sys_run__ck__1b530e90 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_run" where ("cause" in (''cron'', ''effect'', ''event'', ''schedule'', ''wake'', ''start'', ''retry'', ''handoff'', ''continue'', ''provider'', ''platform'', ''manual'', ''direct'')) is false' into n;
	if n > 0 then raise exception 'sys_run__ck__1b530e90 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_run" add constraint "sys_run__ck__1b530e90" check ("cause" in ('cron', 'effect', 'event', 'schedule', 'wake', 'start', 'retry', 'handoff', 'continue', 'provider', 'platform', 'manual', 'direct'));

-- step create:constraint:sys_run.sys_run__ck__49750d0d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_run" where ("state" in (''queued'', ''running'', ''waiting'', ''succeeded'', ''failed'', ''stopped'', ''skipped'')) is false' into n;
	if n > 0 then raise exception 'sys_run__ck__49750d0d refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_run" add constraint "sys_run__ck__49750d0d" check ("state" in ('queued', 'running', 'waiting', 'succeeded', 'failed', 'stopped', 'skipped'));

-- step create:constraint:source_purchase_lines.source_purchase_lines__ck__a3ba8559 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_purchase_lines" where ((coalesce("kind" = ''invoice''::text, false) or ("billed_amount" is null and "due_on" is null and "open_amount" is null and "paid_on" is null))) is false' into n;
	if n > 0 then raise exception 'source_purchase_lines__ck__a3ba8559 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_purchase_lines" add constraint "source_purchase_lines__ck__a3ba8559" check ((coalesce("kind" = 'invoice'::text, false) or ("billed_amount" is null and "due_on" is null and "open_amount" is null and "paid_on" is null)));

-- step create:constraint:source_purchase_lines.source_purchase_lines__ck__dfe9e8ca (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_purchase_lines" where ((coalesce("kind" = ''receipt''::text, false) or "order_reference" is null)) is false' into n;
	if n > 0 then raise exception 'source_purchase_lines__ck__dfe9e8ca refuses % existing row(s)', n; end if;
end $store$;
alter table "source_purchase_lines" add constraint "source_purchase_lines__ck__dfe9e8ca" check ((coalesce("kind" = 'receipt'::text, false) or "order_reference" is null));
