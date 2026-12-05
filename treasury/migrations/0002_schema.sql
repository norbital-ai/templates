-- 0002_schema.sql: 27 step(s), from 18588693742145f621a8b11f838d608c9704bee55028805cedd136ce41b2a2f0 to 28b1fe45c12740760c125b55640e9c9b15fddea961c839bc409ecd0585ef71ab.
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

-- step replace:history:schema:drawdown (additive)
select fus_history_register('drawdown','{"audit":true,"check":{"due_after_start":{"or":[{"start_date":{"is_null":true}},{"due_date":{"is_null":true}},{"due_date":{"gt":{"field":"start_date"}}}]},"rate_metadata":{"or":[{"and":[{"interest_rate_pct":{"is_null":true}},{"rate_source":{"is_null":true}}]},{"and":[{"interest_rate_pct":{"is_null":false}},{"rate_source":{"is_null":false}}]}]},"settlement_fields":{"or":[{"and":[{"status":{"eq":"settled"}},{"settlement_date":{"is_null":false}},{"settled_by":{"is_null":false}}]},{"and":[{"status":{"ne":"settled"}},{"settlement_date":{"is_null":true}},{"settled_by":{"is_null":true}},{"settled_interest":{"is_null":true}}]}]}},"computed":{"amount_usd":{"expr":{"round":[{"times":[{"field":"amount"},{"field":"fx_rate_to_usd"}]},2]},"kind":"decimal","scale":2}},"fields":{"amount":{"kind":"decimal","min":0,"scale":2},"application_date":{"kind":"date","optional":true},"bank_reference":{"kind":"text","optional":true},"bill_number":{"kind":"text","optional":true},"charge_rate_pct":{"kind":"decimal","optional":true,"scale":6},"converted_from":{"inverse":"converted_into","kind":"ref","on_delete":"set_null","optional":true,"to":"drawdown"},"currency":{"default":"USD","kind":"currency"},"day_count_basis":{"default":"actual_360","kind":"enum","values":["actual_360","actual_365"]},"discrepancy_note":{"kind":"text","optional":true},"due_date":{"kind":"date","optional":true},"earliest_invoice_date":{"kind":"date","optional":true},"expected_draw_date":{"kind":"date","optional":true},"facility":{"inverse":"drawdowns","kind":"ref","on_delete":"restrict","optional":true,"to":"facility"},"fx_rate_to_usd":{"default":1,"kind":"decimal","scale":12},"interest_rate_pct":{"kind":"decimal","optional":true,"scale":6},"invoiced_amount":{"kind":"sum","of":"invoices.amount"},"is_archived":{"default":false,"kind":"bool"},"lc_expiry_date":{"kind":"date","optional":true},"lc_number":{"kind":"text","optional":true},"notes":{"kind":"text","optional":true},"product":{"default":"if","kind":"enum","values":["lc","import_bill","da","dp","tb","ba","bad","if","if_after_lc_or_da","pif","twc","oaf","apf","psil","psbl","ofcl","mctf","tradepay","packing","fbep","dbep","ecr","badd","stl","term","efs","lis","tbl","ma","property","bg","sg","awb","sblc","fx","card","cash"]},"purpose":{"kind":"text","optional":true},"rate_source":{"kind":"enum","optional":true,"values":["manual","bank_advice"]},"released_date":{"kind":"date","optional":true},"settled_by":{"kind":"enum","optional":true,"values":["repaid","cash","converted"]},"settled_interest":{"kind":"decimal","optional":true,"scale":2},"settlement_date":{"kind":"date","optional":true},"start_date":{"kind":"date","optional":true},"status":{"default":"active","kind":"enum","values":["earmarked","applied","active","settled","cancelled","unclear"]},"supplier":{"inverse":"drawdowns","kind":"ref","on_delete":"restrict","optional":true,"to":"business_partner"},"terms_days":{"kind":"int","min":0,"optional":true}},"indexes":[{"on":["status","due_date"]}],"locks":{"sealed_line":{"except":["is_archived","discrepancy_note","notes"],"where":{"status":{"in":["settled","cancelled"]}}}},"record_label":"(record.bank_reference != null ? record.bank_reference : string(record.product)) + '' · '' + record.currency + '' '' + string(record.amount)","search":{"text":["bank_reference","lc_number","bill_number"]}}'::jsonb);

-- step replace:history:schema:bank_document (additive)
select fus_history_register('bank_document','{"audit":true,"check":{"applied_evidence":{"or":[{"read_status":{"ne":"applied"}},{"and":[{"drawdown":{"is_null":false}},{"extracted":{"is_null":false}},{"doc_type":{"ne":"other"}}]}]}},"fields":{"advice_date":{"kind":"date","optional":true},"advice_reference":{"kind":"text","optional":true},"bank":{"inverse":"documents","kind":"ref","on_delete":"set_null","optional":true,"to":"bank"},"doc_type":{"default":"other","kind":"enum","values":["drawdown_advice","settlement_advice","other"]},"drawdown":{"inverse":"documents","kind":"ref","on_delete":"set_null","optional":true,"to":"drawdown"},"extracted":{"kind":"json","optional":true,"shape":{"fields":{"bank_reference":{"kind":"text","optional":true},"bill_number":{"kind":"text","optional":true},"charges":{"fields":{"amount_usd":{"kind":"decimal","scale":2},"charge_type":{"kind":"enum","values":["commission","cable","swift","cost_of_funds_transfer","processing","tr_extension","penalty","other"]},"description":{"kind":"text","optional":true}},"kind":"object","many":true,"optional":true},"currency":{"kind":"currency","optional":true},"due_date":{"kind":"date","optional":true},"interest_amount":{"kind":"decimal","optional":true,"scale":2},"interest_days":{"kind":"int","optional":true},"interest_rate_pct":{"kind":"decimal","optional":true,"scale":6},"lc_number":{"kind":"text","optional":true},"principal":{"kind":"decimal","optional":true,"scale":2},"product":{"kind":"enum","optional":true,"values":["lc","import_bill","da","dp","tb","ba","bad","if","if_after_lc_or_da","pif","twc","oaf","apf","psil","psbl","ofcl","mctf","tradepay","packing","fbep","dbep","ecr","badd","stl","term","efs","lis","tbl","ma","property","bg","sg","awb","sblc","fx","card","cash"]},"start_date":{"kind":"date","optional":true},"supplier_name":{"kind":"text","optional":true},"total_debited":{"kind":"decimal","optional":true,"scale":2},"uncertain":{"kind":"text","many":true,"optional":true}},"kind":"object"}},"file":{"accept":["application/pdf"],"kind":"file","max":"10MiB"},"read_note":{"kind":"text","optional":true},"read_status":{"default":"uploaded","kind":"enum","values":["uploaded","checked","applied","failed"]}},"locks":{"submitted_advice":{"where":{"read_status":{"eq":"applied"}}}},"record_label":"record.advice_reference != null ? record.advice_reference : ''Advice''"}'::jsonb);

-- step replace:history:schema:facility_fee (additive)
select fus_history_register('facility_fee','{"audit":true,"check":{"method_fields":{"or":[{"and":[{"method":{"eq":"percent"}},{"rate_pct":{"is_null":false}},{"amount":{"is_null":true}}]},{"and":[{"method":{"eq":"flat"}},{"amount":{"is_null":false}},{"rate_pct":{"is_null":true}},{"minimum_amount":{"is_null":true}}]}]}},"fields":{"amount":{"kind":"decimal","optional":true,"scale":2},"currency":{"default":"USD","kind":"currency"},"facility":{"inverse":"fees","kind":"ref","on_delete":"cascade","to":"facility"},"fee_type":{"default":"commission","kind":"enum","values":["commission","cable","swift","cost_of_funds_transfer","processing","tr_extension","penalty","other"]},"include_in_estimates":{"default":true,"kind":"bool"},"method":{"default":"percent","kind":"enum","values":["percent","flat"]},"minimum_amount":{"kind":"decimal","optional":true,"scale":2},"minimum_currency":{"default":"USD","kind":"currency"},"notes":{"kind":"text","optional":true},"product":{"kind":"enum","optional":true,"values":["lc","import_bill","da","dp","tb","ba","bad","if","if_after_lc_or_da","pif","twc","oaf","apf","psil","psbl","ofcl","mctf","tradepay","packing","fbep","dbep","ecr","badd","stl","term","efs","lis","tbl","ma","property","bg","sg","awb","sblc","fx","card","cash"]},"rate_pct":{"kind":"decimal","optional":true,"scale":6},"stage":{"default":"drawdown","kind":"enum","values":["drawdown","settlement"]}},"record_label":"record.fee_type"}'::jsonb);

-- step replace:history:schema:sub_limit (additive)
select fus_history_register('sub_limit','{"audit":true,"check":{"scoped_cap":{"or":[{"product":{"is_null":false}},{"supplier":{"is_null":false}}]}},"fields":{"facility":{"inverse":"sub_limits","kind":"ref","on_delete":"cascade","to":"facility"},"limit":{"kind":"decimal","scale":2},"name":{"kind":"text"},"product":{"kind":"enum","optional":true,"values":["lc","import_bill","da","dp","tb","ba","bad","if","if_after_lc_or_da","pif","twc","oaf","apf","psil","psbl","ofcl","mctf","tradepay","packing","fbep","dbep","ecr","badd","stl","term","efs","lis","tbl","ma","property","bg","sg","awb","sblc","fx","card","cash"]},"supplier":{"inverse":"sub_limits","kind":"ref","on_delete":"set_null","optional":true,"to":"business_partner"}},"record_label":"record.name"}'::jsonb);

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

-- step create:constraint:drawdown.drawdown__ck__6cf78500 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "drawdown" where (((coalesce("status" = ''settled''::text, false) and "settlement_date" is not null and "settled_by" is not null) or ("status" is distinct from ''settled''::text and "settlement_date" is null and "settled_by" is null and "settled_interest" is null))) is false' into n;
	if n > 0 then raise exception 'drawdown__ck__6cf78500 refuses % existing row(s)', n; end if;
end $store$;
alter table "drawdown" add constraint "drawdown__ck__6cf78500" check (((coalesce("status" = 'settled'::text, false) and "settlement_date" is not null and "settled_by" is not null) or ("status" is distinct from 'settled'::text and "settlement_date" is null and "settled_by" is null and "settled_interest" is null)));

-- step create:constraint:drawdown.drawdown__ck__8e375a98 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "drawdown" where ((("interest_rate_pct" is null and "rate_source" is null) or ("interest_rate_pct" is not null and "rate_source" is not null))) is false' into n;
	if n > 0 then raise exception 'drawdown__ck__8e375a98 refuses % existing row(s)', n; end if;
end $store$;
alter table "drawdown" add constraint "drawdown__ck__8e375a98" check ((("interest_rate_pct" is null and "rate_source" is null) or ("interest_rate_pct" is not null and "rate_source" is not null)));

-- step create:constraint:bank_document.bank_document__ck__cba4cbc0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "bank_document" where (("read_status" is distinct from ''applied''::text or ("drawdown" is not null and "extracted" is not null and "doc_type" is distinct from ''other''::text))) is false' into n;
	if n > 0 then raise exception 'bank_document__ck__cba4cbc0 refuses % existing row(s)', n; end if;
end $store$;
alter table "bank_document" add constraint "bank_document__ck__cba4cbc0" check (("read_status" is distinct from 'applied'::text or ("drawdown" is not null and "extracted" is not null and "doc_type" is distinct from 'other'::text)));

-- step create:constraint:facility_fee.facility_fee__ck__17969a7e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "facility_fee" where (((coalesce("method" = ''percent''::text, false) and "rate_pct" is not null and "amount" is null) or (coalesce("method" = ''flat''::text, false) and "amount" is not null and "rate_pct" is null and "minimum_amount" is null))) is false' into n;
	if n > 0 then raise exception 'facility_fee__ck__17969a7e refuses % existing row(s)', n; end if;
end $store$;
alter table "facility_fee" add constraint "facility_fee__ck__17969a7e" check (((coalesce("method" = 'percent'::text, false) and "rate_pct" is not null and "amount" is null) or (coalesce("method" = 'flat'::text, false) and "amount" is not null and "rate_pct" is null and "minimum_amount" is null)));

-- step create:constraint:sub_limit.sub_limit__ck__8a6282a1 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sub_limit" where (("product" is not null or "supplier" is not null)) is false' into n;
	if n > 0 then raise exception 'sub_limit__ck__8a6282a1 refuses % existing row(s)', n; end if;
end $store$;
alter table "sub_limit" add constraint "sub_limit__ck__8a6282a1" check (("product" is not null or "supplier" is not null));
