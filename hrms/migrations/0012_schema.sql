-- 0012_schema.sql: 7 step(s), from 02fedeea9d91eca86eb9ee49fd99bdfa2b4f7ea2dc47ce421f4971d4ba017be9 to 08fd14cee77928678b7fce9ed34ecf8de1ef76aa6981319511e6defca2e8be10.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:trigger:obligation.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "obligation";

-- step replace:trigger:obligation.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "obligation";

-- step replace:history:schema:obligation (additive)
select fus_history_register('obligation','{"audit":true,"fields":{"cases":{"fields":{"amount":{"kind":"number","min":0,"optional":true},"due_on":{"kind":"date","optional":true},"employee_id":{"kind":"text","optional":true},"employment_id":{"kind":"text","optional":true},"occurrence_key":{"kind":"text"},"title":{"kind":"text"}},"kind":"object","many":true,"optional":true},"due_on":{"kind":"date","optional":true},"employee_id":{"kind":"ref","optional":true,"to":"employee_profile"},"employment_id":{"kind":"ref","optional":true,"to":"employment"},"entity_id":{"inverse":"obligations","kind":"ref","to":"entity"},"evidence":{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true},"fulfilled_on":{"kind":"date","optional":true},"occurrence_key":{"kind":"text"},"state":{"initial":"OPEN","kind":"state","states":{"FULFILLED":{"to":[]},"OPEN":{"to":["FULFILLED","WAIVED"]},"WAIVED":{"to":["OPEN"]}}},"title":{"kind":"text"},"waiver_reason":{"kind":"text","optional":true}},"locks":{"fulfilled_task":{"where":{"state":{"eq":"FULFILLED"}}},"waived_task":{"except":["waiver_reason","state"],"where":{"state":{"eq":"WAIVED"}}}},"record_label":"record.title","unique":[{"fields":["occurrence_key"],"import_key":true,"name":"one_occurrence"}]}'::jsonb);

-- step create:column:obligation.cases (additive)
-- operational risk: access-exclusive-lock
alter table "obligation" add column "cases" jsonb;

-- step create:constraint:obligation.obligation__ck__b5649371 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "obligation" where (("cases" is null or store_json_valid("cases", ''{"fields":{"amount":{"kind":"number","min":0,"optional":true},"due_on":{"kind":"date","optional":true},"employee_id":{"kind":"text","optional":true},"employment_id":{"kind":"text","optional":true},"occurrence_key":{"kind":"text"},"title":{"kind":"text"}},"kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'obligation__ck__b5649371 refuses % existing row(s)', n; end if;
end $store$;
alter table "obligation" add constraint "obligation__ck__b5649371" check (("cases" is null or store_json_valid("cases", '{"fields":{"amount":{"kind":"number","min":0,"optional":true},"due_on":{"kind":"date","optional":true},"employee_id":{"kind":"text","optional":true},"employment_id":{"kind":"text","optional":true},"occurrence_key":{"kind":"text"},"title":{"kind":"text"}},"kind":"object","many":true,"optional":true}'::jsonb) is true));

-- step replace:trigger:obligation.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "obligation" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"cases":["cases"],"due_on":["due_on"],"employee_id":["employee_id"],"employment_id":["employment_id"],"entity_id":["entity_id"],"evidence":["evidence"],"fulfilled_on":["fulfilled_on"],"occurrence_key":["occurrence_key"],"state":["state"],"title":["title"],"waiver_reason":["waiver_reason"]},"key":["id"],"locks":[{"constraint":"obligation__lock__0b5cd795","except":[],"name":"fulfilled_task","sql":"(coalesce(t.\"state\" = ''FULFILLED''::text, false))"},{"constraint":"obligation__lock__5b17b510","except":["waiver_reason","state"],"name":"waived_task","sql":"(coalesce(t.\"state\" = ''WAIVED''::text, false))"}],"parents":[],"states":{"state":{"initial":"OPEN","states":{"FULFILLED":{"to":[]},"OPEN":{"to":["FULFILLED","WAIVED"]},"WAIVED":{"to":["OPEN"]}}}}}');

-- step replace:trigger:obligation.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "obligation" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"cases":["cases"],"due_on":["due_on"],"employee_id":["employee_id"],"employment_id":["employment_id"],"entity_id":["entity_id"],"evidence":["evidence"],"fulfilled_on":["fulfilled_on"],"occurrence_key":["occurrence_key"],"state":["state"],"title":["title"],"waiver_reason":["waiver_reason"]},"key":["id"],"locks":[{"constraint":"obligation__lock__0b5cd795","except":[],"name":"fulfilled_task","sql":"(coalesce(t.\"state\" = ''FULFILLED''::text, false))"},{"constraint":"obligation__lock__5b17b510","except":["waiver_reason","state"],"name":"waived_task","sql":"(coalesce(t.\"state\" = ''WAIVED''::text, false))"}],"parents":[],"states":{"state":{"initial":"OPEN","states":{"FULFILLED":{"to":[]},"OPEN":{"to":["FULFILLED","WAIVED"]},"WAIVED":{"to":["OPEN"]}}}}}');
