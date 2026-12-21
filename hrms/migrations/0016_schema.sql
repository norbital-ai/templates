-- step runtime:functions (backfill)
create or replace function store_row_rules() returns trigger language plpgsql as $store_rules$
declare
	rules jsonb := tg_argv[0]::jsonb;
	context jsonb := nullif(current_setting('store.write', true), '')::jsonb;
	mode text := coalesce(context->>'mode', 'write');
	before_row jsonb;
	after_row jsonb;
	state_name text;
	state_spec jsonb;
	state_rule jsonb;
	column_name text;
	trusted boolean;
	stamp_name text;
	stamps jsonb := '{}'::jsonb;
	at_time timestamptz;
begin
	if mode not in ('write', 'seed', 'restore', 'maintain') or
		(context is not null and jsonb_typeof(context) <> 'object') then
		raise exception 'invalid native write context' using errcode = '22023';
	end if;
	if mode = 'maintain' and tg_op = 'UPDATE' then return new; end if;
	-- a restore trusts only the rows it restores (`rows`: '<table>/<id>'); the statement's other rows keep their rules
	trusted := mode = 'seed';
	if mode = 'restore' then
		trusted := coalesce(context->'rows' ? (tg_table_name || '/' || (coalesce(to_jsonb(new), to_jsonb(old))->>'id')), false);
	end if;
	-- whole-row JSON only where a key or state is compared: a plain insert or delete reads none
	if tg_op = 'UPDATE' or (tg_op = 'INSERT' and rules->'states' <> '{}'::jsonb) then
		if tg_op = 'UPDATE' then before_row := to_jsonb(old); end if;
		after_row := to_jsonb(new);
	end if;
	if tg_op = 'UPDATE' then
		for column_name in select jsonb_array_elements_text(rules->'key') loop
			if before_row->column_name is distinct from after_row->column_name then
				raise exception 'the primary key of % is immutable', tg_table_name
					using errcode = '23514', column = column_name;
			end if;
		end loop;
	end if;
	if not trusted and tg_op <> 'DELETE' then
		at_time := coalesce((context->>'at')::timestamptz, clock_timestamp());
		for state_name, state_spec in select key, value from jsonb_each(rules->'states') loop
			if tg_op = 'INSERT' or before_row->state_name is distinct from after_row->state_name then
				stamp_name := state_spec->'states'->(after_row->>state_name)->>'stamp';
				if stamp_name is not null then
					after_row := jsonb_set(after_row, array[stamp_name], to_jsonb(at_time), true);
					stamps := stamps || jsonb_build_object(stamp_name, to_jsonb(at_time));
				end if;
			end if;
		end loop;
		-- only the stamp columns: a whole-row round trip would turn a stored JSON null into SQL NULL
		if stamps <> '{}'::jsonb then new := jsonb_populate_record(new, stamps); end if;
	end if;
	if not trusted then
		for state_name, state_spec in select key, value from jsonb_each(rules->'states') loop
			if tg_op = 'INSERT' and after_row->>state_name is distinct from state_spec->>'initial' then
				raise exception 'a new % row starts with % = %', tg_table_name, state_name, state_spec->>'initial'
					using errcode = '23514', column = state_name;
			elsif tg_op = 'UPDATE' then
				state_rule := state_spec->'states'->(before_row->>state_name);
				if before_row->state_name is distinct from after_row->state_name and
					not coalesce(state_rule->'to' ? (after_row->>state_name), false) then
					raise exception '% cannot move from % to %', state_name, before_row->>state_name, after_row->>state_name
						using errcode = '23514', column = state_name;
				end if;
			end if;
		end loop;
	end if;
	if coalesce((rules->>'audit')::boolean, false) and tg_op <> 'DELETE' then
		at_time := coalesce((context->>'at')::timestamptz, clock_timestamp());
		if tg_op = 'INSERT' then
			if new.revision < 1 or (not trusted and new.revision <> 1) then
				raise exception 'a new % row starts at revision 1', tg_table_name using errcode = '23514', column = 'revision';
			end if;
			if context is not null then
				new.created_at := at_time;
				new.created_by := context->>'actor';
			end if;
			new.updated_at := new.created_at;
			new.updated_by := new.created_by;
		else
			if new.created_at is distinct from old.created_at or new.created_by is distinct from old.created_by then
				raise exception 'creation metadata is immutable' using errcode = '23514', column = 'created_at';
			end if;
			if new.revision is null or new.revision not in (old.revision, old.revision + 1) then
				raise exception 'revision must advance by one' using errcode = '23514', column = 'revision';
			end if;
			if context is not null then new.updated_by := context->>'actor';
			elsif new.revision = old.revision then new.updated_by := null;
			end if;
			new.revision := old.revision + 1;
			new.updated_at := at_time;
		end if;
	end if;
	if tg_op = 'DELETE' then return old; end if;
	return new;
end;
$store_rules$;
create or replace function store_statement_rules() returns trigger language plpgsql as $store_rules$
declare
	rules jsonb := tg_argv[0]::jsonb;
	context jsonb := nullif(current_setting('store.write', true), '')::jsonb;
	pairs text;
	locked_rule jsonb;
	before_row jsonb;
	after_row jsonb;
	state_name text;
	state_spec jsonb;
	stamp_name text;
	stamped jsonb;
	anonymised jsonb;
	field_name text;
	columns jsonb;
	column_name text;
	parent jsonb;
	ids text;
	locked boolean;
	trusted jsonb := case when context->>'mode' = 'restore' then coalesce(context->'rows', '[]'::jsonb) else '[]'::jsonb end;
begin
	if coalesce(context->>'mode', 'write') in ('seed', 'maintain') then return null; end if;
	if tg_op <> 'INSERT' then
		select string_agg(format('o.%I = n.%I', k, k), ' and ') into pairs from jsonb_array_elements_text(rules->'key') k;
		for locked_rule in select value from jsonb_array_elements(rules->'locks') loop
			for before_row, after_row in execute format(
				'select to_jsonb(o), %s from store_old o %s cross join lateral jsonb_populate_record(null::%I.%I, to_jsonb(o)) t where coalesce((%s), false) and not $1 ? (%L || ''/'' || (to_jsonb(o)->>''id''))',
				case when tg_op = 'UPDATE' then 'to_jsonb(n)' else 'null::jsonb' end,
				case when tg_op = 'UPDATE' then 'join store_new n on ' || pairs else '' end,
				tg_table_schema, tg_table_name, locked_rule->>'sql', tg_table_name) using trusted
			loop
				if tg_op = 'DELETE' then
					raise exception 'record is locked by %', locked_rule->>'name' using errcode = '23514', column = 'id', constraint = locked_rule->>'constraint';
				end if;
				stamped := '[]'::jsonb;
				for state_name, state_spec in select key, value from jsonb_each(rules->'states') loop
					stamp_name := state_spec->'states'->(after_row->>state_name)->>'stamp';
					if before_row->state_name is distinct from after_row->state_name and stamp_name is not null then
						stamped := stamped || jsonb_build_array(stamp_name);
					end if;
				end loop;
				anonymised := null;
				for field_name, columns in select key, value from jsonb_each(rules->'fields') loop
					if locked_rule->'except' ? field_name or stamped ? field_name then continue; end if;
					for column_name in select jsonb_array_elements_text(columns) loop
						if before_row->column_name is distinct from after_row->column_name then
							if anonymised is null then
								anonymised := '[]'::jsonb;
								if to_regprocedure(format('%I.%I(text,text)', tg_table_schema, 'store_anonymise_fields')) is not null then
									execute format('select %I.%I($1,$2)', tg_table_schema, 'store_anonymise_fields')
										into anonymised using tg_table_name, after_row->>'id';
								end if;
							end if;
							exit when anonymised ? field_name;
							raise exception '% is locked by %', field_name, locked_rule->>'name'
								using errcode = '23514', column = field_name, constraint = locked_rule->>'constraint';
						end if;
					end loop;
				end loop;
			end loop;
		end loop;
	end if;
	for parent in select value from jsonb_array_elements(rules->'parents') loop
		ids := format('select v::%s from (%s) s where v is not null', parent->>'type', concat_ws(' union ',
			case when tg_op <> 'INSERT' then format('select %I::text v from store_old r where not $1 ? (%L || ''/'' || (to_jsonb(r)->>''id''))', parent->>'column', tg_table_name) end,
			case when tg_op <> 'DELETE' then format('select %I::text v from store_new r where not $1 ? (%L || ''/'' || (to_jsonb(r)->>''id''))', parent->>'column', tg_table_name) end));
		execute format('select 1 from %I.%I p where p.%I in (%s) order by p.%I for share',
			tg_table_schema, parent->>'table', parent->>'key', ids, parent->>'key') using trusted;
		for locked_rule in select value from jsonb_array_elements(parent->'locks') loop
			execute format('select exists(select 1 from %I.%I p cross join lateral jsonb_populate_record(null::%I.%I, to_jsonb(p)) t where p.%I in (%s) and coalesce((%s), false))',
				tg_table_schema, parent->>'table', tg_table_schema, parent->>'table', parent->>'key', ids, locked_rule->>'sql')
				into locked using trusted;
			if locked then
				raise exception 'relation % is locked by %', parent->>'relation', locked_rule->>'name'
					using errcode = '23514', column = parent->>'column', constraint = locked_rule->>'constraint';
			end if;
		end loop;
	end loop;
	return null;
end;
$store_rules$;
create or replace function "fus_record_label_employee_balance_df67665a"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL)) #>> '{}') END)::boolean IS TRUE THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb('Balance'::text) ELSE 'null'::jsonb END) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "employee_profile" x WHERE x."id" = label_inputs."employee_id") AS r0 FROM (SELECT $1 AS "employee_id") label_inputs) label_row OFFSET 0) label_value); end $record_label$;
create or replace function "fus_record_label_employee_balance_df67665a_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_employee_balance_df67665a"(new."employee_id"); return new; end $store_label$;
create or replace function store_label_follow() returns trigger language plpgsql as $store_label$
declare
	spec jsonb := tg_argv[0]::jsonb;
	kept text := current_setting('store.write', true);
begin
	perform set_config('store.write', '{"mode": "maintain"}', true);
	if tg_level = 'STATEMENT' then
		execute format('update %I m set fus_record_label = %s where m.%I in (select n.%I from store_new n)',
			spec->>'table', spec->>'set', spec->>'fk', spec->>'key');
	else
		execute format('update %I m set fus_record_label = %s where m.%I = ($1).%I', spec->>'table', spec->>'set', spec->>'fk', spec->>'key')
			using new;
	end if;
	perform set_config('store.write', coalesce(kept, ''), true);
	return null;
end;
$store_label$;
create or replace function "fus_record_label_employment_c1e153e8"(daterange, uuid, text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS left_value, coalesce((label_row.j #> ARRAY['employee_number']), 'null'::jsonb) AS right_value OFFSET 0) label_1) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_2) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['effective_range', 'from']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_3) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('employee_number', to_jsonb("employee_number"), 'effective_range', (CASE WHEN "effective_range" IS NOT NULL THEN jsonb_build_object('from', lower("effective_range")::text, 'to', CASE WHEN NOT upper_inf("effective_range") THEN (upper("effective_range") - 1)::text END) END)) AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "employee_profile" x WHERE x."id" = label_inputs."employee_id") AS r0 FROM (SELECT $1 AS "effective_range", $2 AS "employee_id", $3 AS "employee_number") label_inputs) label_row OFFSET 0) label_value); end $record_label$;
create or replace function "fus_record_label_employment_c1e153e8_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_employment_c1e153e8"(new."effective_range", new."employee_id", new."employee_number"); return new; end $store_label$;
create or replace function "fus_record_label_adhoc_catalog_entry_e531e885"(text, uuid, numeric) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['employee_number']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['catalog_code']), 'null'::jsonb) AS right_value OFFSET 0) label_1) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_2) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['quantity']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_3) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('catalog_code', to_jsonb("catalog_code"), 'quantity', to_jsonb(("quantity")::text)) AS j, (SELECT jsonb_build_object('employee_number', to_jsonb(x."employee_number")) FROM "employment" x WHERE x."id" = label_inputs."employment_id") AS r0 FROM (SELECT $1 AS "catalog_code", $2 AS "employment_id", $3 AS "quantity") label_inputs) label_row OFFSET 0) label_value); end $record_label$;
create or replace function "fus_record_label_adhoc_catalog_entry_e531e885_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_adhoc_catalog_entry_e531e885"(new."catalog_code", new."employment_id", new."quantity"); return new; end $store_label$;
create or replace function "fus_record_label_claim_catalog_entry_7b9dcd72"(text, uuid, numeric, text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_5.left_value) = 'string' AND jsonb_typeof(label_5.right_value) = 'string' THEN to_jsonb((label_5.left_value #>> '{}') || (label_5.right_value #>> '{}')) WHEN jsonb_typeof(label_5.left_value) = 'array' AND jsonb_typeof(label_5.right_value) = 'array' THEN label_5.left_value || label_5.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_5.left_value) = 'number' THEN (label_5.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_5.right_value) = 'number' THEN (label_5.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['employee_number']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['catalog_code']), 'null'::jsonb) AS right_value OFFSET 0) label_1) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_2) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['quantity']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_3) AS left_value, (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['unit']), 'null'::jsonb) = to_jsonb('MONEY'::text)))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['unit']), 'null'::jsonb) = to_jsonb('MONEY'::text))) #>> '{}') END)::boolean IS TRUE THEN to_jsonb(''::text) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['unit']), 'null'::jsonb) = to_jsonb('MONEY'::text)))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['unit']), 'null'::jsonb) = to_jsonb('MONEY'::text))) #>> '{}') END)::boolean IS FALSE THEN (SELECT CASE WHEN jsonb_typeof(label_4.left_value) = 'string' AND jsonb_typeof(label_4.right_value) = 'string' THEN to_jsonb((label_4.left_value #>> '{}') || (label_4.right_value #>> '{}')) WHEN jsonb_typeof(label_4.left_value) = 'array' AND jsonb_typeof(label_4.right_value) = 'array' THEN label_4.left_value || label_4.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_4.left_value) = 'number' THEN (label_4.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_4.right_value) = 'number' THEN (label_4.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb(' '::text) AS left_value, coalesce((label_row.j #> ARRAY['unit']), 'null'::jsonb) AS right_value OFFSET 0) label_4) ELSE 'null'::jsonb END) AS right_value OFFSET 0) label_5) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('catalog_code', to_jsonb("catalog_code"), 'quantity', to_jsonb(("quantity")::text), 'unit', to_jsonb("unit")) AS j, (SELECT jsonb_build_object('employee_number', to_jsonb(x."employee_number")) FROM "employment" x WHERE x."id" = label_inputs."employment_id") AS r0 FROM (SELECT $1 AS "catalog_code", $2 AS "employment_id", $3 AS "quantity", $4 AS "unit") label_inputs) label_row OFFSET 0) label_value); end $record_label$;
create or replace function "fus_record_label_claim_catalog_entry_7b9dcd72_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_claim_catalog_entry_7b9dcd72"(new."catalog_code", new."employment_id", new."quantity", new."unit"); return new; end $store_label$;
create or replace function "fus_record_label_leave_catalog_entry_6d164390"(text, uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['employee_number']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['catalog_code']), 'null'::jsonb) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('catalog_code', to_jsonb("catalog_code")) AS j, (SELECT jsonb_build_object('employee_number', to_jsonb(x."employee_number")) FROM "employment" x WHERE x."id" = label_inputs."employment_id") AS r0 FROM (SELECT $1 AS "catalog_code", $2 AS "employment_id") label_inputs) label_row OFFSET 0) label_value); end $record_label$;
create or replace function "fus_record_label_leave_catalog_entry_6d164390_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_leave_catalog_entry_6d164390"(new."catalog_code", new."employment_id"); return new; end $store_label$;
create or replace function "fus_record_label_loan_catalog_entry_6d164390"(text, uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['employee_number']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['catalog_code']), 'null'::jsonb) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('catalog_code', to_jsonb("catalog_code")) AS j, (SELECT jsonb_build_object('employee_number', to_jsonb(x."employee_number")) FROM "employment" x WHERE x."id" = label_inputs."employment_id") AS r0 FROM (SELECT $1 AS "catalog_code", $2 AS "employment_id") label_inputs) label_row OFFSET 0) label_value); end $record_label$;
create or replace function "fus_record_label_loan_catalog_entry_6d164390_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_loan_catalog_entry_6d164390"(new."catalog_code", new."employment_id"); return new; end $store_label$;
create or replace function "fus_record_label_loan_catalog_entry_rep_7732c9b5"(numeric, uuid, date) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['employee_number']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['amount']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_1) AS left_value, (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['paid_on']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['paid_on']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb(' · '::text) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['paid_on']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_2) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['paid_on']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['paid_on']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS right_value OFFSET 0) label_3) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('amount', to_jsonb(("amount")::text), 'paid_on', to_jsonb("paid_on"::text)) AS j, (SELECT jsonb_build_object('employee_number', to_jsonb(x."employee_number")) FROM "employment" x WHERE x."id" = label_inputs."employment_id") AS r0 FROM (SELECT $1 AS "amount", $2 AS "employment_id", $3 AS "paid_on") label_inputs) label_row OFFSET 0) label_value); end $record_label$;
create or replace function "fus_record_label_loan_catalog_entry_rep_7732c9b5_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_loan_catalog_entry_rep_7732c9b5"(new."amount", new."employment_id", new."paid_on"); return new; end $store_label$;
create or replace function "fus_record_label_pay_amendment_8b718ce0"(uuid, text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS left_value, coalesce((label_row.j #> ARRAY['period']), 'null'::jsonb) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('period', to_jsonb("period")) AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "employee_profile" x WHERE x."id" = label_inputs."employee_id") AS r0 FROM (SELECT $1 AS "employee_id", $2 AS "period") label_inputs) label_row OFFSET 0) label_value); end $record_label$;
create or replace function "fus_record_label_pay_amendment_8b718ce0_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_pay_amendment_8b718ce0"(new."employee_id", new."period"); return new; end $store_label$;
create or replace function "fus_record_label_payslip_ff8fa9ff"(uuid, text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS left_value, (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['period']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['period']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS TRUE THEN coalesce((label_row.j #> ARRAY['period']), 'null'::jsonb) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['period']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['period']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('period', to_jsonb("period")) AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "employee_profile" x WHERE x."id" = label_inputs."employee_id") AS r0 FROM (SELECT $1 AS "employee_id", $2 AS "period") label_inputs) label_row OFFSET 0) label_value); end $record_label$;
create or replace function "fus_record_label_payslip_ff8fa9ff_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_payslip_ff8fa9ff"(new."employee_id", new."period"); return new; end $store_label$;
create or replace function "fus_record_label_roster_entry_ab9433d0"(uuid, date) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['employee_number']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['employee_number']) IS NOT NULL)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['employee_number']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['employee_number']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['employee_number']) IS NOT NULL)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['work_date']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('work_date', to_jsonb("work_date"::text)) AS j, (SELECT jsonb_build_object('employee_number', to_jsonb(x."employee_number")) FROM "employment" x WHERE x."id" = label_inputs."employment_id") AS r0 FROM (SELECT $1 AS "employment_id", $2 AS "work_date") label_inputs) label_row OFFSET 0) label_value); end $record_label$;
create or replace function "fus_record_label_roster_entry_ab9433d0_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_roster_entry_ab9433d0"(new."employment_id", new."work_date"); return new; end $store_label$;
create or replace function fus_audit() returns trigger language plpgsql volatile as $fus_audit$
declare old_row jsonb; new_row jsonb; row_id text; revision_number int; operation text; reason text;
	schema_version text; schema_snapshot boolean := false; ref_edge jsonb; parent_live boolean; held_request uuid; changes jsonb;
begin
	-- the database's upkeep of a row's kept search columns is no revision; one that changes anything else is refused
	if nullif(current_setting('store.write', true), '')::jsonb->>'mode' = 'maintain' then
		if TG_OP <> 'UPDATE' or to_jsonb(NEW) - array['fus_search','fus_embedding','fus_record_label'] is distinct from to_jsonb(OLD) - array['fus_search','fus_embedding','fus_record_label'] then
			raise exception using errcode='22023', message='an upkeep of ' || TG_TABLE_NAME || ' writes only its kept search columns';
		end if;
		return null;
	end if;
	old_row := case when TG_OP='INSERT' then null else to_jsonb(OLD) end;
	new_row := case when TG_OP='DELETE' then null else to_jsonb(NEW) end;
	row_id := coalesce(new_row->>'id',old_row->>'id');
	operation := case TG_OP when 'INSERT' then 'create' when 'DELETE' then 'delete' else 'update' end;
	revision_number := case when TG_OP='DELETE' then (old_row->>'revision')::int + 1 else (new_row->>'revision')::int end;
	with images(j) as (values (old_row),(new_row)), touched(c,id) as (
		select TG_TABLE_NAME::text,j->>'id' from images
		union
		select edge->>1,j->>(edge->>0) from images cross join jsonb_array_elements(TG_ARGV[0]::jsonb) edge
	)
	select a.id into held_request from fus_approvals a
	where a.state in ('Pending','ChangesRequested') and exists (
		select 1 from jsonb_array_elements(a.records) AS entry(value) join touched t
		on t.c=entry.value->>'collection' and t.id=entry.value->>'id'
	) order by a.id limit 1 for update;
	if found then
		raise exception using errcode='BA001', message='under_approval ' || held_request::text || ' Under approval: raw writes cannot change this record or its owned children.';
	end if;
	-- An AFTER trigger is not nested inside the referential action that fired it (pg_trigger_depth is 1 for a
	-- cascaded row), so a row whose own referential parent is already gone was removed or unlinked by that action.
	reason := 'direct';
	if TG_OP <> 'INSERT' then
		for ref_edge in select value from jsonb_array_elements(coalesce(TG_ARGV[1],'[]')::jsonb) loop
			if old_row->>(ref_edge->>0) is not null then
				-- the parent by its key: the literal takes the key's own type
				execute format('select exists(select 1 from %I where id = %L)', ref_edge->>1, old_row->>(ref_edge->>0))
					into parent_live;
				if not parent_live then reason := 'cascade'; exit; end if;
			end if;
		end loop;
	end if;
	changes := case when operation='create' then new_row - array['fus_search','fus_embedding','fus_record_label']
		when operation='delete' then '{}'::jsonb else (
			select coalesce(jsonb_object_agg(k,v),'{}'::jsonb) from jsonb_each(new_row) entry(k,v)
			where k not in ('revision','updated_at','updated_by','fus_search','fus_embedding','fus_record_label') and old_row->k is distinct from v
		) end;
	if row_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
		select c.schema::text into schema_version from fus_history_current c join fus_history_schema s on s.id=c.schema
		where c.model=TG_TABLE_NAME and c.active and s.model=TG_TABLE_NAME;
		if schema_version is null then
			raise exception using errcode='BA001', message='schema History requires a registered schema version';
		end if;
		-- an update keeps a full image when its record's latest revision has another schema version: a version never comes
		-- back once replaced, so the latest alone tells, whatever the record's count
		if operation='update' and (select meta->>'schema' from fus_history where collection=TG_TABLE_NAME and record=row_id::uuid
			order by revision desc limit 1) is distinct from schema_version then
			changes := new_row - array['fus_search','fus_embedding','fus_record_label'];
			schema_snapshot := true;
		end if;
		insert into fus_history(collection,record,revision,at,actor,op,cause,changes,restored_from,request,operation,meta)
		values(TG_TABLE_NAME,row_id::uuid,revision_number,clock_timestamp(),'sql',operation,reason,changes,null,null,nullif(current_setting('fuselage.audit',true),''),
		jsonb_build_object('id',row_id,'revision',coalesce(new_row,old_row)->'revision','updated_at',coalesce(new_row,old_row)->'updated_at','updated_by',coalesce(new_row,old_row)->'updated_by','created_at',coalesce(new_row,old_row)->'created_at','created_by',coalesce(new_row,old_row)->'created_by','schema',schema_version,'full',schema_snapshot));
	end if;
	return null;
end;
$fus_audit$;

-- 0016_schema.sql: 4 step(s), from 6e395e0496d46ae38cc652f0562fdae7bd3b449d954fd7b7df8b95ec7fb704a4 to e4ea1fe13be00bf58b8112f186d32a837faf869807596825ec7901cb6600bbfe.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:sys_conversation (additive)
select fus_history_register('sys_conversation','{"fields":{"archived_at":{"kind":"instant","optional":true},"created_at":{"default":{"var":"now"},"kind":"instant"},"envoy":{"kind":"text","optional":true},"inputs":{"default":[],"kind":"json"},"integration":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_integration"},"kind":{"kind":"enum","optional":true,"values":["dm","group","email","task"]},"lease_turn":{"kind":"text","optional":true},"lease_until":{"kind":"instant","optional":true},"model":{"default":"default","kind":"text"},"outputs":{"default":[],"kind":"json"},"owner":{"kind":"text","optional":true},"parent":{"kind":"text","optional":true},"participants":{"kind":"json","optional":true},"plan":{"kind":"json","optional":true},"restart_at":{"kind":"text","optional":true},"restart_from":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"run":{"kind":"text","optional":true},"status":{"default":"idle","kind":"enum","values":["idle","running","stopped"]},"thread":{"kind":"text","optional":true},"title":{"kind":"text","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"indexes":[{"on":["owner","updated_at","id"],"where":{"archived_at":{"is_null":true},"envoy":{"is_null":true},"integration":{"is_null":true},"parent":{"is_null":true},"run":{"is_null":true}}},{"on":["parent"],"where":{"status":{"eq":"running"}}}],"key":"text","record_label":"record.title"}'::jsonb);

-- step create:index:sys_conversation.sys_conversation__ix__01cfec49 (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_conversation__ix__01cfec49" on "sys_conversation" ("parent") where ("status" = 'running'::text);

-- step create:index:sys_outbox.sys_outbox__ix__d8ba1362 (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_outbox__ix__d8ba1362" on "sys_outbox" ("sync", "record") where ("status" in ('failed'::text, 'dead'::text, 'skipped'::text));

-- step create:index:sys_run.sys_run__ix__205304aa (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__205304aa" on "sys_run" ("automation") where ("state" = 'running'::text);
