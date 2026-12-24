-- 0020_schema.sql: 9 step(s), from d4b9737545cbdc355aa4c562f2458dfa97de3e93e4decfeb74a3dd061e315910 to 93bfb8421e8bef24ecbef62eecd7e7238411358e9600301b9cbba3e9bb5c0edd.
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
select fus_history_register('obligation','{"audit":true,"fields":{"cases":{"fields":{"amount":{"kind":"number","min":0,"optional":true},"due_on":{"kind":"date","optional":true},"employee_id":{"kind":"text","optional":true},"employment_id":{"kind":"text","optional":true},"occurrence_key":{"kind":"text"},"title":{"kind":"text"}},"kind":"object","many":true,"optional":true},"due_on":{"kind":"date","optional":true},"employee_id":{"kind":"ref","optional":true,"to":"employee_profile"},"employment_id":{"kind":"ref","optional":true,"to":"employment"},"entity_id":{"inverse":"obligations","kind":"ref","to":"entity"},"evidence":{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true},"fulfilled_on":{"kind":"date","optional":true},"occurrence_key":{"kind":"text"},"state":{"initial":"OPEN","kind":"state","states":{"FULFILLED":{"to":[]},"OPEN":{"to":["FULFILLED","WAIVED"]},"WAIVED":{"to":["OPEN"]}}},"tax_figures":{"hidden":true,"kind":"json","optional":true,"shape":{"kind":"record","of":{"kind":"json"}}},"tax_inputs":{"hidden":true,"kind":"json","optional":true,"shape":{"kind":"record","of":{"kind":"record","of":{"kind":"text"}}}},"title":{"kind":"text"},"waiver_reason":{"kind":"text","optional":true}},"locks":{"fulfilled_task":{"except":["tax_figures","tax_inputs"],"where":{"state":{"eq":"FULFILLED"}}},"waived_task":{"except":["waiver_reason","state"],"where":{"state":{"eq":"WAIVED"}}}},"record_label":"record.title","unique":[{"fields":["occurrence_key"],"import_key":true,"name":"one_occurrence"}]}'::jsonb);

-- step create:column:obligation.tax_figures (additive)
-- operational risk: access-exclusive-lock
alter table "obligation" add column "tax_figures" jsonb;

-- step create:column:obligation.tax_inputs (additive)
-- operational risk: access-exclusive-lock
alter table "obligation" add column "tax_inputs" jsonb;

-- step create:constraint:obligation.obligation__ck__72bde5b0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "obligation" where (("tax_figures" is null or store_json_valid("tax_figures", ''{"hidden":true,"kind":"json","optional":true,"shape":{"kind":"record","of":{"kind":"json"}}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'obligation__ck__72bde5b0 refuses % existing row(s)', n; end if;
end $store$;
alter table "obligation" add constraint "obligation__ck__72bde5b0" check (("tax_figures" is null or store_json_valid("tax_figures", '{"hidden":true,"kind":"json","optional":true,"shape":{"kind":"record","of":{"kind":"json"}}}'::jsonb) is true));

-- step create:constraint:obligation.obligation__ck__e5e24d31 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "obligation" where (("tax_inputs" is null or store_json_valid("tax_inputs", ''{"hidden":true,"kind":"json","optional":true,"shape":{"kind":"record","of":{"kind":"record","of":{"kind":"text"}}}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'obligation__ck__e5e24d31 refuses % existing row(s)', n; end if;
end $store$;
alter table "obligation" add constraint "obligation__ck__e5e24d31" check (("tax_inputs" is null or store_json_valid("tax_inputs", '{"hidden":true,"kind":"json","optional":true,"shape":{"kind":"record","of":{"kind":"record","of":{"kind":"text"}}}}'::jsonb) is true));

-- step replace:trigger:obligation.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "obligation" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"cases":["cases"],"due_on":["due_on"],"employee_id":["employee_id"],"employment_id":["employment_id"],"entity_id":["entity_id"],"evidence":["evidence"],"fulfilled_on":["fulfilled_on"],"occurrence_key":["occurrence_key"],"state":["state"],"tax_figures":["tax_figures"],"tax_inputs":["tax_inputs"],"title":["title"],"waiver_reason":["waiver_reason"]},"key":["id"],"locks":[{"constraint":"obligation__lock__0b5cd795","except":["tax_figures","tax_inputs"],"name":"fulfilled_task","sql":"(coalesce(t.\"state\" = ''FULFILLED''::text, false))"},{"constraint":"obligation__lock__5b17b510","except":["waiver_reason","state"],"name":"waived_task","sql":"(coalesce(t.\"state\" = ''WAIVED''::text, false))"}],"parents":[],"states":{"state":{"initial":"OPEN","states":{"FULFILLED":{"to":[]},"OPEN":{"to":["FULFILLED","WAIVED"]},"WAIVED":{"to":["OPEN"]}}}}}');

-- step replace:trigger:obligation.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "obligation" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"cases":["cases"],"due_on":["due_on"],"employee_id":["employee_id"],"employment_id":["employment_id"],"entity_id":["entity_id"],"evidence":["evidence"],"fulfilled_on":["fulfilled_on"],"occurrence_key":["occurrence_key"],"state":["state"],"tax_figures":["tax_figures"],"tax_inputs":["tax_inputs"],"title":["title"],"waiver_reason":["waiver_reason"]},"key":["id"],"locks":[{"constraint":"obligation__lock__0b5cd795","except":["tax_figures","tax_inputs"],"name":"fulfilled_task","sql":"(coalesce(t.\"state\" = ''FULFILLED''::text, false))"},{"constraint":"obligation__lock__5b17b510","except":["waiver_reason","state"],"name":"waived_task","sql":"(coalesce(t.\"state\" = ''WAIVED''::text, false))"}],"parents":[],"states":{"state":{"initial":"OPEN","states":{"FULFILLED":{"to":[]},"OPEN":{"to":["FULFILLED","WAIVED"]},"WAIVED":{"to":["OPEN"]}}}}}');

-- A law saved before its shape was strict. These two keys are what this template's own seed shipped and the shape now
-- refuses; a key a person added by hand is named by the next law edit's refusal, and one edit clears it.
-- A leave row's lookup.window "CALENDAR_YEAR" named no window the ledger counts by and meant the year, as no window does.
-- It is dropped; where an earlier change of the same law gave the row another window, it becomes null, which takes that
-- window away as the unknown value did.
update "jurisdiction_change" c
set "law" = jsonb_set(c."law", '{leave_catalog}', (
	select jsonb_object_agg(r.key,
		case
			when jsonb_typeof(r.value) <> 'object' or r.value #>> '{lookup,window}' is distinct from 'CALENDAR_YEAR' then r.value
			when exists (
				select 1 from "jurisdiction_change" e
				where e."jurisdiction_code" = c."jurisdiction_code"
					and (e."effective_from", e."id") < (c."effective_from", c."id")
					and jsonb_typeof(e."law" #> array['leave_catalog', r.key, 'lookup', 'window']) is not null
					and e."law" #>> array['leave_catalog', r.key, 'lookup', 'window'] is distinct from 'CALENDAR_YEAR'
			) then jsonb_set(r.value, '{lookup,window}', 'null'::jsonb)
			else r.value #- '{lookup,window}'
		end)
	from jsonb_each(c."law" -> 'leave_catalog') r))
where jsonb_typeof(c."law" -> 'leave_catalog') = 'object'
	and exists (
		select 1 from jsonb_each(c."law" -> 'leave_catalog') r
		where jsonb_typeof(r.value) = 'object' and r.value #>> '{lookup,window}' = 'CALENDAR_YEAR');

-- A registered rule's name was read by nothing: a rule is known by its code and its description.
update "jurisdiction_change" c
set "law" = jsonb_set(c."law", '{registered_rule}', (
	select jsonb_object_agg(r.key, case when jsonb_typeof(r.value) = 'object' then r.value - 'name' else r.value end)
	from jsonb_each(c."law" -> 'registered_rule') r))
where jsonb_typeof(c."law" -> 'registered_rule') = 'object'
	and exists (
		select 1 from jsonb_each(c."law" -> 'registered_rule') r
		where jsonb_typeof(r.value) = 'object' and r.value ? 'name');
