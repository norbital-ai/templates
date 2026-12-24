-- 0023_schema.sql: 9 step(s), from 695743cfb440c5296728fe52c5376ed692e112fd96ce5b985b339bfb6e48d84c to f53956c2b5017242a501d37821fc6923ba25e52c735db7eae6faa046d901c15b.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:trigger:statutory_finding.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "statutory_finding";

-- step replace:trigger:statutory_finding.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "statutory_finding";

-- step replace:history:schema:statutory_finding (additive)
select fus_history_register('statutory_finding','{"audit":true,"check":{"confirmed_lacks_nothing":{"or":[{"status":{"ne":"CONFIRMED"}},{"missing":{"is_null":true}}]}},"fields":{"announced_on":{"kind":"date","optional":true},"check_by":{"kind":"date","optional":true},"families":{"kind":"text","many":true},"fit":{"kind":"enum","values":["VALUE","ROW","STRUCTURAL"]},"instrument_key":{"kind":"text"},"jurisdiction_code":{"kind":"text"},"missing":{"kind":"text","optional":true},"notes":{"kind":"text","optional":true},"research_run_id":{"kind":"text","optional":true},"source_quote":{"kind":"text","optional":true},"source_urls":{"kind":"text","many":true},"status":{"initial":"PROPOSED","kind":"state","states":{"CONFIRMED":{"to":["REJECTED"]},"PROPOSED":{"to":["CONFIRMED","REJECTED"]},"REJECTED":{"to":[]}}},"summary":{"kind":"text","optional":true},"title":{"kind":"text"},"verified_by":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_user"},"verified_on":{"kind":"date","optional":true}},"locks":{"confirmed_finding":{"except":["status","notes"],"where":{"status":{"eq":"CONFIRMED"}}},"decided_finding":{"where":{"status":{"eq":"REJECTED"}}}},"record_label":"record.title","unique":[{"fields":["jurisdiction_code","instrument_key"],"name":"one_instrument"}]}'::jsonb);

-- step create:column:statutory_finding.missing (additive)
-- operational risk: access-exclusive-lock
alter table "statutory_finding" add column "missing" text;

-- step create:column:statutory_finding.check_by (additive)
-- operational risk: access-exclusive-lock
alter table "statutory_finding" add column "check_by" date;

-- step create:constraint:statutory_finding.statutory_finding__ck__f90711ca (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "statutory_finding" where (isfinite("check_by")) is false' into n;
	if n > 0 then raise exception 'statutory_finding__ck__f90711ca refuses % existing row(s)', n; end if;
end $store$;
alter table "statutory_finding" add constraint "statutory_finding__ck__f90711ca" check (isfinite("check_by"));

-- step create:constraint:statutory_finding.statutory_finding__ck__e152240c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "statutory_finding" where (("status" is distinct from ''CONFIRMED''::text or "missing" is null)) is false' into n;
	if n > 0 then raise exception 'statutory_finding__ck__e152240c refuses % existing row(s)', n; end if;
end $store$;
alter table "statutory_finding" add constraint "statutory_finding__ck__e152240c" check (("status" is distinct from 'CONFIRMED'::text or "missing" is null));

-- step replace:trigger:statutory_finding.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "statutory_finding" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"announced_on":["announced_on"],"check_by":["check_by"],"families":["families"],"fit":["fit"],"instrument_key":["instrument_key"],"jurisdiction_code":["jurisdiction_code"],"missing":["missing"],"notes":["notes"],"research_run_id":["research_run_id"],"source_quote":["source_quote"],"source_urls":["source_urls"],"status":["status"],"summary":["summary"],"title":["title"],"verified_by":["verified_by"],"verified_on":["verified_on"]},"key":["id"],"locks":[{"constraint":"statutory_finding__lock__e58aad66","except":["status","notes"],"name":"confirmed_finding","sql":"(coalesce(t.\"status\" = ''CONFIRMED''::text, false))"},{"constraint":"statutory_finding__lock__943c1d92","except":[],"name":"decided_finding","sql":"(coalesce(t.\"status\" = ''REJECTED''::text, false))"}],"parents":[],"states":{"status":{"initial":"PROPOSED","states":{"CONFIRMED":{"to":["REJECTED"]},"PROPOSED":{"to":["CONFIRMED","REJECTED"]},"REJECTED":{"to":[]}}}}}');

-- step replace:trigger:statutory_finding.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "statutory_finding" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"announced_on":["announced_on"],"check_by":["check_by"],"families":["families"],"fit":["fit"],"instrument_key":["instrument_key"],"jurisdiction_code":["jurisdiction_code"],"missing":["missing"],"notes":["notes"],"research_run_id":["research_run_id"],"source_quote":["source_quote"],"source_urls":["source_urls"],"status":["status"],"summary":["summary"],"title":["title"],"verified_by":["verified_by"],"verified_on":["verified_on"]},"key":["id"],"locks":[{"constraint":"statutory_finding__lock__e58aad66","except":["status","notes"],"name":"confirmed_finding","sql":"(coalesce(t.\"status\" = ''CONFIRMED''::text, false))"},{"constraint":"statutory_finding__lock__943c1d92","except":[],"name":"decided_finding","sql":"(coalesce(t.\"status\" = ''REJECTED''::text, false))"}],"parents":[],"states":{"status":{"initial":"PROPOSED","states":{"CONFIRMED":{"to":["REJECTED"]},"PROPOSED":{"to":["CONFIRMED","REJECTED"]},"REJECTED":{"to":[]}}}}}');

-- A closed run was called paid until 0018, and the stored law still asked for that word: closing a run raised no filing
-- task and no deduction ceiling held it.
update "jurisdiction_change"
set "law" = replace("law"::text, '''PAID''', '''CLOSED''')::jsonb
where "law"::text like '%''PAID''%';

-- A payslip now names the entries it pays, and closing shows the run on exactly those: every open run is worked out again.
update "payroll_run" set "state" = 'PREPARING', "calculation" = '{"kind":"working"}'::jsonb where "state" <> 'CLOSED';
