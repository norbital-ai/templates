-- 0019_schema.sql: 8 step(s), from 0344d2ffc677b04494d04c040a61d35962d9a577660303ce817caa5698b2d1be to d4b9737545cbdc355aa4c562f2458dfa97de3e93e4decfeb74a3dd061e315910.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:trigger:payroll_run.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "payroll_run";

-- step replace:trigger:payroll_run.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "payroll_run";

-- step replace:history:schema:payroll_run (additive)
select fus_history_register('payroll_run','{"audit":true,"fields":{"calculation":{"default":{"kind":"working"},"hidden":true,"kind":"json","shape":{"arms":{"current":{},"stuck":{"reason":{"kind":"text","optional":true}},"working":{"after":{"kind":"text","optional":true},"next":{"fields":{"people":{"kind":"text","many":true,"optional":true}},"kind":"object","optional":true},"people":{"kind":"text","many":true,"optional":true},"since":{"kind":"instant","optional":true}}},"by":"kind","kind":"union"}},"entity_id":{"inverse":"payroll_runs","kind":"ref","to":"entity"},"kind":{"default":"ON_CYCLE","kind":"enum","values":["ON_CYCLE","OFF_CYCLE"]},"pay_date":{"kind":"date"},"pay_group_id":{"inverse":"payroll_runs","kind":"ref","on_delete":"restrict","to":"pay_group"},"period":{"kind":"text"},"run_number":{"kind":"seq"},"salary_coverage":{"kind":"period","of":"date"},"state":{"initial":"PREPARING","kind":"state","states":{"CLOSED":{"to":[]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}},"locks":{"closed_run":{"where":{"state":{"eq":"CLOSED"}}}},"record_label":"''Run '' + string(record.run_number) + '' · '' + record.period","unique":[{"fields":["pay_group_id","period"],"name":"one_cycle_run","where":{"kind":{"eq":"ON_CYCLE"}}}]}'::jsonb);

-- step create:column:payroll_run.calculation (additive)
-- operational risk: access-exclusive-lock
alter table "payroll_run" add column "calculation" jsonb default '{"kind":"working"}'::jsonb;

-- A run that is already worked out or closed has payslips that stand: only one still being worked out is `working`.
update "payroll_run" set "calculation" = '{"kind":"current"}'::jsonb where "state" <> 'PREPARING';

-- A run now says on itself why it cannot be worked out. The task the old design raised for that is done with.
update "obligation" set "state" = 'FULFILLED', "fulfilled_on" = current_date
	where "state" = 'OPEN' and "occurrence_key" like 'payroll_run:%';

-- step create:notNull:payroll_run.calculation (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "payroll_run" where "calculation" is null' into n;
	if n > 0 then raise exception 'notNull:payroll_run.calculation refuses % existing row(s)', n; end if;
end $store$;
alter table "payroll_run" alter column "calculation" set not null;

-- step create:constraint:payroll_run.payroll_run__ck__49f5e2bf (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "payroll_run" where (("calculation" is null or store_json_valid("calculation", ''{"default":{"kind":"working"},"hidden":true,"kind":"json","shape":{"arms":{"current":{},"stuck":{"reason":{"kind":"text","optional":true}},"working":{"after":{"kind":"text","optional":true},"next":{"fields":{"people":{"kind":"text","many":true,"optional":true}},"kind":"object","optional":true},"people":{"kind":"text","many":true,"optional":true},"since":{"kind":"instant","optional":true}}},"by":"kind","kind":"union"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'payroll_run__ck__49f5e2bf refuses % existing row(s)', n; end if;
end $store$;
alter table "payroll_run" add constraint "payroll_run__ck__49f5e2bf" check (("calculation" is null or store_json_valid("calculation", '{"default":{"kind":"working"},"hidden":true,"kind":"json","shape":{"arms":{"current":{},"stuck":{"reason":{"kind":"text","optional":true}},"working":{"after":{"kind":"text","optional":true},"next":{"fields":{"people":{"kind":"text","many":true,"optional":true}},"kind":"object","optional":true},"people":{"kind":"text","many":true,"optional":true},"since":{"kind":"instant","optional":true}}},"by":"kind","kind":"union"}}'::jsonb) is true));

-- step replace:trigger:payroll_run.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "payroll_run" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"calculation":["calculation"],"entity_id":["entity_id"],"kind":["kind"],"pay_date":["pay_date"],"pay_group_id":["pay_group_id"],"period":["period"],"salary_coverage":["salary_coverage"],"state":["state"]},"key":["id"],"locks":[{"constraint":"payroll_run__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"parents":[],"states":{"state":{"initial":"PREPARING","states":{"CLOSED":{"to":[]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}}}');

-- step replace:trigger:payroll_run.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "payroll_run" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"calculation":["calculation"],"entity_id":["entity_id"],"kind":["kind"],"pay_date":["pay_date"],"pay_group_id":["pay_group_id"],"period":["period"],"salary_coverage":["salary_coverage"],"state":["state"]},"key":["id"],"locks":[{"constraint":"payroll_run__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"parents":[],"states":{"state":{"initial":"PREPARING","states":{"CLOSED":{"to":[]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}}}');
