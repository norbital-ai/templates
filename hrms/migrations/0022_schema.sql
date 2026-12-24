-- 0022_schema.sql: 14 step(s), from 50d35d39032ee82d0a6625b51c92beca20131cb90a6463d71491ff26402a9bb9 to 695743cfb440c5296728fe52c5376ed692e112fd96ce5b985b339bfb6e48d84c.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:employment.employment__ck__4130a6e7 (additive)
-- operational risk: access-exclusive-lock
alter table "employment" drop constraint if exists "employment__ck__4130a6e7";

-- step drop:constraint:employment.employment__ck__ca8464ef (additive)
-- operational risk: access-exclusive-lock
alter table "employment" drop constraint if exists "employment__ck__ca8464ef";

-- step create:column:employment.ending (additive)
-- operational risk: access-exclusive-lock
alter table "employment" add column "ending" jsonb;

-- How each ended stint ended, by the rule that priced it until now: after `ending` is added, before the four loose
-- columns go.
with told as (
	-- what the law was told of the person on the stint's last day: its dated parameter rows folded oldest first, a
	-- row's clears before what it sets
	select s.id,
		(select jsonb_object_agg(f.name, f.value order by f.effective_from, f.cleared desc)
			from (
				select p."effective_from", kv.key as name, kv.value, false as cleared
					from "statutory_parameters" p, jsonb_each(coalesce(p."parameters", '{}'::jsonb)) kv
					where p."employment_id" = s.id and p."effective_from" < upper(s."effective_range")
				union all
				select p."effective_from", c.name, 'null'::jsonb, true
					from "statutory_parameters" p, unnest(coalesce(p."clears", '{}'::text[])) c(name)
					where p."employment_id" = s.id and p."effective_from" < upper(s."effective_range")
			) f) as parameters
	from "employment" s
	where not upper_inf(s."effective_range")
), read as (
	select s.id, e."settings_code" as law, s."exit_ground", s."encash_leave", s."final_pay_due_on", s."reason",
		-- the stint of the same person under the same law that starts the day after this one's last day: it continued
		-- this one, whoever keyed it
		(select n.id from "employment" n join "entity" ne on ne.id = n."entity_id"
			where n."employee_id" = s."employee_id" and lower(n."effective_range") = upper(s."effective_range")
				and ne."settings_code" = e."settings_code") as next_id,
		-- a stint someone came back from under the same law was no exit until now, so it settled no leave: what was left
		-- went on with them, and the record says so
		exists (select 1 from "employment" n join "entity" ne on ne.id = n."entity_id"
			where n."employee_id" = s."employee_id" and lower(n."effective_range") >= upper(s."effective_range")
				and ne."settings_code" = e."settings_code") as came_back,
		-- the ground the law's own parameter held, in the stint's words; a misconduct one is the stint's to say
		case t.parameters ->> 'exit_ground'
			when 'CONTRACT_END' then 'END_OF_CONTRACT'
			when 'REDUNDANCY' then 'RETRENCHMENT'
			when 'DISMISSAL_FOR_CAUSE' then 'DISMISSAL'
			when 'MISCONDUCT_DISMISSAL' then null
			else t.parameters ->> 'exit_ground'
		end as told_ground
	from "employment" s
	join "entity" e on e.id = s."entity_id"
	join told t on t.id = s.id
)
update "employment" s set "ending" = case
		when r.next_id is not null then jsonb_build_object('kind', 'transfer', 'to', r.next_id)
		-- an exit, on the ground that priced it. Indonesia's and Thailand's formulas read only the law's parameter, so it
		-- comes first there (a stint's own misconduct ground stays: it withheld the leave); everywhere else the stint's
		-- own ground did, and the parameter stood in where the stint held none. None anywhere: it was not asked then.
		else jsonb_strip_nulls(jsonb_build_object('kind', 'exit',
			'ground', coalesce(
				case when r.law in ('ID', 'TH') and r."exit_ground" is distinct from 'MISCONDUCT_DISMISSAL' then r.told_ground end,
				r."exit_ground", r.told_ground),
			'encash_leave', r."encash_leave" and not r.came_back, 'final_pay_due_on', to_char(r."final_pay_due_on", 'YYYY-MM-DD'),
			'reason', r."reason"))
	end
from read r
where r.id = s.id;

-- Malaysia's `misconduct_dismissal` (and its duplicate ground parameter) and Singapore's `dismissed_for_misconduct` go:
-- the stint's ground says it. An exit one of them marks as a dismissal for misconduct while the stint's own ground
-- says otherwise, or nothing, contradicts itself: either reading moves money already paid, so a person corrects the
-- stint or the parameter, and the migration runs again. Malaysia's ground parameter was read only where the stint held
-- no ground, so it is a mark only there.
-- check: exits_marked_misconduct_by_the_law_but_not_by_the_stint
select s."id", e."settings_code" as law, upper(s."effective_range") - 1 as last_day,
		s."exit_ground" as stint_ground, m.name as marked_by, p."effective_from" as marked_from
	from "employment" s
	join "entity" e on e.id = s."entity_id"
	join (values ('MY', 'misconduct_dismissal'), ('MY', 'exit_ground'), ('SG', 'dismissed_for_misconduct')) m(law, name)
		on m.law = e."settings_code"
	-- the row that last set or cleared the mark by the last day
	join lateral (
		select q."effective_from", q."parameters" -> m.name as value
			from "statutory_parameters" q
			where q."employment_id" = s.id and q."effective_from" < upper(s."effective_range")
				and (q."parameters" ? m.name or m.name = any(q."clears"))
			order by q."effective_from" desc limit 1
	) p on p.value in ('true'::jsonb, '"MISCONDUCT_DISMISSAL"'::jsonb)
	where s."ending" ->> 'kind' = 'exit' and s."exit_ground" is distinct from 'MISCONDUCT_DISMISSAL'
		and (m.name <> 'exit_ground' or s."exit_ground" is null);

-- step drop:notNull:employment.encash_leave (additive)
-- operational risk: access-exclusive-lock
alter table "employment" alter column "encash_leave" drop not null;

-- step drop:default:employment.encash_leave (additive)
-- operational risk: access-exclusive-lock
alter table "employment" alter column "encash_leave" drop default;

-- step drop:column:employment.encash_leave (destructive)
-- accept: drop:column:employment.encash_leave
-- operational risk: access-exclusive-lock
alter table "employment" drop column if exists "encash_leave" cascade;

-- step drop:column:employment.exit_ground (destructive)
-- accept: drop:column:employment.exit_ground
-- operational risk: access-exclusive-lock
alter table "employment" drop column if exists "exit_ground" cascade;

-- step drop:column:employment.final_pay_due_on (destructive)
-- accept: drop:column:employment.final_pay_due_on
-- operational risk: access-exclusive-lock
alter table "employment" drop column if exists "final_pay_due_on" cascade;

-- step drop:column:employment.reason (destructive)
-- accept: drop:column:employment.reason
-- operational risk: access-exclusive-lock
alter table "employment" drop column if exists "reason" cascade;

-- step replace:history:schema:employment (additive)
select fus_history_register('employment','{"audit":true,"fields":{"effective_range":{"kind":"period","of":"date"},"employee_id":{"inverse":"employment","kind":"ref","to":"employee_profile"},"employee_number":{"kind":"text"},"ending":{"kind":"json","optional":true,"shape":{"arms":{"exit":{"encash_leave":{"default":true,"kind":"bool"},"final_pay_due_on":{"kind":"date","optional":true},"ground":{"kind":"enum","optional":true,"values":["RETRENCHMENT","RETIREMENT","RESIGNATION","DISMISSAL","MISCONDUCT_DISMISSAL","END_OF_CONTRACT","MUTUAL","DEATH","UNILATERAL","BREACH_BY_EMPLOYER"]},"loans_to":{"kind":"ref","optional":true,"to":"employment"},"reason":{"kind":"text","optional":true}},"transfer":{"to":{"kind":"ref","to":"employment"}}},"by":"kind","kind":"union"}},"entity_id":{"inverse":"employment","kind":"ref","to":"entity"},"events":{"fields":{"allocated_days":{"kind":"int","optional":true},"ended_on":{"kind":"date","optional":true},"kind":{"kind":"text"},"on":{"kind":"date"},"opened_on":{"kind":"date","optional":true}},"kind":"object","many":true,"optional":true},"service_started_on":{"kind":"date","optional":true}},"no_overlap":[{"key":["employee_id"],"name":"stints","period":"effective_range"}],"record_label":"(has(record.employee_id.name) ? record.employee_id.name + '' · '' : '''') + record.employee_number + '' · '' + string(record.effective_range.from)","search":{"text":["employee_number","employee_id"]}}'::jsonb);

-- step replace:history:schema:roster_entry (additive)
select fus_history_register('roster_entry','{"audit":true,"fields":{"actual_worked_intervals":{"fields":{"break_minutes":{"kind":"number","min":0,"optional":true},"breaks":{"fields":{"end":{"kind":"instant"},"start":{"kind":"instant"}},"kind":"object","many":true,"optional":true},"end":{"kind":"instant","optional":true},"start":{"kind":"instant"}},"kind":"object","many":true,"optional":true},"consent":{"kind":"json","optional":true,"shape":{"fields":{"night_work":{"kind":"bool"},"overtime":{"kind":"bool"},"reference":{"kind":"text"}},"kind":"object"}},"employment_id":{"inverse":"roster_entry","kind":"ref","to":"employment"},"findings":{"default":[],"kind":"json"},"open_clock":{"kind":"period","of":"date","optional":true},"overtime_as_time_off":{"default":false,"kind":"bool"},"planned_overtime_intervals":{"fields":{"break_minutes":{"kind":"number","min":0,"optional":true},"breaks":{"fields":{"end":{"kind":"instant"},"start":{"kind":"instant"}},"kind":"object","many":true,"optional":true},"end":{"kind":"instant"},"start":{"kind":"instant"}},"kind":"object","many":true,"optional":true},"shift_definition_id":{"kind":"ref","on_delete":"restrict","optional":true,"to":"shift_definition"},"work_date":{"kind":"date"}},"record_label":"(has(record.employment_id.employee_number) ? record.employment_id.employee_number + '' · '' : '''') + string(record.work_date)","unique":[{"fields":["employment_id","work_date"],"import_key":true,"name":"one_day"}]}'::jsonb);

-- step create:column:roster_entry.open_clock (additive)
-- operational risk: access-exclusive-lock
alter table "roster_entry" add column "open_clock" daterange;

-- A shift still open as this release lands keeps its person findable at the kiosk until it closes.
update "roster_entry" set "open_clock" = daterange("work_date", "work_date" + 1, '[]')
	where "work_date" >= current_date - 1 and exists (
		select 1 from jsonb_array_elements("actual_worked_intervals") i where i ->> 'start' is not null and i ->> 'end' is null);

-- step create:constraint:employment.employment__ck__dd3e1a9c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "employment" where (("ending" is null or store_json_valid("ending", ''{"kind":"json","optional":true,"shape":{"arms":{"exit":{"encash_leave":{"default":true,"kind":"bool"},"final_pay_due_on":{"kind":"date","optional":true},"ground":{"kind":"enum","optional":true,"values":["RETRENCHMENT","RETIREMENT","RESIGNATION","DISMISSAL","MISCONDUCT_DISMISSAL","END_OF_CONTRACT","MUTUAL","DEATH","UNILATERAL","BREACH_BY_EMPLOYER"]},"loans_to":{"kind":"ref","optional":true,"to":"employment"},"reason":{"kind":"text","optional":true}},"transfer":{"to":{"kind":"ref","to":"employment"}}},"by":"kind","kind":"union"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'employment__ck__dd3e1a9c refuses % existing row(s)', n; end if;
end $store$;
alter table "employment" add constraint "employment__ck__dd3e1a9c" check (("ending" is null or store_json_valid("ending", '{"kind":"json","optional":true,"shape":{"arms":{"exit":{"encash_leave":{"default":true,"kind":"bool"},"final_pay_due_on":{"kind":"date","optional":true},"ground":{"kind":"enum","optional":true,"values":["RETRENCHMENT","RETIREMENT","RESIGNATION","DISMISSAL","MISCONDUCT_DISMISSAL","END_OF_CONTRACT","MUTUAL","DEATH","UNILATERAL","BREACH_BY_EMPLOYER"]},"loans_to":{"kind":"ref","optional":true,"to":"employment"},"reason":{"kind":"text","optional":true}},"transfer":{"to":{"kind":"ref","to":"employment"}}},"by":"kind","kind":"union"}}'::jsonb) is true));

-- step create:constraint:roster_entry.roster_entry__ck__84f738b0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "roster_entry" where (not isempty("open_clock") and not lower_inf("open_clock")) is false' into n;
	if n > 0 then raise exception 'roster_entry__ck__84f738b0 refuses % existing row(s)', n; end if;
end $store$;
alter table "roster_entry" add constraint "roster_entry__ck__84f738b0" check (not isempty("open_clock") and not lower_inf("open_clock"));
