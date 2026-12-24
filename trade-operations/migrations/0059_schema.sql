-- 0059_schema.sql: 9 step(s), from 284a7303fc07a8f1c4001386a761b2d761d2367d7e831c622d45b56054fb536a to 0c6673b49aafcd919497f2a9e7bf81f6b5db66483424a3d087d2dec36db255d2.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:commission_lines.commission_lines__ck__8ae29b51 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_lines" drop constraint if exists "commission_lines__ck__8ae29b51";

-- step replace:history:schema:commission_rules (additive)
select fus_history_register('commission_rules','{"audit":true,"check":{"fixed_rate_nonnegative":{"fixed_rate":{"gte":"0"}}},"fields":{"active":{"default":true,"kind":"bool"},"amount_expression":{"default":"basis_quantity * (rule.fixed_rate + max(spread, 0) * rule.spread_pct / 100)","format":"cel","kind":"text"},"basis_unit":{"kind":"text","optional":true},"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"currency":{"kind":"currency"},"effective_on":{"kind":"date"},"eligibility_expression":{"default":"true","format":"cel","kind":"text"},"fixed_rate":{"currency":"currency","default":"0","kind":"money","scale":4},"paid_by":{"default":"payment_terms","kind":"enum","values":["payment_terms","thirty_days"]},"parameters":{"kind":"json","optional":true,"shape":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true}},"spread_pct":{"default":"0","kind":"decimal","max":100,"min":0,"scale":2}},"record_label":"string(record.currency) + '' · '' + string(record.effective_on)","search":{"text":["basis_unit"]},"unique":[{"fields":["code","currency","effective_on"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:commission_lines (additive)
select fus_history_register('commission_lines','{"audit":true,"check":{"unresolved_has_no_amount":{"or":[{"amount":{"is_null":true},"status":{"eq":"unresolved"}},{"amount":{"is_null":false},"status":{"ne":"unresolved"}}]}},"fields":{"amount":{"currency":"currency","kind":"money","optional":true},"basis_unit":{"kind":"text","optional":true},"currency":{"kind":"currency"},"days_to_pay":{"kind":"int","optional":true},"due_on":{"kind":"date","optional":true},"floor_net":{"kind":"decimal","optional":true,"scale":8},"invoiced_on":{"kind":"date","optional":true},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"paid_before":{"currency":"currency","kind":"money","optional":true},"period":{"kind":"date","precision":"month"},"product":{"kind":"text","optional":true},"quantity":{"kind":"decimal","optional":true,"scale":3},"reason":{"kind":"enum","optional":true,"values":["paid_late","not_eligible","owner_unverified","rule_missing","floor_missing","unit_mismatch","expression_error","due_missing","receipt_unmatched"]},"receipt":{"kind":"text","optional":true},"received":{"currency":"currency","kind":"money","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"spread":{"kind":"decimal","optional":true,"scale":8},"statement":{"inverse":"lines","kind":"ref","owned":true,"to":"commission_statements"},"status":{"kind":"enum","values":["earned","ineligible","unresolved","adjustment"]},"subject":{"hidden":true,"kind":"text"},"unit":{"kind":"text","optional":true}},"indexes":[{"on":["period","subject"]}],"record_label":"record.reference"}'::jsonb);

-- step create:column:commission_rules.paid_by (additive)
-- operational risk: access-exclusive-lock
alter table "commission_rules" add column "paid_by" text default 'payment_terms'::text;

-- backfill: the versions there are paid by the thirty days they were agreed with; a new version follows the due date
update "commission_rules" set "paid_by" = 'thirty_days';

-- step create:column:commission_lines.due_on (additive)
-- operational risk: access-exclusive-lock
alter table "commission_lines" add column "due_on" date;

-- step create:notNull:commission_rules.paid_by (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_rules" where "paid_by" is null' into n;
	if n > 0 then raise exception 'notNull:commission_rules.paid_by refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_rules" alter column "paid_by" set not null;

-- step create:constraint:commission_rules.commission_rules__ck__2a011220 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_rules" where ("paid_by" in (''payment_terms'', ''thirty_days'')) is false' into n;
	if n > 0 then raise exception 'commission_rules__ck__2a011220 refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_rules" add constraint "commission_rules__ck__2a011220" check ("paid_by" in ('payment_terms', 'thirty_days'));

-- step create:constraint:commission_lines.commission_lines__ck__97ad1b78 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_lines" where ("reason" in (''paid_late'', ''not_eligible'', ''owner_unverified'', ''rule_missing'', ''floor_missing'', ''unit_mismatch'', ''expression_error'', ''due_missing'', ''receipt_unmatched'')) is false' into n;
	if n > 0 then raise exception 'commission_lines__ck__97ad1b78 refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_lines" add constraint "commission_lines__ck__97ad1b78" check ("reason" in ('paid_late', 'not_eligible', 'owner_unverified', 'rule_missing', 'floor_missing', 'unit_mismatch', 'expression_error', 'due_missing', 'receipt_unmatched'));

-- step create:constraint:commission_lines.commission_lines__ck__b0edcbda (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_lines" where (isfinite("due_on")) is false' into n;
	if n > 0 then raise exception 'commission_lines__ck__b0edcbda refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_lines" add constraint "commission_lines__ck__b0edcbda" check (isfinite("due_on"));
