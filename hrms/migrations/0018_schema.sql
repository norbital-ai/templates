-- 0018_schema.sql: 65 step(s), from e4ea1fe13be00bf58b8112f186d32a837faf869807596825ec7901cb6600bbfe to 0344d2ffc677b04494d04c040a61d35962d9a577660303ce817caa5698b2d1be.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:trigger:pay_amendment.store_row_rules (additive)
drop trigger if exists store_row_rules on "pay_amendment";

-- step drop:trigger:pay_amendment.store_search (additive)
drop trigger if exists store_search on "pay_amendment";

-- step drop:trigger:employee_profile.fus_label_e640c546_insert (additive)
drop trigger if exists fus_label_e640c546_insert on "employee_profile";

-- step drop:trigger:employee_profile.fus_label_e640c546_update (additive)
drop trigger if exists fus_label_e640c546_update on "employee_profile";

-- step drop:index:pay_amendment.pay_amendment__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "pay_amendment__gin__242392e1";

-- step drop:trigger:workplace_case_catalog_entry.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "workplace_case_catalog_entry";

-- step drop:trigger:workplace_case_catalog_entry.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "workplace_case_catalog_entry";

-- step drop:index:leave_catalog_entry_day.leave_catalog_entry_day__ix__c1e37189 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "leave_catalog_entry_day__ix__c1e37189";

-- step drop:index:loan_catalog_entry.loan_catalog_entry__ix__c1e37189 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "loan_catalog_entry__ix__c1e37189";

-- step drop:index:pay_amendment.pay_amendment__ix__b0e10b14 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "pay_amendment__ix__b0e10b14";

-- step drop:index:pay_amendment.pay_amendment__ix__2f5c3491 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "pay_amendment__ix__2f5c3491";

-- step drop:index:pay_amendment.pay_amendment__ix__c1e37189 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "pay_amendment__ix__c1e37189";

-- step drop:index:roster_entry.roster_entry__ix__c1e37189 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "roster_entry__ix__c1e37189";

-- step drop:index:workplace_case_catalog_entry.workplace_case_catalog_entry__ix__c1e37189 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "workplace_case_catalog_entry__ix__c1e37189";

-- step replace:trigger:payroll_run.store_row_rules (additive)
drop trigger if exists store_row_rules on "payroll_run";

-- step replace:trigger:payroll_run.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "payroll_run";

-- step replace:trigger:payroll_run.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "payroll_run";

-- step drop:fk:leave_catalog_entry_day.leave_catalog_entry_day__fk__fe7e3555 (additive)
-- operational risk: access-exclusive-lock
alter table "leave_catalog_entry_day" drop constraint if exists "leave_catalog_entry_day__fk__fe7e3555";

-- step drop:fk:loan_catalog_entry.loan_catalog_entry__fk__fe7e3555 (additive)
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry" drop constraint if exists "loan_catalog_entry__fk__fe7e3555";

-- step drop:fk:pay_amendment.pay_amendment__fk__dfe472ed (additive)
-- operational risk: access-exclusive-lock
alter table "pay_amendment" drop constraint if exists "pay_amendment__fk__dfe472ed";

-- step drop:fk:pay_amendment.pay_amendment__fk__8d17fe20 (additive)
-- operational risk: access-exclusive-lock
alter table "pay_amendment" drop constraint if exists "pay_amendment__fk__8d17fe20";

-- step drop:fk:pay_amendment.pay_amendment__fk__fe7e3555 (additive)
-- operational risk: access-exclusive-lock
alter table "pay_amendment" drop constraint if exists "pay_amendment__fk__fe7e3555";

-- step drop:fk:roster_entry.roster_entry__fk__fe7e3555 (additive)
-- operational risk: access-exclusive-lock
alter table "roster_entry" drop constraint if exists "roster_entry__fk__fe7e3555";

-- step drop:fk:workplace_case_catalog_entry.workplace_case_catalog_entry__fk__fe7e3555 (additive)
-- operational risk: access-exclusive-lock
alter table "workplace_case_catalog_entry" drop constraint if exists "workplace_case_catalog_entry__fk__fe7e3555";

-- step drop:constraint:pay_amendment.pay_amendment__ex__8e054ff1 (additive)
-- operational risk: access-exclusive-lock
alter table "pay_amendment" drop constraint if exists "pay_amendment__ex__8e054ff1";

-- step drop:constraint:payroll_run.payroll_run__ck__840f16b4 (additive)
-- operational risk: access-exclusive-lock
alter table "payroll_run" drop constraint if exists "payroll_run__ck__840f16b4";

-- A run marked as paid is a closed run. One that was not posted its leave and claims already: it is marked as paid or
-- deleted before this release.
-- check: every_run_is_paid
select id from "payroll_run" where "state" <> 'PAID';
update "payroll_run" set "state" = 'CLOSED' where "state" = 'PAID';

-- step drop:notNull:pay_amendment.period (additive)
-- operational risk: access-exclusive-lock
alter table "pay_amendment" alter column "period" drop not null;

-- step drop:notNull:pay_amendment.employee_id (additive)
-- operational risk: access-exclusive-lock
alter table "pay_amendment" alter column "employee_id" drop not null;

-- step drop:notNull:pay_amendment.pay_group_id (additive)
-- operational risk: access-exclusive-lock
alter table "pay_amendment" alter column "pay_group_id" drop not null;

-- step replace:default:payroll_run.state (additive)
-- operational risk: access-exclusive-lock
alter table "payroll_run" alter column "state" drop default;

-- step drop:column:pay_amendment.period (destructive)
-- accept: drop:column:pay_amendment.period
-- operational risk: access-exclusive-lock
alter table "pay_amendment" drop column if exists "period" cascade;

-- step drop:column:pay_amendment.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "pay_amendment" drop column if exists "fus_record_label" cascade;

-- step drop:column:pay_amendment.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "pay_amendment" drop column if exists fus_search cascade;

-- step drop:column:leave_catalog_entry_day.payroll_run_id (destructive)
-- accept: drop:column:leave_catalog_entry_day.payroll_run_id
-- operational risk: access-exclusive-lock
alter table "leave_catalog_entry_day" drop column if exists "payroll_run_id" cascade;

-- step drop:column:loan_catalog_entry.payroll_run_id (destructive)
-- accept: drop:column:loan_catalog_entry.payroll_run_id
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry" drop column if exists "payroll_run_id" cascade;

-- step drop:column:pay_amendment.employee_id (destructive)
-- accept: drop:column:pay_amendment.employee_id
-- operational risk: access-exclusive-lock
alter table "pay_amendment" drop column if exists "employee_id" cascade;

-- step drop:column:pay_amendment.pay_group_id (destructive)
-- accept: drop:column:pay_amendment.pay_group_id
-- operational risk: access-exclusive-lock
alter table "pay_amendment" drop column if exists "pay_group_id" cascade;

-- step drop:column:pay_amendment.payroll_run_id (destructive)
-- accept: drop:column:pay_amendment.payroll_run_id
-- operational risk: access-exclusive-lock
alter table "pay_amendment" drop column if exists "payroll_run_id" cascade;

-- step drop:column:roster_entry.payroll_run_id (destructive)
-- accept: drop:column:roster_entry.payroll_run_id
-- operational risk: access-exclusive-lock
alter table "roster_entry" drop column if exists "payroll_run_id" cascade;

-- step drop:column:workplace_case_catalog_entry.payroll_run_id (destructive)
-- accept: drop:column:workplace_case_catalog_entry.payroll_run_id
-- operational risk: access-exclusive-lock
alter table "workplace_case_catalog_entry" drop column if exists "payroll_run_id" cascade;

-- step drop:table:pay_amendment (destructive)
-- accept: drop:table:pay_amendment
-- operational risk: access-exclusive-lock
drop table if exists "pay_amendment" cascade;

-- step drop:function:fus_record_label_pay_amendment_8b718ce0 (additive)
drop function if exists "fus_record_label_pay_amendment_8b718ce0"(uuid, text) cascade;

-- step drop:function:pay_amendment.fus_record_label (additive)
drop function if exists "fus_record_label_pay_amendment_8b718ce0_row"() cascade;

-- step replace:history:schema:leave_catalog_entry_day (additive)
select fus_history_register('leave_catalog_entry_day','{"audit":true,"fields":{"incurred_on":{"kind":"date"},"leave_entry_id":{"inverse":"leave_catalog_entry_day","kind":"ref","on_delete":"cascade","owned":true,"to":"leave_catalog_entry"},"part":{"kind":"enum","values":["AM","PM"]}},"record_label":"string(record.incurred_on)","unique":[{"fields":["leave_entry_id","incurred_on","part"],"name":"slot"}]}'::jsonb);

-- step replace:history:schema:loan_catalog_entry (additive)
select fus_history_register('loan_catalog_entry','{"audit":true,"fields":{"catalog_code":{"kind":"text"},"employment_id":{"inverse":"loan_catalog_entry","kind":"ref","to":"employment"},"entity_id":{"kind":"ref","to":"entity"},"evidence_file":{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true},"quantity":{"kind":"decimal","min":0,"scale":12},"recovered":{"hidden":true,"kind":"sum","of":"repayments.amount"},"repayment_period":{"kind":"period","of":"date"}},"record_label":"record.employment_id.employee_number + '' · '' + record.catalog_code","search":{"text":["employment_id"]}}'::jsonb);

-- step replace:history:schema:workplace_case_catalog_entry (additive)
select fus_history_register('workplace_case_catalog_entry','{"audit":true,"fields":{"catalog_code":{"kind":"text"},"closed_on":{"kind":"date","optional":true},"description":{"kind":"text","optional":true},"employment_id":{"inverse":"workplace_case_catalog_entry","kind":"ref","on_delete":"restrict","to":"employment"},"entity_id":{"inverse":"workplace_case_catalog_entries","kind":"ref","to":"entity"},"evidence_file":{"accept":["*/*"],"kind":"file","max":"20MiB","optional":true},"inputs":{"default":{},"kind":"json","shape":{"kind":"record","of":{"kind":"json"}}},"kind":{"kind":"text"},"location":{"kind":"text","optional":true},"occurred_on":{"kind":"date","optional":true},"opened_on":{"kind":"date"},"reference":{"kind":"text","optional":true},"scheduled_on":{"kind":"date","optional":true},"severity":{"default":"N/A","kind":"enum","values":["DEATH","PERMANENT_TOTAL_DISABILITY","SERIOUS_INJURY","MINOR_INJURY","NEAR_MISS","PROPERTY_DAMAGE","N/A"]}},"record_label":"record.kind + '' · '' + string(record.opened_on)","search":{"text":["employment_id"]}}'::jsonb);

-- step replace:history:schema:payroll_run (additive)
select fus_history_register('payroll_run','{"audit":true,"fields":{"entity_id":{"inverse":"payroll_runs","kind":"ref","to":"entity"},"kind":{"default":"ON_CYCLE","kind":"enum","values":["ON_CYCLE","OFF_CYCLE"]},"pay_date":{"kind":"date"},"pay_group_id":{"inverse":"payroll_runs","kind":"ref","on_delete":"restrict","to":"pay_group"},"period":{"kind":"text"},"run_number":{"kind":"seq"},"salary_coverage":{"kind":"period","of":"date"},"state":{"initial":"PREPARING","kind":"state","states":{"CLOSED":{"to":[]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}},"locks":{"closed_run":{"where":{"state":{"eq":"CLOSED"}}}},"record_label":"''Run '' + string(record.run_number) + '' · '' + record.period","unique":[{"fields":["pay_group_id","period"],"name":"one_cycle_run","where":{"kind":{"eq":"ON_CYCLE"}}}]}'::jsonb);

-- step replace:history:schema:payslip (additive)
select fus_history_register('payslip','{"audit":true,"fields":{"basic_earnings":{"kind":"decimal","optional":true,"scale":12},"breakdown":{"default":{},"kind":"json","shape":{"kind":"record","of":{"kind":"json"}}},"employee_id":{"inverse":"payslips","kind":"ref","to":"employee_profile"},"employee_statutory":{"default":0,"kind":"decimal","min":0,"scale":12},"employer_cost":{"default":0,"kind":"decimal","min":0,"scale":12},"employment_id":{"inverse":"payslips","kind":"ref","to":"employment"},"entity_id":{"kind":"ref","to":"entity"},"gross_earnings":{"kind":"decimal","optional":true,"scale":12},"net_pay":{"default":0,"kind":"decimal","scale":12},"ordinary_wages":{"default":0,"kind":"decimal","min":0,"scale":12},"payroll_run_id":{"inverse":"payslips","kind":"ref","owned":true,"to":"payroll_run"},"period":{"kind":"text","optional":true},"tax_withheld":{"default":0,"kind":"decimal","min":0,"scale":12},"total_deductions":{"default":0,"kind":"decimal","min":0,"scale":12}},"record_label":"(has(record.employee_id.name) ? record.employee_id.name + '' · '' : '''') + (record.period != null ? record.period : '''')","unique":[{"fields":["payroll_run_id","employee_id","entity_id"],"name":"run_person"}]}'::jsonb);

-- step replace:history:schema:roster_entry (additive)
select fus_history_register('roster_entry','{"audit":true,"fields":{"actual_worked_intervals":{"fields":{"break_minutes":{"kind":"number","min":0,"optional":true},"breaks":{"fields":{"end":{"kind":"instant"},"start":{"kind":"instant"}},"kind":"object","many":true,"optional":true},"end":{"kind":"instant","optional":true},"start":{"kind":"instant"}},"kind":"object","many":true,"optional":true},"consent":{"kind":"json","optional":true,"shape":{"fields":{"night_work":{"kind":"bool"},"overtime":{"kind":"bool"},"reference":{"kind":"text"}},"kind":"object"}},"employment_id":{"inverse":"roster_entry","kind":"ref","to":"employment"},"findings":{"default":[],"kind":"json"},"overtime_as_time_off":{"default":false,"kind":"bool"},"planned_overtime_intervals":{"fields":{"break_minutes":{"kind":"number","min":0,"optional":true},"breaks":{"fields":{"end":{"kind":"instant"},"start":{"kind":"instant"}},"kind":"object","many":true,"optional":true},"end":{"kind":"instant"},"start":{"kind":"instant"}},"kind":"object","many":true,"optional":true},"shift_definition_id":{"kind":"ref","on_delete":"restrict","optional":true,"to":"shift_definition"},"work_date":{"kind":"date"}},"record_label":"(has(record.employment_id.employee_number) ? record.employment_id.employee_number + '' · '' : '''') + string(record.work_date)","unique":[{"fields":["employment_id","work_date"],"import_key":true,"name":"one_day"}]}'::jsonb);

-- step replace:default:payroll_run.state (additive)
-- operational risk: access-exclusive-lock
alter table "payroll_run" alter column "state" set default 'PREPARING';

-- step create:default:payslip.net_pay (additive)
-- operational risk: access-exclusive-lock
alter table "payslip" alter column "net_pay" set default '0'::numeric;

-- step create:default:payslip.total_deductions (additive)
-- operational risk: access-exclusive-lock
alter table "payslip" alter column "total_deductions" set default '0'::numeric;

-- step create:constraint:payroll_run.payroll_run__ck__e2a1f50c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "payroll_run" where ("state" in (''CLOSED'', ''DRAFT'', ''PREPARING'')) is false' into n;
	if n > 0 then raise exception 'payroll_run__ck__e2a1f50c refuses % existing row(s)', n; end if;
end $store$;
alter table "payroll_run" add constraint "payroll_run__ck__e2a1f50c" check ("state" in ('CLOSED', 'DRAFT', 'PREPARING'));

-- step replace:trigger:payroll_run.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "payroll_run" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"state":{"initial":"PREPARING","states":{"CLOSED":{"to":[]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}}}');

-- step replace:trigger:payroll_run.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "payroll_run" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"entity_id":["entity_id"],"kind":["kind"],"pay_date":["pay_date"],"pay_group_id":["pay_group_id"],"period":["period"],"salary_coverage":["salary_coverage"],"state":["state"]},"key":["id"],"locks":[{"constraint":"payroll_run__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"parents":[],"states":{"state":{"initial":"PREPARING","states":{"CLOSED":{"to":[]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}}}');

-- step replace:trigger:payroll_run.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "payroll_run" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"entity_id":["entity_id"],"kind":["kind"],"pay_date":["pay_date"],"pay_group_id":["pay_group_id"],"period":["period"],"salary_coverage":["salary_coverage"],"state":["state"]},"key":["id"],"locks":[{"constraint":"payroll_run__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"parents":[],"states":{"state":{"initial":"PREPARING","states":{"CLOSED":{"to":[]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}}}');

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['adhoc_catalog_entry','approval_request','claim_catalog_entry','contract_terms','dependant','employee_balance','employee_profile','employment','entity','entity_change','entity_hr_controller','holiday','jurisdiction','jurisdiction_change','leave_catalog_entry','leave_catalog_entry_day','ledger_entry','loan_catalog_entry','loan_catalog_entry_repayment','obligation','pay_group','payroll_run','payslip','roster_entry','shift_definition','shift_pattern','statutory_finding','statutory_parameters','statutory_source','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','tax_certificate','tax_filing','work_event','workplace_case_catalog_entry']::text[]));

-- step replace:engine:audit:leave_catalog_entry_day (additive)
drop trigger if exists fus_audit on "leave_catalog_entry_day";
create trigger fus_audit after insert or update or delete on "leave_catalog_entry_day" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["leave_entry_id","leave_catalog_entry"]]','[["leave_entry_id","leave_catalog_entry"]]');

-- step replace:engine:audit:loan_catalog_entry (additive)
drop trigger if exists fus_audit on "loan_catalog_entry";
create trigger fus_audit after insert or update or delete on "loan_catalog_entry" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["employment_id","employment"],["entity_id","entity"]]');

-- step replace:engine:audit:workplace_case_catalog_entry (additive)
drop trigger if exists fus_audit on "workplace_case_catalog_entry";
create trigger fus_audit after insert or update or delete on "workplace_case_catalog_entry" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["employment_id","employment"],["entity_id","entity"]]');

-- step replace:engine:audit:payslip (additive)
drop trigger if exists fus_audit on "payslip";
create trigger fus_audit after insert or update or delete on "payslip" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["payroll_run_id","payroll_run"]]','[["employee_id","employee_profile"],["employment_id","employment"],["entity_id","entity"],["payroll_run_id","payroll_run"]]');

-- step replace:engine:audit:roster_entry (additive)
drop trigger if exists fus_audit on "roster_entry";
create trigger fus_audit after insert or update or delete on "roster_entry" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["employment_id","employment"],["shift_definition_id","shift_definition"]]');

-- step create:trigger:payslip.store_statement_rules_insert (additive)
create trigger store_statement_rules_insert after insert on "payslip" referencing new table as store_new for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"entity_id":["entity_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"ordinary_wages":["ordinary_wages"],"payroll_run_id":["payroll_run_id"],"period":["period"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');

-- step create:trigger:payslip.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "payslip" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"entity_id":["entity_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"ordinary_wages":["ordinary_wages"],"payroll_run_id":["payroll_run_id"],"period":["period"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');

-- step create:trigger:payslip.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "payslip" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"entity_id":["entity_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"ordinary_wages":["ordinary_wages"],"payroll_run_id":["payroll_run_id"],"period":["period"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');
