-- 0024_schema.sql: 32 step(s), from f53956c2b5017242a501d37821fc6923ba25e52c735db7eae6faa046d901c15b to d3e98a6d241a4bc1348d9ce410306792d4faa5ca11942aea2535447ed951c49c.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:column:employee_profile.true_as_of (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" add column "true_as_of" date;

-- step create:column:dependant.effective_range (additive)
-- operational risk: access-exclusive-lock
alter table "dependant" add column "effective_range" daterange;

-- step create:column:contract_terms.dock_undertime (additive)
-- operational risk: access-exclusive-lock
alter table "contract_terms" add column "dock_undertime" boolean;

-- step create:column:entity.true_as_of (additive)
-- operational risk: access-exclusive-lock
alter table "entity" add column "true_as_of" date default '2000-01-01'::date;

-- step create:column:pay_group.true_as_of (additive)
-- operational risk: access-exclusive-lock
alter table "pay_group" add column "true_as_of" date default '2000-01-01'::date;

-- step create:column:jurisdiction.true_as_of (additive)
-- operational risk: access-exclusive-lock
alter table "jurisdiction" add column "true_as_of" date default '2000-01-01'::date;

-- Every fact gets a day, and every month reads what it read before.
update "employee_profile" p
set "true_as_of" = (select min(lower(e."effective_range")) from "employment" e where e."employee_id" = p."id");

-- a family counted in every month of the person's employment, whatever a child's birthday; one of a person not hired yet
-- starts as a new row would
update "dependant" d
set "effective_range" = daterange(coalesce(p."true_as_of", greatest(d."born_on", '2000-01-01')), null)
from "employee_profile" p
where p."id" = d."employee_id";

-- docking was the person's: it is now a term of each of their stints, from its first terms
update "contract_terms" t
set "dock_undertime" = true
from "employment" e
join "employee_profile" p on p."id" = e."employee_id"
where t."employment_id" = e."id"
	and p."dock_undertime"
	and t."effective_from" = (select min(f."effective_from") from "contract_terms" f where f."employment_id" = e."id");

update "entity" e
set "time_zone" = j."timezone"
from "jurisdiction" j
where j."code" = e."settings_code" and e."time_zone" is null;

-- a weekly pattern counts from no day; a rotation without a first day gives no shift, and any day would give it one
do $$ begin
	if exists (select 1 from "shift_pattern" where "effective_range" is null and jsonb_typeof("pattern" -> 'cycle') = 'array')
	then raise exception 'a rotation has no first day: give it one, then migrate'; end if;
end $$;
update "shift_pattern" set "effective_range" = daterange('2000-01-01', null) where "effective_range" is null;

-- a run stops on a day whose terms name a pattern that does not hold on it: such a contract is named here instead
do $$ declare outside text; begin
	select string_agg(format('shift pattern %s does not hold on every day of contract %s from %s', p."code", coalesce(e."employee_number", e."id"::text), lower(used."days")), '; ')
	into outside
	from "contract_terms" t
	join "employment" e on e."id" = t."employment_id"
	join "shift_pattern" p on p."id" = t."shift_pattern_id"
	cross join lateral (
		select e."effective_range" * daterange(t."effective_from", (
			select min(n."effective_from") from "contract_terms" n
			where n."employment_id" = t."employment_id" and n."effective_from" > t."effective_from"
				and (n."shift_pattern_id" is not null or 'shift_pattern_id' = any(n."clears"))
		)) as "days"
	) used
	where not p."effective_range" @> used."days";
	if outside is not null then raise exception '%: change its dates or the contract, then migrate', outside; end if;
end $$;

-- a shift holds on every day that already uses it: a rostered one, and those of a pattern that names it
update "shift_definition" s
set "effective_range" = (
	select range_merge(range_agg(used."days"))
	from (
		select coalesce(s."effective_range", daterange('2000-01-01', null)) as "days"
		union all
		select daterange(r."work_date", r."work_date", '[]') from "roster_entry" r where r."shift_definition_id" = s."id"
		union all
		select p."effective_range" from "shift_pattern" p where strpos(p."pattern"::text, s."id"::text) > 0
	) used
);

-- step drop:constraint:dependant.dependant__ck__6cddf405 (additive)
-- operational risk: access-exclusive-lock
alter table "dependant" drop constraint if exists "dependant__ck__6cddf405";

-- step drop:notNull:employee_profile.dock_undertime (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" alter column "dock_undertime" drop not null;

-- step drop:default:employee_profile.dock_undertime (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" alter column "dock_undertime" drop default;

-- step drop:column:dependant.allocations (destructive)
-- accept: drop:column:dependant.allocations
-- operational risk: access-exclusive-lock
alter table "dependant" drop column if exists "allocations" cascade;

-- step drop:column:dependant.studying (destructive)
-- accept: drop:column:dependant.studying
-- operational risk: access-exclusive-lock
alter table "dependant" drop column if exists "studying" cascade;

-- step drop:column:employee_profile.dock_undertime (destructive)
-- accept: drop:column:employee_profile.dock_undertime
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop column if exists "dock_undertime" cascade;

-- step replace:history:schema:employee_profile (additive)
select fus_history_register('employee_profile','{"audit":true,"fields":{"address":{"kind":"text","optional":true},"bank":{"kind":"custom","of":"bank","optional":true},"birth_city":{"kind":"text","optional":true},"cumulative_service":{"default":false,"kind":"bool"},"date_of_birth":{"kind":"date","optional":true},"documents":{"accept":["application/pdf","image/*"],"kind":"file","many":true,"max":"20MiB","optional":true},"email":{"format":"email","kind":"text","optional":true},"face_consent_at":{"kind":"instant","optional":true},"face_embedding":{"dim":512,"kind":"vector","metric":"cosine","optional":true},"face_enrolled_at":{"kind":"instant","optional":true},"face_enrollment_status":{"default":"NONE","kind":"enum","values":["NONE","PENDING","APPROVED","SUSPENDED"]},"face_photo":{"accept":["image/jpeg","image/png"],"kind":"file","max":"5MiB","optional":true},"face_templates":{"kind":"json","optional":true,"shape":{"fields":{"model":{"kind":"text"},"vectors":{"fields":{"embedding":{"kind":"number","many":true},"quality":{"kind":"number"},"tag":{"kind":"text"}},"kind":"object","many":true}},"kind":"object"}},"gender":{"kind":"enum","optional":true,"values":["MALE","FEMALE"]},"identity_number":{"kind":"text","optional":true},"invitation_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_invitation"},"location":{"kind":"point","optional":true},"name":{"kind":"text"},"number":{"kind":"seq","pattern":"HR-{0000}"},"particulars_confirmed_on":{"kind":"date","optional":true},"phone":{"format":"phone","kind":"text","optional":true},"source_reference":{"kind":"text","optional":true},"true_as_of":{"kind":"date","optional":true},"user_id":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_user"}},"record_label":"record.name","search":{"semantic":{"dim":1536,"fields":["address"],"model":"default"},"text":["name","email","phone"]},"unique":[{"fields":["invitation_id"],"name":"invitation_id"},{"fields":["user_id"],"name":"user_id"}]}'::jsonb);

-- step replace:history:schema:dependant (additive)
select fus_history_register('dependant','{"audit":true,"fields":{"born_on":{"kind":"date","optional":true},"disabled":{"kind":"bool","optional":true},"effective_range":{"kind":"period","of":"date"},"employee_id":{"inverse":"dependants","kind":"ref","on_delete":"cascade","to":"employee_profile"},"expected_on":{"kind":"date","optional":true},"has_income":{"kind":"bool","optional":true},"name":{"kind":"text","optional":true},"relation":{"kind":"enum","values":["CHILD","SPOUSE","PARENT"]}},"record_label":"has(record.name) ? record.name : string(record.relation)"}'::jsonb);

-- step replace:history:schema:contract_terms (additive)
select fus_history_register('contract_terms','{"audit":true,"fields":{"allowances":{"kind":"json","optional":true,"shape":{"kind":"record","of":{"fields":{"amount":{"kind":"number","min":0}},"kind":"object"}}},"annual_leave_carry_limit_days":{"kind":"json","optional":true,"shape":{"kind":"number","min":0}},"clears":{"kind":"text","many":true,"optional":true},"department":{"kind":"text","optional":true},"dock_undertime":{"kind":"bool","optional":true},"effective_from":{"kind":"date"},"employee_borne_tax_items":{"kind":"text","many":true,"optional":true},"employer_bears_income_tax":{"kind":"bool","optional":true},"employment_id":{"inverse":"terms","kind":"ref","on_delete":"cascade","to":"employment"},"engagement":{"kind":"enum","optional":true,"values":["EMPLOYEE","PART_TIME","CONTRACTOR","INTERN","APPRENTICE","CONSULTANT","PAYEE"]},"job_title":{"kind":"text","optional":true},"normal_days_per_week":{"kind":"json","optional":true,"shape":{"kind":"number","max":7,"min":0}},"normal_hours_per_day":{"kind":"json","optional":true,"shape":{"kind":"number","min":0}},"normal_hours_per_week":{"kind":"json","optional":true,"shape":{"kind":"number","min":0}},"notice_period":{"fields":{"unit":{"kind":"enum","values":["DAYS","WEEKS","MONTHS"]},"value":{"kind":"number","min":0}},"kind":"object","optional":true},"pay_group_id":{"inverse":"contract_terms","kind":"ref","on_delete":"restrict","optional":true,"to":"pay_group"},"probation_period":{"kind":"period","of":"date","optional":true},"rate":{"kind":"json","optional":true,"shape":{"arms":{"DAILY":{"amount":{"kind":"number","min":0}},"HOURLY":{"amount":{"kind":"number","min":0}},"MONTHLY":{"amount":{"kind":"number","min":0}}},"by":"unit","kind":"union"}},"shift_pattern_id":{"kind":"ref","optional":true,"to":"shift_pattern"},"signed_contract_period":{"kind":"period","of":"date","optional":true},"signed_on":{"kind":"date","optional":true},"statutory_work_category":{"kind":"text","optional":true},"wage_payment_method":{"kind":"enum","optional":true,"values":["BANK","CASH","CHEQUE","DIGITAL"]},"work_classification":{"kind":"text","optional":true},"work_region":{"kind":"text","optional":true},"worksite":{"kind":"text","optional":true}},"record_label":"record.effective_from","unique":[{"fields":["employment_id","effective_from"],"name":"one_change"}]}'::jsonb);

-- step replace:history:schema:entity (additive)
select fus_history_register('entity','{"audit":true,"fields":{"bank":{"kind":"custom","of":"bank","optional":true},"code":{"kind":"text","optional":true},"confidential":{"default":false,"kind":"bool"},"late_notice_minutes":{"kind":"int","min":1,"optional":true},"late_notice_policies":{"kind":"enum","many":true,"optional":true,"values":["supervisor","manager","hr_controller","hr_manager","senior_management"]},"name":{"kind":"text"},"registered_address":{"kind":"text","optional":true},"representative_name":{"kind":"text","optional":true},"settings_code":{"kind":"text"},"source_reference":{"kind":"text","optional":true},"time_zone":{"format":"zone","kind":"text"},"true_as_of":{"default":"2000-01-01","kind":"date"}},"record_label":"record.name","search":{"text":["code","name"]},"unique":[{"fields":["code"],"name":"code"}]}'::jsonb);

-- step replace:history:schema:pay_group (additive)
select fus_history_register('pay_group','{"audit":true,"fields":{"entity_id":{"inverse":"pay_groups","kind":"ref","to":"entity"},"name":{"kind":"text"},"payment_schedule":{"default":{"business_day":"PREVIOUS","frequency":"MONTHLY","non_working_weekdays":[0,6],"pay_cutoff_day":1,"pay_days":[25],"short_month":"LAST_DAY"},"kind":"json","shape":{"arms":{"BIWEEKLY":{"anchor_date":{"kind":"date"},"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"short_month":{"kind":"enum","values":["LAST_DAY","REFUSE"]},"weekday":{"kind":"int","max":6,"min":0}},"DAILY":{"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"short_month":{"kind":"enum","values":["LAST_DAY","REFUSE"]}},"INTEGER_MONTHS":{"anchor_date":{"kind":"date"},"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"month_interval":{"kind":"int","max":12,"min":1},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"pay_cutoff_day":{"default":1,"kind":"int","max":28,"min":1},"pay_days":{"kind":"int","many":true,"max":31,"min":1,"min_items":1},"short_month":{"kind":"enum","values":["LAST_DAY","REFUSE"]}},"MONTHLY":{"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"pay_cutoff_day":{"default":1,"kind":"int","max":28,"min":1},"pay_days":{"kind":"int","many":true,"max":31,"min":1,"min_items":1},"short_month":{"kind":"enum","values":["LAST_DAY","REFUSE"]}},"SEMI_MONTHLY":{"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"pay_cutoff_day":{"default":1,"kind":"int","max":28,"min":1},"pay_days":{"kind":"int","many":true,"max":31,"min":1,"min_items":1},"short_month":{"kind":"enum","values":["LAST_DAY","REFUSE"]}},"TEN_DAY":{"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"pay_cutoff_day":{"default":1,"kind":"int","max":28,"min":1},"pay_days":{"kind":"int","many":true,"max":31,"min":1,"min_items":1},"short_month":{"kind":"enum","values":["LAST_DAY","REFUSE"]}},"WEEKLY":{"anchor_date":{"kind":"date"},"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"short_month":{"kind":"enum","values":["LAST_DAY","REFUSE"]},"weekday":{"kind":"int","max":6,"min":0}}},"by":"frequency","kind":"union"}},"true_as_of":{"default":"2000-01-01","kind":"date"}},"record_label":"record.name","search":{"text":["name"]},"unique":[{"fields":["entity_id","name"],"name":"entity_name"}]}'::jsonb);

-- step replace:history:schema:shift_pattern (additive)
select fus_history_register('shift_pattern','{"audit":true,"fields":{"code":{"kind":"text"},"effective_range":{"kind":"period","of":"date"},"entity_id":{"inverse":"shift_pattern","kind":"ref","to":"entity"},"name":{"kind":"text","optional":true},"pattern":{"fields":{"cycle":{"fields":{"shift_definition_id":{"kind":"ref","to":"shift_definition"}},"kind":"object","many":true,"optional":true},"days":{"fields":{"FRIDAY":{"kind":"ref","to":"shift_definition"},"MONDAY":{"kind":"ref","to":"shift_definition"},"SATURDAY":{"kind":"ref","to":"shift_definition"},"SUNDAY":{"kind":"ref","to":"shift_definition"},"THURSDAY":{"kind":"ref","to":"shift_definition"},"TUESDAY":{"kind":"ref","to":"shift_definition"},"WEDNESDAY":{"kind":"ref","to":"shift_definition"}},"kind":"object","optional":true},"week_start":{"default":"MONDAY","kind":"enum","values":["MONDAY","TUESDAY","WEDNESDAY","THURSDAY","FRIDAY","SATURDAY","SUNDAY"]}},"kind":"object"}},"record_label":"record.code","unique":[{"fields":["entity_id","code"],"name":"entity_code"}]}'::jsonb);

-- step replace:history:schema:shift_definition (additive)
select fus_history_register('shift_definition','{"audit":true,"fields":{"code":{"kind":"text"},"effective_range":{"kind":"period","of":"date"},"entity_id":{"inverse":"shift_definition","kind":"ref","to":"entity"},"name":{"kind":"text","optional":true},"variant":{"fields":{"breaks":{"fields":{"end_time":{"kind":"time"},"paid":{"kind":"bool"},"start_time":{"kind":"time"}},"kind":"object","many":true},"day_type":{"kind":"enum","values":["WORK","REST","OFF","ABS"]},"end_time":{"kind":"time","optional":true},"ends_next_day":{"kind":"bool"},"start_time":{"kind":"time","optional":true},"untimed_hours":{"kind":"number","min":0,"optional":true}},"kind":"object"}},"record_label":"record.code","unique":[{"fields":["entity_id","code"],"name":"entity_code"}]}'::jsonb);

-- step replace:history:schema:jurisdiction (additive)
select fus_history_register('jurisdiction','{"audit":true,"fields":{"code":{"kind":"text"},"currency":{"kind":"currency"},"name":{"kind":"text"},"tax_year_start_month":{"kind":"int","max":12,"min":1},"timezone":{"format":"zone","kind":"text"},"true_as_of":{"default":"2000-01-01","kind":"date"}},"record_label":"record.name","unique":[{"fields":["code"],"name":"code"}]}'::jsonb);

-- step create:notNull:dependant.effective_range (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "dependant" where "effective_range" is null' into n;
	if n > 0 then raise exception 'notNull:dependant.effective_range refuses % existing row(s)', n; end if;
end $store$;
alter table "dependant" alter column "effective_range" set not null;

-- step create:notNull:entity.true_as_of (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "entity" where "true_as_of" is null' into n;
	if n > 0 then raise exception 'notNull:entity.true_as_of refuses % existing row(s)', n; end if;
end $store$;
alter table "entity" alter column "true_as_of" set not null;

-- step create:notNull:entity.time_zone (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "entity" where "time_zone" is null' into n;
	if n > 0 then raise exception 'notNull:entity.time_zone refuses % existing row(s)', n; end if;
end $store$;
alter table "entity" alter column "time_zone" set not null;

-- step create:notNull:pay_group.true_as_of (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "pay_group" where "true_as_of" is null' into n;
	if n > 0 then raise exception 'notNull:pay_group.true_as_of refuses % existing row(s)', n; end if;
end $store$;
alter table "pay_group" alter column "true_as_of" set not null;

-- step create:notNull:shift_pattern.effective_range (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "shift_pattern" where "effective_range" is null' into n;
	if n > 0 then raise exception 'notNull:shift_pattern.effective_range refuses % existing row(s)', n; end if;
end $store$;
alter table "shift_pattern" alter column "effective_range" set not null;

-- step create:notNull:shift_definition.effective_range (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "shift_definition" where "effective_range" is null' into n;
	if n > 0 then raise exception 'notNull:shift_definition.effective_range refuses % existing row(s)', n; end if;
end $store$;
alter table "shift_definition" alter column "effective_range" set not null;

-- step create:notNull:jurisdiction.true_as_of (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "jurisdiction" where "true_as_of" is null' into n;
	if n > 0 then raise exception 'notNull:jurisdiction.true_as_of refuses % existing row(s)', n; end if;
end $store$;
alter table "jurisdiction" alter column "true_as_of" set not null;

-- step create:constraint:employee_profile.employee_profile__ck__df0bed05 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "employee_profile" where (isfinite("true_as_of")) is false' into n;
	if n > 0 then raise exception 'employee_profile__ck__df0bed05 refuses % existing row(s)', n; end if;
end $store$;
alter table "employee_profile" add constraint "employee_profile__ck__df0bed05" check (isfinite("true_as_of"));

-- step create:constraint:dependant.dependant__ck__b16c6b5e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "dependant" where (not isempty("effective_range") and not lower_inf("effective_range")) is false' into n;
	if n > 0 then raise exception 'dependant__ck__b16c6b5e refuses % existing row(s)', n; end if;
end $store$;
alter table "dependant" add constraint "dependant__ck__b16c6b5e" check (not isempty("effective_range") and not lower_inf("effective_range"));

-- step create:constraint:entity.entity__ck__df0bed05 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "entity" where (isfinite("true_as_of")) is false' into n;
	if n > 0 then raise exception 'entity__ck__df0bed05 refuses % existing row(s)', n; end if;
end $store$;
alter table "entity" add constraint "entity__ck__df0bed05" check (isfinite("true_as_of"));

-- step create:constraint:pay_group.pay_group__ck__df0bed05 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "pay_group" where (isfinite("true_as_of")) is false' into n;
	if n > 0 then raise exception 'pay_group__ck__df0bed05 refuses % existing row(s)', n; end if;
end $store$;
alter table "pay_group" add constraint "pay_group__ck__df0bed05" check (isfinite("true_as_of"));

-- step create:constraint:jurisdiction.jurisdiction__ck__df0bed05 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "jurisdiction" where (isfinite("true_as_of")) is false' into n;
	if n > 0 then raise exception 'jurisdiction__ck__df0bed05 refuses % existing row(s)', n; end if;
end $store$;
alter table "jurisdiction" add constraint "jurisdiction__ck__df0bed05" check (isfinite("true_as_of"));
