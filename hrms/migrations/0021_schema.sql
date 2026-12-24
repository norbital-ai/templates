-- 0021_schema.sql: 4 step(s), from 93bfb8421e8bef24ecbef62eecd7e7238411358e9600301b9cbba3e9bb5c0edd to 50d35d39032ee82d0a6625b51c92beca20131cb90a6463d71491ff26402a9bb9.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:loan_catalog_entry_repayment (additive)
select fus_history_register('loan_catalog_entry_repayment','{"audit":true,"fields":{"amount":{"kind":"decimal","min":0,"scale":12},"employment_id":{"inverse":"loan_catalog_entry_repayment","kind":"ref","to":"employment"},"entity_id":{"kind":"ref","to":"entity"},"kind":{"default":"INSTALMENT","kind":"enum","values":["INSTALMENT","FINAL_SETTLEMENT"]},"loan_id":{"inverse":"repayments","kind":"ref","on_delete":"cascade","to":"loan_catalog_entry"},"paid_on":{"kind":"date","optional":true},"payment_reference":{"kind":"text","optional":true},"payroll_run_id":{"inverse":"repayment","kind":"ref","on_delete":"set_null","optional":true,"to":"payroll_run"}},"record_label":"record.employment_id.employee_number + '' · '' + string(record.amount) + (record.paid_on != null ? '' · '' + string(record.paid_on) : '''')"}'::jsonb);

-- step create:column:loan_catalog_entry_repayment.kind (additive)
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry_repayment" add column "kind" text default 'INSTALMENT'::text;

-- A settlement the termination or transfer sheet wrote is known by the reference it gave the row.
update "loan_catalog_entry_repayment" set "kind" = 'FINAL_SETTLEMENT'
	where "payment_reference" like 'Final settlement%' or "payment_reference" = 'Transfer settlement';

-- step create:notNull:loan_catalog_entry_repayment.kind (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "loan_catalog_entry_repayment" where "kind" is null' into n;
	if n > 0 then raise exception 'notNull:loan_catalog_entry_repayment.kind refuses % existing row(s)', n; end if;
end $store$;
alter table "loan_catalog_entry_repayment" alter column "kind" set not null;

-- step create:constraint:loan_catalog_entry_repayment.loan_catalog_entry_repayment__ck__5680e69c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "loan_catalog_entry_repayment" where ("kind" in (''INSTALMENT'', ''FINAL_SETTLEMENT'')) is false' into n;
	if n > 0 then raise exception 'loan_catalog_entry_repayment__ck__5680e69c refuses % existing row(s)', n; end if;
end $store$;
alter table "loan_catalog_entry_repayment" add constraint "loan_catalog_entry_repayment__ck__5680e69c" check ("kind" in ('INSTALMENT', 'FINAL_SETTLEMENT'));
