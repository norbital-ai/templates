-- 0026_schema.sql: 13 step(s), from ec4afa6a40687343e774e12a714f61dc57fe23e951738209d83072ab069f9701 to f11f39ad81267ca9929a429f1b932f7cbf8cbf6d376aa3af2e755b450aca4887.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.

-- step replace:trigger:payroll_run.store_row_rules (additive)
drop trigger if exists store_row_rules on "payroll_run";

-- step replace:trigger:payroll_run.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "payroll_run";

-- step replace:trigger:payroll_run.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "payroll_run";

-- step replace:trigger:payslip.store_statement_rules_insert (additive)
drop trigger if exists store_statement_rules_insert on "payslip";

-- step replace:trigger:payslip.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "payslip";

-- step replace:trigger:payslip.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "payslip";

-- step replace:history:schema:payroll_run (additive)
select fus_history_register('payroll_run','{"audit":true,"fields":{"calculation":{"default":{"kind":"working"},"hidden":true,"kind":"json","shape":{"arms":{"current":{},"stuck":{"reason":{"kind":"text","optional":true}},"working":{"after":{"kind":"text","optional":true},"next":{"fields":{"people":{"kind":"text","many":true,"optional":true}},"kind":"object","optional":true},"people":{"kind":"text","many":true,"optional":true},"since":{"kind":"instant","optional":true}}},"by":"kind","kind":"union"}},"entity_id":{"inverse":"payroll_runs","kind":"ref","to":"entity"},"kind":{"default":"ON_CYCLE","kind":"enum","values":["ON_CYCLE","OFF_CYCLE"]},"pay_date":{"kind":"date"},"pay_group_id":{"inverse":"payroll_runs","kind":"ref","on_delete":"restrict","to":"pay_group"},"period":{"kind":"text"},"run_number":{"kind":"seq"},"salary_coverage":{"kind":"period","of":"date"},"state":{"initial":"PREPARING","kind":"state","states":{"CLOSED":{"to":["PREPARING"]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}},"locks":{"closed_run":{"except":["state","calculation"],"where":{"state":{"eq":"CLOSED"}}}},"record_label":"''Run '' + string(record.run_number) + '' · '' + record.period","unique":[{"fields":["pay_group_id","period"],"name":"one_cycle_run","where":{"kind":{"eq":"ON_CYCLE"}}}]}'::jsonb);

-- step replace:trigger:payroll_run.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "payroll_run" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"state":{"initial":"PREPARING","states":{"CLOSED":{"to":["PREPARING"]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}}}');

-- step replace:trigger:payroll_run.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "payroll_run" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"calculation":["calculation"],"entity_id":["entity_id"],"kind":["kind"],"pay_date":["pay_date"],"pay_group_id":["pay_group_id"],"period":["period"],"salary_coverage":["salary_coverage"],"state":["state"]},"key":["id"],"locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"parents":[],"states":{"state":{"initial":"PREPARING","states":{"CLOSED":{"to":["PREPARING"]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}}}');

-- step replace:trigger:payroll_run.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "payroll_run" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"calculation":["calculation"],"entity_id":["entity_id"],"kind":["kind"],"pay_date":["pay_date"],"pay_group_id":["pay_group_id"],"period":["period"],"salary_coverage":["salary_coverage"],"state":["state"]},"key":["id"],"locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"parents":[],"states":{"state":{"initial":"PREPARING","states":{"CLOSED":{"to":["PREPARING"]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}}}');

-- step replace:trigger:payslip.store_statement_rules_insert (additive)
create trigger store_statement_rules_insert after insert on "payslip" referencing new table as store_new for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"entity_id":["entity_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"ordinary_wages":["ordinary_wages"],"payroll_run_id":["payroll_run_id"],"period":["period"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');

-- step replace:trigger:payslip.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "payslip" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"entity_id":["entity_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"ordinary_wages":["ordinary_wages"],"payroll_run_id":["payroll_run_id"],"period":["period"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');

-- step replace:trigger:payslip.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "payslip" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"entity_id":["entity_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"ordinary_wages":["ordinary_wages"],"payroll_run_id":["payroll_run_id"],"period":["period"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');
