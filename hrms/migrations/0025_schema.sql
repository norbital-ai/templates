-- 0025_schema.sql: 9 step(s), from d3e98a6d241a4bc1348d9ce410306792d4faa5ca11942aea2535447ed951c49c to ec4afa6a40687343e774e12a714f61dc57fe23e951738209d83072ab069f9701.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:column:employee_balance.kept_from (additive)
-- operational risk: access-exclusive-lock
alter table "employee_balance" add column "kept_from" date;

-- step create:column:contract_terms.cumulative_service (additive)
-- operational risk: access-exclusive-lock
alter table "contract_terms" add column "cumulative_service" boolean;

-- a person's leave is counted here from the last day of the earliest leave year a rule gave days in, as the ledger has it;
-- from the day their balance opened, in the zone of the company they work for, where no such year ended before it. Of a
-- year that ended before that day only what was recorded in it carries, as the first sync had it
update "employee_balance" b
set "kept_from" = least((b."created_at" at time zone coalesce((
	select e."time_zone"
	from "employment" m
	join "entity" e on e."id" = m."entity_id"
	where m."employee_id" = b."employee_id"
	order by lower(m."effective_range") desc
	limit 1
), 'UTC'))::date, (
	select min(right(given."period", 10)::date
		+ case when given."period" like '%.M.%' then interval '1 month' else interval '1 year' end
		- interval '1 day')::date
	from (
		select l."period"
		from "ledger_entry" l
		where l."balance_id" = b."id"
			and l."account" = 'leave'
			and l."measure" = 'entitled'
			and l."source" like 'entitlement:%'
			and l."period" ~ '\.[YSM]\.\d{4}-\d{2}-\d{2}$'
		group by l."code", l."period"
		having sum(case l."operation" when 'ADD' then l."amount" else -l."amount" end) <> 0
	) given
));

-- how service counts was the person's: it is now a term of each of their stints, from its first terms
update "contract_terms" t
set "cumulative_service" = true
from "employment" e
join "employee_profile" p on p."id" = e."employee_id"
where t."employment_id" = e."id"
	and p."cumulative_service"
	and t."effective_from" = (select min(f."effective_from") from "contract_terms" f where f."employment_id" = e."id");

-- step drop:notNull:employee_profile.cumulative_service (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" alter column "cumulative_service" drop not null;

-- step drop:default:employee_profile.cumulative_service (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" alter column "cumulative_service" drop default;

-- step drop:column:employee_profile.cumulative_service (destructive)
-- accept: drop:column:employee_profile.cumulative_service
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop column if exists "cumulative_service" cascade;

-- step replace:history:schema:employee_profile (additive)
select fus_history_register('employee_profile','{"audit":true,"fields":{"address":{"kind":"text","optional":true},"bank":{"kind":"custom","of":"bank","optional":true},"birth_city":{"kind":"text","optional":true},"date_of_birth":{"kind":"date","optional":true},"documents":{"accept":["application/pdf","image/*"],"kind":"file","many":true,"max":"20MiB","optional":true},"email":{"format":"email","kind":"text","optional":true},"face_consent_at":{"kind":"instant","optional":true},"face_embedding":{"dim":512,"kind":"vector","metric":"cosine","optional":true},"face_enrolled_at":{"kind":"instant","optional":true},"face_enrollment_status":{"default":"NONE","kind":"enum","values":["NONE","PENDING","APPROVED","SUSPENDED"]},"face_photo":{"accept":["image/jpeg","image/png"],"kind":"file","max":"5MiB","optional":true},"face_templates":{"kind":"json","optional":true,"shape":{"fields":{"model":{"kind":"text"},"vectors":{"fields":{"embedding":{"kind":"number","many":true},"quality":{"kind":"number"},"tag":{"kind":"text"}},"kind":"object","many":true}},"kind":"object"}},"gender":{"kind":"enum","optional":true,"values":["MALE","FEMALE"]},"identity_number":{"kind":"text","optional":true},"invitation_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_invitation"},"location":{"kind":"point","optional":true},"name":{"kind":"text"},"number":{"kind":"seq","pattern":"HR-{0000}"},"particulars_confirmed_on":{"kind":"date","optional":true},"phone":{"format":"phone","kind":"text","optional":true},"source_reference":{"kind":"text","optional":true},"true_as_of":{"kind":"date","optional":true},"user_id":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_user"}},"record_label":"record.name","search":{"semantic":{"dim":1536,"fields":["address"],"model":"default"},"text":["name","email","phone"]},"unique":[{"fields":["invitation_id"],"name":"invitation_id"},{"fields":["user_id"],"name":"user_id"}]}'::jsonb);

-- step replace:history:schema:employee_balance (additive)
select fus_history_register('employee_balance','{"audit":true,"fields":{"account":{"default":{},"kind":"json","shape":{"kind":"record","of":{"kind":"record","of":{"kind":"json"}}}},"employee_id":{"kind":"ref","to":"employee_profile"},"kept_from":{"kind":"date","optional":true}},"record_label":"has(record.employee_id.name) ? record.employee_id.name : ''Balance''","unique":[{"fields":["employee_id"],"name":"one_balance"}]}'::jsonb);

-- step replace:history:schema:contract_terms (additive)
select fus_history_register('contract_terms','{"audit":true,"fields":{"allowances":{"kind":"json","optional":true,"shape":{"kind":"record","of":{"fields":{"amount":{"kind":"number","min":0}},"kind":"object"}}},"annual_leave_carry_limit_days":{"kind":"json","optional":true,"shape":{"kind":"number","min":0}},"clears":{"kind":"text","many":true,"optional":true},"cumulative_service":{"kind":"bool","optional":true},"department":{"kind":"text","optional":true},"dock_undertime":{"kind":"bool","optional":true},"effective_from":{"kind":"date"},"employee_borne_tax_items":{"kind":"text","many":true,"optional":true},"employer_bears_income_tax":{"kind":"bool","optional":true},"employment_id":{"inverse":"terms","kind":"ref","on_delete":"cascade","to":"employment"},"engagement":{"kind":"enum","optional":true,"values":["EMPLOYEE","PART_TIME","CONTRACTOR","INTERN","APPRENTICE","CONSULTANT","PAYEE"]},"job_title":{"kind":"text","optional":true},"normal_days_per_week":{"kind":"json","optional":true,"shape":{"kind":"number","max":7,"min":0}},"normal_hours_per_day":{"kind":"json","optional":true,"shape":{"kind":"number","min":0}},"normal_hours_per_week":{"kind":"json","optional":true,"shape":{"kind":"number","min":0}},"notice_period":{"fields":{"unit":{"kind":"enum","values":["DAYS","WEEKS","MONTHS"]},"value":{"kind":"number","min":0}},"kind":"object","optional":true},"pay_group_id":{"inverse":"contract_terms","kind":"ref","on_delete":"restrict","optional":true,"to":"pay_group"},"probation_period":{"kind":"period","of":"date","optional":true},"rate":{"kind":"json","optional":true,"shape":{"arms":{"DAILY":{"amount":{"kind":"number","min":0}},"HOURLY":{"amount":{"kind":"number","min":0}},"MONTHLY":{"amount":{"kind":"number","min":0}}},"by":"unit","kind":"union"}},"shift_pattern_id":{"kind":"ref","optional":true,"to":"shift_pattern"},"signed_contract_period":{"kind":"period","of":"date","optional":true},"signed_on":{"kind":"date","optional":true},"statutory_work_category":{"kind":"text","optional":true},"wage_payment_method":{"kind":"enum","optional":true,"values":["BANK","CASH","CHEQUE","DIGITAL"]},"work_classification":{"kind":"text","optional":true},"work_region":{"kind":"text","optional":true},"worksite":{"kind":"text","optional":true}},"record_label":"record.effective_from","unique":[{"fields":["employment_id","effective_from"],"name":"one_change"}]}'::jsonb);

-- step create:constraint:employee_balance.employee_balance__ck__29d82bf2 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "employee_balance" where (isfinite("kept_from")) is false' into n;
	if n > 0 then raise exception 'employee_balance__ck__29d82bf2 refuses % existing row(s)', n; end if;
end $store$;
alter table "employee_balance" add constraint "employee_balance__ck__29d82bf2" check (isfinite("kept_from"));
