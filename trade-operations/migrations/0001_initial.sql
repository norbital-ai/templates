-- 0001_initial.sql: 693 step(s), from an empty database to 1b65fe36e8865f4553e4d6e13ceec8483abc35710af24dd126cd4c2607df9c38.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.

-- step create:extension:vector (additive)
create extension if not exists vector;

-- step create:function:store_json_valid (additive)
create or replace function store_json_valid(value jsonb, spec jsonb) returns boolean
language plpgsql immutable parallel safe set timezone = 'UTC' set datestyle = 'ISO,YMD' as $store_json$
declare
	kind text := spec->>'kind';
	shape text := jsonb_typeof(value);
	item jsonb;
	field_name text;
	field_spec jsonb;
	text_value text;
	numeric_value numeric;
	float_value double precision;
	length_value bigint;
	year_value int;
	month_value int;
	day_value int;
	days int[];
	from_value text;
	to_value text;
begin
	if value is null then return false; end if;
	if value = 'null'::jsonb and coalesce((spec->>'optional')::boolean, false) then return true; end if;
	if coalesce((spec->>'many')::boolean, false) then
		if shape <> 'array' then return false; end if;
		length_value := jsonb_array_length(value);
		if (spec ? 'min_items' and length_value < (spec->>'min_items')::numeric) or
			(spec ? 'max_items' and length_value > (spec->>'max_items')::numeric) then return false; end if;
		for item in select v from jsonb_array_elements(value) items(v) loop
			if not store_json_valid(item, spec - array['many','optional','min_items','max_items','key']) then return false; end if;
		end loop;
		return true;
	end if;
	case kind
	when 'json' then
		return case when spec ? 'shape' then store_json_valid(value, spec->'shape') else true end;
	when 'custom' then return true;
	when 'vector' then
		if shape <> 'array' then return false; end if;
		length_value := jsonb_array_length(value);
		if kind = 'vector' and length_value <> (spec->>'dim')::numeric then return false; end if;

		for item in select v from jsonb_array_elements(value) items(v) loop
			if not store_json_valid(item, '{"kind":"number"}'::jsonb) then return false; end if;
		end loop;
		return true;
	when 'object' then
		if shape <> 'object' then return false; end if;
		for field_name, field_spec in select key, v from jsonb_each(spec->'fields') fields(key,v) loop
			if not (value ? field_name) then
				if coalesce((field_spec->>'optional')::boolean, false) or field_spec ? 'default' then continue; end if;
				return false;
			end if;
			if value->field_name = 'null'::jsonb then
				if coalesce((field_spec->>'optional')::boolean, false) or field_spec ? 'default' then continue; end if;
				return false;
			end if;
			if not store_json_valid(value->field_name, field_spec) then return false; end if;
		end loop;
		if spec ? 'rest' then
			for field_name, item in select key, v from jsonb_each(value) fields(key,v) loop
				if not (spec->'fields' ? field_name) and not store_json_valid(item, spec->'rest') then return false; end if;
			end loop;
		elsif spec->'fields' = '{}'::jsonb and not coalesce((spec->>'tagged')::boolean, false) then
			return value = '{}'::jsonb;
		end if;
		return true;
	when 'union' then
		if spec ? 'arms' then
			if shape <> 'object' or jsonb_typeof(value->(spec->>'by')) is distinct from 'string' then return false; end if;
			text_value := value->>(spec->>'by');
			if not (spec->'arms' ? text_value) then return false; end if;
			return store_json_valid(value, jsonb_build_object('kind','object','fields',(spec->'arms'->text_value) - (spec->>'by'),'tagged',true));
		end if;
		for item in select v from jsonb_array_elements(spec->'of') items(v) loop
			if store_json_valid(value, item) then return true; end if;
		end loop;
		return false;
	when 'record' then
		if shape <> 'object' then return false; end if;
		for item in select v from jsonb_each(value) fields(key,v) loop
			if not store_json_valid(item, spec->'of') then return false; end if;
		end loop;
		return true;
	when 'file' then
		if shape <> 'object' then return false; end if;
		foreach field_name in array array['id','name','mime'] loop
			if jsonb_typeof(value->field_name) is distinct from 'string' then return false; end if;
		end loop;
		return not (value ? 'size') or store_json_valid(value->'size','{"kind":"int"}'::jsonb);
	when 'point' then
		return shape = 'object' and store_json_valid(value->'lat','{"kind":"number"}'::jsonb)
			and store_json_valid(value->'lng','{"kind":"number"}'::jsonb);
	when 'ref' then
		if jsonb_typeof(spec->'to') = 'string' then return shape = 'string'; end if;
		return coalesce(shape = 'object' and jsonb_typeof(value->'model') = 'string'
			and spec->'to' ? (value->>'model') and jsonb_typeof(value->'id') = 'string',false);
	when 'period' then
		if shape <> 'object' then return false; end if;
		field_name := case when spec->>'of' = 'date' then 'from' else 'start' end;
		text_value := case when spec->>'of' = 'date' then 'to' else 'end' end;
		field_spec := jsonb_build_object('kind', spec->>'of');
		if not store_json_valid(value->field_name, field_spec) then return false; end if;
		if not (value ? text_value) or value->text_value = 'null'::jsonb then return true; end if;
		if not store_json_valid(value->text_value, field_spec) then return false; end if;
		from_value := value->>field_name; to_value := value->>text_value;
		return case when spec->>'of' = 'date' then from_value <= to_value
			else from_value::timestamptz < to_value::timestamptz end;
	when 'bool' then return shape = 'boolean';
	when 'int', 'number', 'count' then
		if shape <> 'number' then return false; end if;
		text_value := value #>> '{}';
		float_value := text_value::double precision;
		if float_value in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision) then return false; end if;
		numeric_value := text_value::numeric;
		if kind <> 'number' and trunc(numeric_value) <> numeric_value then return false; end if;
		if kind <> 'number' and abs(numeric_value) > 9007199254740991 then return false; end if;
		if kind = 'count' and numeric_value < 0 then return false; end if;
		return (not (spec ? 'min') or numeric_value >= (spec->>'min')::numeric)
			and (not (spec ? 'max') or numeric_value <= (spec->>'max')::numeric);
	when 'decimal', 'money', 'sum' then
		if shape = 'number' then
			float_value := (value #>> '{}')::double precision;
			return float_value not in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision);
		end if;
		text_value := case when shape = 'string' then value #>> '{}' else null end;
		return coalesce(text_value ~ '^-?[0-9]+(\.[0-9]+)?$',false);
	when 'seq' then
		return case when spec ? 'pattern' then shape = 'string' else store_json_valid(value,'{"kind":"int"}'::jsonb) end;
	when 'text', 'currency', 'id', 'enum', 'state', 'date', 'instant', 'time' then
		if shape <> 'string' then return false; end if;
		text_value := value #>> '{}';
		case kind
		when 'text' then
			if spec ? 'max' then
				select coalesce(sum(case when ch='' then 0 when ascii(ch)>65535 then 2 else 1 end),0) into length_value
					from regexp_split_to_table(text_value,'') chars(ch);
				if length_value > (spec->>'max')::numeric then return false; end if;
			end if;
			return spec->>'format' is distinct from 'email' or text_value ~ '^[^@\s]+@[^@\s]+$';
		when 'currency' then return true;
		when 'id' then return text_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
		when 'enum' then return spec->'values' ? text_value;
		when 'state' then return spec->'states' ? text_value;
		when 'time' then return text_value ~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?$';
		when 'date' then
			if text_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return false; end if;
			year_value := substring(text_value,1,4)::int; month_value := substring(text_value,6,2)::int; day_value := substring(text_value,9,2)::int;
			days := array[31,case when year_value%400=0 or (year_value%4=0 and year_value%100<>0) then 29 else 28 end,31,30,31,30,31,31,30,31,30,31];
			return month_value between 1 and 12 and day_value between 1 and days[month_value];
		when 'instant' then
			if text_value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$' then
				return store_json_valid(to_jsonb(substring(text_value,1,10)), '{"kind":"date"}'::jsonb)
					and store_json_valid(to_jsonb(substring(text_value,12,12)), '{"kind":"time"}'::jsonb);
			end if;
			return text_value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([Tt ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)?)?$'
				and isfinite(text_value::timestamptz);
		else return false;
		end case;
	else return false;
	end case;
exception when data_exception then return false;
end;
$store_json$;

-- step create:function:store_row_rules (additive)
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

-- step create:function:store_statement_rules (additive)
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

-- step create:function:fuselage:function-search-0-join (additive)
create or replace function fus_search_join(value text[]) returns text language sql immutable strict parallel safe return array_to_string(value, ' ');

-- step create:function:fuselage:function-search-1-fold (additive)
create or replace function fus_search_fold(value text) returns text language sql immutable strict parallel safe return btrim(regexp_replace(regexp_replace(regexp_replace(lower(case when octet_length(value) = char_length(value) then value else normalize(regexp_replace(normalize(value, NFKD), '[̀-ͯ]', '', 'g'), NFKC) end), '[''’]', '', 'g'), '[\x01-\x2f\x3a-\x40\x5b-\x60\x7b-\xbf\xd7\xf7 -⯿　-〿︐-﹯＀-／：-＠［-｀｛-･]+|([⺀-⿟぀-ヿ㄀-ㄯ㆐-ㇿ㐀-䶿一-鿿가-힯豈-﫿]+)', ' \1 ', 'g'), '\s+', ' ', 'g'));

-- step create:function:fuselage:function-search-2-romanize (additive)
create or replace function fus_search_romanize(run text) returns text[] language plpgsql immutable strict parallel safe as $fus_search$ begin return array(select coalesce(case when code between 0 and 65310 then readings ->> (nullif(get_byte(codes, 2 * code) * 256 + get_byte(codes, 2 * code + 1), 0) - 1) end, glyph) from (select decode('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AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAcVAAANgoAADejAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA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AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABgAaAB0AIAAkACYAKQArAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABZDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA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DFIMVwxYDFYMVAxZDEcMSAxfDGAMWwxODEkMTwxhDF4MTQuRC5YLmwuXC6ULqAunC5ULnAueC6ALnQuiC6MLoQufC6QLkguTC6oLqwumC5kLlAuaC6wLqQuYDUANRQ1KDUYNVA1XDVYNRA1LDU0NTw1MDVENUg1QDU4NUw1BDUINWQ1aDVUNSA1DDUkNWw1YDUcL1AvyDB8L8wwpDC0MLAvxDCAMIgwkDCEMJgwnDCUMIwwoC+4L7ww6DDsMKwwdC/AMHgw8DDcL9AyyDLcMvAy4DMYMyQzIDLYMvQy/DMEMvgzDDMQMwgzADMUMswy0DMsMzAzHDLoMtQy7DM0Mygy5DHoMfwyEDIAMjgyRDJAMfgyFDIcMiQyGDIsMjAyKDIgMjQx7DHwMkwyUDI8Mggx9DIMMlQySDIEMlgybDKAMnAyqDK0MrAyaDKEMowylDKIMpwyoDKYMpAypDJcMmAyvDLAMqwyeDJkMnwyxDK4MnQ1cDWENZg1iDXANcw1yDWANZw1pDWsNaA1tDW4NbA1qDW8NXQ1eDXUNdg1xDWQNXw1lDXcNdA1jCyQLKQsuCyoLOAs7CzoLKAsvCzELMwswCzULNgs0CzILNwslCyYLPQs+CzkLLAsnCy0LPws8CysL9QwFDAoMBgwVDBgMFwwEDAsMDQwPDAwMEQwSDBAMDgwTDAEMAgwaDBsMFgwIDAMMCQwcDBkMBwtmC28LdAtwC34LgQuAC2oLdQt3C3kLdgt7C3wLegt4C30LZwtoC4MLhAt/C3ILaQtzC4ULggtxFyMXRBdJF0UXUxdWF1UXJxdKF0wXThdLF1AXURdPF00XUhckFyUXWBdZF1QXRxcmF0gXWhdXF0YXKBctFzIXLhc8Fz8XPhcsFzMXNRc3FzQXORc6FzgXNhc7FykXKhdBF0IXPRcwFysXMRdDF0AXLxjHGOgY7RjpGPcY+hj5GMsY7hjwGPIY7xj0GPUY8xjxGPYYyBjJGPwY/Rj4GOsYyhjsGP4Y+xjqGMwY0RjWGNIY4BjjGOIY0BjXGNkY2xjYGN0Y3hjcGNoY3xjNGM4Y5RjmGOEY1BjPGNUY5xjkGNMXcxd4F30XeReHF4oXiRd3F34XgBeCF38XhBeFF4MXgReGF3QXdReMF40XiBd7F3YXfBeOF4sXehdbF2AXZRdhF28XchdxF18XZhdoF2oXZxdsF20XaxdpF24XXBddF5AXkRdwF2MXXhdkF5IXjxdiGRcZHBkhGR0ZKxkuGS0ZGxkiGSQZJhkjGSgZKRknGSUZKhkYGRkZMBkxGSwZHxkaGSAZMhkvGR4Y/xkEGQkZBRkTGRYZFRkDGQoZDBkOGQsZEBkRGQ8ZDRkSGQAZARk0GTUZFBkHGQIZCBk2GTMZBhfLF+wX8RftF/sX/hf9F88X8hf0F/YX8xf4F/kX9xf1F/oXzBfNGAAYARf8F+8XzhfwGAIX/xfuGDsYXBhhGF0YaxhuGG0YPxhiGGQYZhhjGGgYaRhnGGUYahg8GD0YcBhxGGwYXxg+GGAYchhvGF4YQBhFGEoYRhhUGFcYVhhEGEsYTRhPGEwYURhSGFAYThhTGEEYQhhZGFoYVRhIGEMYSRhbGFgYRxfQF9UX2hfWF+QX5xfmF9QX2xfdF98X3BfhF+IX4BfeF+MX0RfSF+kX6hflF9gX0xfZF+sX6BfXGTcZPBlBGT0ZSxlOGU0ZOxlCGUQZRhlDGUgZSRlHGUUZShk4GTkZUBlRGUwZPxk6GUAZUhlPGT4YAxgIGCkYCRgzGDYYNRgHGCoYLBguGCsYMBgxGC8YLRgyGAQYBRg4GDkYNBgnGAYYKBg6GDcYChirGLAYtRixGL8YwhjBGK8Ythi4GLoYtxi8GL0Yuxi5GL4YrBitGMQYxRjAGLMYrhi0GMYYwxiyGHMYeBh9GHkYhxiKGIkYdxh+GIAYghh/GIQYhRiDGIEYhhh0GHUYjBiNGIgYexh2GHwYjhiLGHoYjxiUGJkYlRijGKYYpRiTGJoYnBieGJsYoBihGJ8YnRiiGJAYkRioGKkYpBiXGJIYmBiqGKcYlhlTGVgZXRlZGWcZahlpGVcZXhlgGWIZXxlkGWUZYxlhGWYZVBlVGWwZbRloGVsZVhlcGW4ZaxlaF5MXmBedF5kXpxeqF6kXlxeeF6AXohefF6QXpRejF6EXpheUF5UXrBetF6gXmxeWF5wXrherF5oYCxgQGBUYERgfGCIYIRgPGBYYGBgaGBcYHBgdGBsYGRgeGAwYDRgkGCUYIBgTGA4YFBgmGCMYEhevF7QXuRe1F8MXxhfFF7MXuhe8F74XuxfAF8EXvxe9F8IXsBexF8gXyRfEF7cXshe4F8oXxxe2IR0hSCFRIUkhWyFgIV8hKyFSIVQhViFTIVghWSFXIVUhWiEoISkhaCFpIV4hTyEqIVAhaiFnIUohLCExITYhMiFAIUMhQiEwITchOSE7ITghPSE+ITwhOiE/IS0hLiFFIUYhQSE0IS8hNSFHIUQhMyPHI+gj7SPpI/cj+iP5I8sj7iPwI/Ij7yP0I/Uj8yPxI/YjyCPJI/wj/SP4I+sjyiPsI/4j+yPqI8wj0SPWI9Ij4CPjI+Ij0CPXI9kj2yPYI90j3iPcI9oj3yPNI84j5SPmI+Ej1CPPI9Uj5yPkI9MhwiHHIcwhyCHWIdkh2CHGIc0hzyHRIc4h0yHUIdIh0CHVIcMhxCHbIdwh1yHKIcUhyyHdIdohySGkIaohsiGrIbwhwSHAIakhsyG1IbchtCG5IbohuCG2IbshpiGnId8h4CG+IbAhqCGxIeEh3iGsJBckHCQhJB0kKyQuJC0kGyQiJCQkJiQjJCgkKSQnJCUkKiQYJBkkMCQxJCwkHyQaJCAkMiQvJB4j/yQEJAkkBSQTJBYkFSQDJAokDCQOJAskECQRJA8kDSQSJAAkASQ0JDUkFCQHJAIkCCQ2JDMkBiKSIrQiuSK1IsMixyLGIpciuiK8Ir4iuyLAIsEivyK9IsIilCKVIsoiyyLEIrciliK4IswiySK2IzcjWSNeI1ojaCNrI2ojPCNfI2EjYyNgI2UjZiNkI2IjZyM5IzojbSNuI2kjXCM7I10jbyNsI1sjPSNCI0cjQyNRI1QjUyNBI0gjSiNMI0kjTiNPI00jSyNQIz4jPyNWI1cjUiNFI0AjRiNYI1UjRCKYIp0ioiKeIqwiryKuIpwioyKlIqcipCKpIqoiqCKmIqsimSKaIrEisiKtIqAimyKhIrMisCKfJEAkRiRLJEckVSRYJFckRSRMJE4kUCRNJFIkUyRRJE8kVCRCJEMkWiRbJFYkSSREJEokXCRZJEgi7iL7Ixwi/CMmIykjKCL2Ix0jHyMhIx4jIyMkIyIjICMlIvMi9CMxIzIjJyMaIvUjGyMzIy4i/SOpI64jsyOvI70jwCO/I60jtCO2I7gjtSO6I7sjuSO3I7wjqiOrI8MjxCO+I7EjrCOyI8UjwiOwI3AjdSN6I3YjhCOHI4YjdCN7I30jfyN8I4EjgiOAI34jgyNxI3IjiSOKI4UjeCNzI3kjiyOII3cjjCORI5cjkiOhI6QjoyOQI5gjmiOcI5kjniOfI50jmyOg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M+4z4TPcM+Iz9DPxM+AzwTPGM8szxzPVM9gz1zPFM8wzzjPQM80z0jPTM9EzzzPUM8IzwzP2M/cz1jPJM8QzyjP4M/UzyDKNMq4yszKvMr0ywDK/MpEytDK2MrgytTK6MrsyuTK3MrwyjjKPMsIywzK+MrEykDKyMsQywTKwMv0zHjMjMx8zLTMwMy8zATMkMyYzKDMlMyozKzMpMyczLDL+Mv8zMjMzMy4zITMAMyIzNDMxMyAzAjMHMwwzCDMWMxkzGDMGMw0zDzMRMw4zEzMUMxIzEDMVMwMzBDMbMxwzFzMKMwUzCzMdMxozCTKSMpcynDKYMqYyqTKoMpYynTKfMqEynjKjMqQyojKgMqUykzKUMqsyrDKnMpoylTKbMq0yqjKZM/kz/jQDM/80DTQQNA8z/TQENAY0CDQFNAo0CzQJNAc0DDP6M/s0EjQTNA40ATP8NAI0FDQRNAAyxTLKMusyyzL1Mvgy9zLJMuwy7jLwMu0y8jLzMvEy7zL0MsYyxzL6Mvsy9jLpMsgy6jL8MvkyzDNtM3IzdzNzM4EzhDODM3EzeDN6M3wzeTN+M38zfTN7M4AzbjNvM4YzhzOCM3UzcDN2M4gzhTN0MzUzOjM/MzszSTNMM0szOTNAM0IzRDNBM0YzRzNFM0MzSDM2MzczTjNPM0ozPTM4Mz4zUDNNMzwzUTNWM1szVzNlM2gzZzNVM1wzXjNgM10zYjNjM2EzXzNkM1IzUzNqM2szZjNZM1QzWjNsM2kzWDQVNBo0HzQbNCk0LDQrNBk0IDQiNCQ0ITQmNCc0JTQjNCg0FjQXNC40LzQqNB00GDQeNDA0LTQcMk0yUjJXMlMyYTJkMmMyUTJYMloyXDJZMl4yXzJdMlsyYDJOMk8yZjJnMmIyVTJQMlYyaDJlMlQyzTLSMtcy0zLhMuQy4zLRMtgy2jLcMtky3jLfMt0y2zLgMs4yzzLmMucy4jLVMtAy1jLoMuUy1DJxMnYyezJ3MoUyiDKHMnUyfDJ+MoAyfTKCMoMygTJ/MoQycjJzMooyizKGMnkydDJ6MowyiTJ4G0kbdRt7G3YbhRuMG4sbVxt8G34bgBt9G4IbgxuBG38bhBtUG1UbkhuTG4kbeRtWG3oblBuRG3cbWBtdG2IbXhtsG28bbhtcG2MbZRtnG2QbaRtqG2gbZhtrG1kbWhtxG3IbbRtgG1sbYRtzG3AbXx2MHa0dsh2uHbwdvx2+HZAdsx21HbcdtB25HboduB22HbsdjR2OHcEdwh29HbAdjx2xHcMdwB2vHZEdlh2bHZcdpR2oHacdlR2cHZ4doB2dHaIdox2hHZ8dpB2SHZMdqh2rHaYdmR2UHZodrB2pHZgbwRvGG8wbxxvWG9kb2BvFG80bzxvRG84b0xvUG9Ib0BvVG8IbwxvbG9wb1xvKG8QbyxvdG9obyBufG6obshurG7wbwBu/G6gbsxu1G7cbtBu5G7obuBu2G7sbpRumG98b4Bu9G7AbpxuxG+Eb3husHdwd4R3mHeId8B3zHfId4B3nHekd6x3oHe0d7h3sHeod7x3dHd4d9R32HfEd5B3fHeUd9x30HeMdxB3JHc4dyh3YHdsd2h3IHc8d0R3THdAd1R3WHdQd0h3XHcUdxh35Hfod2R3MHccdzR37HfgdyxxcHH4cgxx/HI0ckRyQHGEchByGHIgchRyKHIsciRyHHIwcXhxfHJQclRyOHIEcYByCHJYckxyAHPwdHh0jHR8dLR0wHS8dAR0kHSYdKB0lHSodKx0pHScdLBz+HP8dMh0zHS4dIR0AHSIdNB0xHSAdAh0HHQwdCB0WHRkdGB0GHQ0dDx0RHQ4dEx0UHRIdEB0VHQMdBB0bHRwdFx0KHQUdCx0dHRodCRxiHGccbBxoHHYceRx4HGYcbRxvHHEcbhxzHHQcchxwHHUcYxxkHHscfBx3HGocZRxrHH0cehxpHfweAR4GHgIeEB4THhIeAB4HHgkeCx4IHg0eDh4MHgoeDx39Hf4eFR4WHhEeBB3/HgUeFx4UHgMcoxy1HNYcthzgHOUc5ByxHNcc2RzbHNgc3RzeHNwc2hzfHK4crxz3HPgc4xzUHLAc1Rz5HPQctx1uHXMdeB10HYIdhR2EHXIdeR17HX0deh1/HYAdfh18HYEdbx1wHYgdiR2DHXYdcR13HYodhx11HTUdOh0/HTsdSR1MHUsdOR1AHUIdRB1BHUYdRx1FHUMdSB02HTcdTh1PHUodPR04HT4dUB1NHTwdUR1WHVwdVx1mHWkdaB1VHV0dXx1hHV4dYx1kHWIdYB1lHVIdUx1rHWwdZx1aHVQdWx1tHWodWB4cHiEeJh4iHjAeMx4yHiAeJx4pHiseKB4tHi4eLB4qHi8eHR4eHjUeNh4xHiQeHx4lHjceNB4jG+Ib5xvsG+gb9hv5G/gb5hvtG+8b8RvuG/Mb9BvyG/Ab9RvjG+Qb+xv8G/cb6hvlG+sb/Rv6G+kcuBy9HMIcvhzMHM8czhy8HMMcxRzHHMQcyRzKHMgcxhzLHLkcuhzRHNIczRzAHLscwRzTHNAcvxwJHC8cNRwwHD8cRhxFHCkcNhw4HDocNxw8HD0cOxw5HD4cJhwnHEgcSRxDHDMcKBw0HEocRxwxHj8eZR5tHmYedx6AHn8eSB5uHnAech5vHnQedR5zHnEedh5FHkYeiB6JHnoeax5HHmweih6HHmceSR5OHlMeTx5dHmAeXx5NHlQeVh5YHlUeWh5bHlkeVx5cHkoeSx5iHmMeXh5RHkweUh5kHmEeUCBwIJEgliCSIKAgoyCiIHQglyCZIJsgmCCdIJ4gnCCaIJ8gcSByIKUgpiChIJQgcyCVIKcgpCCTIHUgeiB/IHsgiSCMIIsgeSCAIIIghCCBIIYghyCFIIMgiCB2IHcgjiCPIIogfSB4IH4gkCCNIHwevR7CHscewx7RHtQe0x7BHsgeyh7MHskezh7PHs0eyx7QHr4evx7WHtce0h7FHsAexh7YHtUexB6YHqAeqx6hHrUevB67Hp4erB6uHrAerR6yHrMesR6vHrQemx6cHtoe2x65HqkenR6qHtwe2R6iIMAgxSDKIMYg1CDXINYgxCDLIM0gzyDMINEg0iDQIM4g0yDBIMIg2SDaINUgyCDDIMkg2yDYIMcgqCCtILIgriC8IL8gviCsILMgtSC3ILQguSC6ILggtiC7IKkgqiDdIN4gvSCwIKsgsSDfINwgrx9WH34fgx9/H40fkB+PH2EfhB+GH4gfhR+KH4sfiR+HH4wfXh9fH5MflB+OH4EfYB+CH5Ufkh+AH+AgAiAHIAMgESAUIBMf5SAIIAogDCAJIA4gDyANIAsgEB/iH+MgFiAXIBIgBR/kIAYgGCAVIAQf5h/rH/Af7B/6H/0f/B/qH/Ef8x/1H/If9x/4H/Yf9B/5H+cf6B//IAAf+x/uH+kf7yABH/4f7R9iH2cfbB9oH3YfeR94H2YfbR9vH3Efbh9zH3Qfch9wH3UfYx9kH3sffB93H2ofZR9rH30feh9pIOAg5SDqIOYg9CD3IPYg5CDrIO0g7yDsIPEg8iDwIO4g8yDhIOIg+SD6IPUg6CDjIOkg+yD4IOcfnh+kH8UfpR/PH9If0R+jH8YfyB/KH8cfzB/NH8sfyR/OH6AfoR/aH9sf0B/DH6IfxB/cH9cfpiBSIFcgXCBYIGYgaSBoIFYgXSBfIGEgXiBjIGQgYiBgIGUgUyBUIGwgbSBnIFogVSBbIG4gayBZIBkgHiAjIB8gLSAwIC8gHSAkICYgKCAlICogKyApICcgLCAaIBsgMiAzIC4gISAcICIgNCAxICAgNSA6IEAgOyBKIE0gTCA5IEEgQyBFIEIgRyBIIEYgRCBJIDYgNyBPIFAgSyA+IDggPyBRIE4gPCD+IQMhCCEEIRIhFSEUIQIhCSELIQ0hCiEPIRAhDiEMIREg/yEAIRchGCETIQYhASEHIRkhFiEFHt0e4h7nHuMe8R70HvMe4R7oHuoe7B7pHu4e7x7tHuse8B7eHt8e9h73HvIe5R7gHuYe+B71HuQfpx+sH7EfrR+7H74fvR+rH7IftB+2H7MfuB+5H7cftR+6H6gfqR/AH8EfvB+vH6ofsB/CH78frh8XHzEfNx8yH0EfSB9HHywfOB86HzwfOR8+Hz8fPR87H0AfKR8qH0ofSx9FHzUfKx82H0wfSR8zAI0AuADDALkAzQDXANYAmwDEAMYAyADFAMoAywDJAMcAzACYAJkA4ADhANEAwQCaAMIA4gDfALoAnAChAKYAogCwALMAsgCgAKcAqQCrAKgArQCuAKwAqgCvAJ0AngC1ALYAsQCkAJ8ApQC3ALQAowLTAvQC+QL1AwMDBgMFAtcC+gL8Av4C+wMAAwEC/wL9AwIC1ALVAwgDCQMEAvcC1gL4AwoDBwL2AtgC3QLiAt4C7ALvAu4C3ALjAuUC5wLkAukC6gLoAuYC6wLZAtoC8QLyAu0C4ALbAuEC8wLwAt8BLwE0ATkBNQFDAUYBRQEzAToBPAE+ATsBQAFBAT8BPQFCATABMQFIAUkBRAE3ATIBOAFKAUcBNgEHAQwBGQENASMBLgEtAQsBGgEcAR4BGwEgASEBHwEdASIBCAEJAUwBTQEnARcBCgEYAU4BSwEOAyMDKAMtAykDNwM6AzkDJwMuAzADMgMvAzQDNQMzAzEDNgMkAyUDPAM9AzgDKwMmAywDPgM7AyoDCwMQAxUDEQMfAyIDIQMPAxYDGAMaAxcDHAMdAxsDGQMeAwwDDQNAA0EDIAMTAw4DFANCAz8DEgGzAeEB5gHiAfAB8wHyAcQB5wHpAesB6AHtAe4B7AHqAe8BwQHCAfYB9wHxAeQBwwHlAfgB9QHjAkUCZgJrAmcCdQJ4AncCSQJsAm4CcAJtAnICcwJxAm8CdAJGAkcCegJ7AnYCaQJIAmoCfAJ5AmgCSgJPAlQCUAJeAmECYAJOAlUCVwJZAlYCWwJcAloCWAJdAksCTAJjAmQCXwJSAk0CUwJlAmICUQHFAcoBzwHLAdkB3AHbAckB0AHSAdQB0QHWAdcB1QHTAdgBxgHHAd4B3wHaAc0ByAHOAeAB3QHMA0MDSANNA0kDVwNaA1kDRwNOA1ADUgNPA1QDVQNTA1EDVgNEA0UDXANdA1gDSwNGA0wDXgNbA0oCBAIMAi0CDQI3AjoCOQILAi4CMAIyAi8CNAI1AjMCMQI2AggCCQJBAkICOAIrAgoCLAJDAj4CDgK1AroCvwK7AskCzALLArkCwALCAsQCwQLGAscCxQLDAsgCtgK3As4CzwLKAr0CuAK+AtACzQK8An0CggKHAoMCkQKUApMCgQKIAooCjAKJAo4CjwKNAosCkAJ+An8ClgKXApIChQKAAoYCmAKVAoQCmQKeAqMCnwKtArACrwKdAqQCpgKoAqUCqgKrAqkCpwKsApoCmwKyArMCrgKhApwCogK0ArECoANjA2gDbQNpA3cDegN5A2cDbgNwA3IDbwN0A3UDcwNxA3YDZANlA3wDfQN4A2sDZgNsA34DewNqAU8BVAFZAVUBYwFmAWUBUwFaAVwBXgFbAWABYQFfAV0BYgFQAVEBaAFpAWQBVwFSAVgBagFnAVYCDwIUAhkCFQIjAiYCJQITAhoCHAIeAhsCIAIhAh8CHQIiAhACEQIoAikCJAIXAhICGAIqAicCFgFuAYkBjgGKAZgBpQGkAYQBjwGRAZMBkAGVAZYBlAGSAZcBgQGCAacBqQGeAYwBgwGNAaoBpgGLJhcmOCY9JjkmRyZKJkkmGyY+JkAmQiY/JkQmRSZDJkEmRiYYJhkmTCZNJkgmOyYaJjwmTiZLJjomHCYhJiYmIiYwJjMmMiYgJicmKSYrJigmLSYuJiwmKiYvJh0mHiY1JjYmMSYkJh8mJSY3JjQmIye7J9wn4SfdJ+sn7iftJ78n4ifkJ+Yn4yfoJ+kn5yflJ+onvCe9J/An8SfsJ98nvifgJ/In7yfeJ8AnxSfKJ8Yn1CfXJ9YnxCfLJ80nzyfMJ9En0ifQJ84n0yfBJ8In2SfaJ9UnyCfDJ8kn2yfYJ8cmZyZsJnEmbSZ7Jn4mfSZrJnImdCZ2JnMmeCZ5JncmdSZ6JmgmaSaAJoEmfCZvJmomcCaCJn8mbiZPJlQmWSZVJmMmZiZlJlMmWiZcJl4mWyZgJmEmXyZdJmImUCZRJoQmhSZkJlcmUiZYJoYmgyZWKAsoECgVKBEoHygiKCEoDygWKBgoGigXKBwoHSgbKBkoHigMKA0oJCglKCAoEygOKBQoJigjKBIn8yf4J/0n+SgHKAooCSf3J/4oACgCJ/8oBCgFKAMoASgGJ/Qn9SgoKCkoCCf7J/Yn/CgqKCcn+ia/JuAm5SbhJu8m8ibxJsMm5iboJuom5ybsJu0m6ybpJu4mwCbBJvQm9SbwJuMmwibkJvYm8ybiJy8nUCdVJ1EnXydiJ2EnMydWJ1gnWidXJ1wnXSdbJ1knXicwJzEnZCdlJ2AnUycyJ1QnZidjJ1InNCc5Jz4nOidIJ0snSic4Jz8nQSdDJ0AnRSdGJ0QnQidHJzUnNidNJ04nSSc8JzcnPSdPJ0wnOybEJskmzibKJtgm2ybaJsgmzybRJtMm0CbVJtYm1CbSJtcmxSbGJt0m3ibZJswmxybNJt8m3CbLKCsoMCg1KDEoPyhCKEEoLyg2KDgoOig3KDwoPSg7KDkoPigsKC0oRChFKEAoMyguKDQoRihDKDIm9yb8Jx0m/ScnJyonKSb7Jx4nICciJx8nJCclJyMnIScmJvgm+ScsJy0nKCcbJvonHCcuJysm/iefJ6QnqSelJ7Mntie1J6MnqiesJ64nqyewJ7EnryetJ7InoCehJ7gnuSe0J6cnoieoJ7ontyemJ2cnbCdxJ20neyd+J30naydyJ3QndidzJ3gneSd3J3UneidoJ2kngCeBJ3wnbydqJ3Angid/J24ngyeIJ40niSeXJ5onmSeHJ44nkCeSJ48nlCeVJ5MnkSeWJ4QnhSecJ50nmCeLJ4YnjCeeJ5sniihHKEwoUShNKFsoXihdKEsoUihUKFYoUyhYKFkoVyhVKFooSChJKGAoYShcKE8oSihQKGIoXyhOJocmjCaRJo0mmyaeJp0miyaSJpQmliaTJpgmmSaXJpUmmiaIJokmoCahJpwmjyaKJpAmoiafJo4m/ycEJwknBScTJxYnFScDJwonDCcOJwsnECcRJw8nDScSJwAnAScYJxknFCcHJwInCCcaJxcnBiajJqgmrSapJrcmuia5JqcmriawJrImrya0JrUmsyaxJrYmpCalJrwmvSa4JqsmpiasJr4muyaqKtorAisOKwMrGSsfKx4q5SsQKxIrFCsRKxYrFysVKxMrGCriKuMrIyskKx0rCyrkKwwrJSsiKwQq5irrKvAq7Cr6Kv0q/CrqKvEq8yr1KvIq9yr4KvYq9Cr5Kucq6Cr/KwAq+yruKukq7ysBKv4q7S/ML+0v8i/uL/wv/y/+L9Av8y/1L/cv9C/5L/ov+C/2L/svzS/OMAEwAi/9L/Avzy/xMAMwAC/vL9Ev1i/bL9cv5S/oL+cv1S/cL94v4C/dL+Iv4y/hL98v5C/SL9Mv6i/rL+Yv2S/UL9ov7C/pL9grTStSK1grUytiK2UrZCtRK1krWytdK1orXytgK14rXCthK04rTytnK2grYytWK1ArVytpK2YrVCsuKzgrPys5K0krTCtLKzcrQCtCK0QrQStGK0crRStDK0grNCs1K2srbCtKKzwrNis9K20rais6MBwwITAmMCIwMDAzMDIwIDAnMCkwKzAoMC0wLjAsMCowLzAdMB4wNTA2MDEwJDAfMCUwNzA0MCMwBDAJMA4wCjAYMBswGjAIMA8wETATMBAwFTAWMBQwEjAXMAUwBjA5MDowGTAMMAcwDTA7MDgwCyxFLGcsbCxoLHYseyx6LEosbSxvLHEsbixzLHQscixwLHUsRyxILH4sfyx3LGosSSxrLIAsfSxpLzovXC9hL10vay9uL20vPy9iL2QvZi9jL2gvaS9nL2Uvai88Lz0vcC9xL2wvXy8+L2Avci9vL14vQC9FL0ovRi9UL1cvVi9EL0svTS9PL0wvUS9SL1AvTi9TL0EvQi9ZL1ovVS9IL0MvSS9bL1gvRyxLLFAsVSxRLF8sYixhLE8sVixYLFosVyxcLF0sWyxZLF4sTCxNLGQsZSxgLFMsTixULGYsYyxSMDwwQTBGMEIwUDBTMFIwQDBHMEkwSzBIME0wTjBMMEowTzA9MD4wVTBWMFEwRDA/MEUwVzBUMEMu6i70Lxku9S8jLygvJy7zLxovHC8eLxsvIC8hLx8vHS8iLvAu8S8zLzQvJi8XLvIvGC81LzAu9i+tL7Ivty+zL8EvxC/DL7EvuC+6L7wvuS++L78vvS+7L8Avri+vL8cvyC/CL7UvsC+2L8kvxi+0L3MveC99L3kvhy+KL4kvdy9+L4Avgi9/L4QvhS+DL4Evhi90L3UvjC+NL4gvey92L3wvji+LL3ovkC+VL5svli+lL6gvpy+UL5wvni+gL50voi+jL6Evny+kL5Evki+qL6svpi+ZL5Mvmi+sL6kvlzBcMGEwZjBiMHAwczByMGAwZzBpMGswaDBtMG4wbDBqMG8wXTBeMHUwdjBxMGQwXzBlMHcwdDBjK24rcyt4K3QrgiuFK4Qrcit5K3srfSt6K38rgCt+K3wrgStvK3ArhyuIK4MrditxK3criSuGK3Uu9y8ALwUvAS8PLxIvES7/LwYvCC8KLwcvDC8NLwsvCS8OLvwu/S8ULxUvEC8DLv4vBC8WLxMvAiwTLCMsKSwkLDMsNiw1LB8sKiwsLC4sKywwLDEsLywtLDIsHCwdLDgsOSw0LCcsHiwoLDosNywlLIksqiyvLKssuSy8LLssjSywLLIstCyxLLYstyy1LLMsuCyKLIssviy/LLosrSyMLK4swCy9LKwsjiyTLJgslCyiLKUspCySLJksmyydLJosnyygLJ4snCyhLI8skCynLKgsoyyWLJEslyypLKYslS46LlsuYC5cLmoubS5sLj4uYS5jLmUuYi5nLmguZi5kLmkuOy48Lm8ucC5rLl4uPS5fLnEubi5dLj8uRC5JLkUuUy5WLlUuQy5KLkwuTi5LLlAuUS5PLk0uUi5ALkEuWC5ZLlQuRy5CLkguWi5XLkYs3CzhLOYs4izwLPMs8izgLOcs6SzrLOgs7SzuLOws6izvLN0s3iz1LPYs8SzkLN8s5Sz3LPQs4yzELMkszizKLNgs2yzaLMgszyzRLNMs0CzVLNYs1CzSLNcsxSzGLPks+izZLMwsxyzNLPss+CzLLooujy6ULpAuni6hLqAuji6VLpcumS6WLpsunC6aLpgunS6LLowuoy6kLp8uki6NLpMupS6iLpEuci53LnwueC6GLokuiC52Ln0ufy6BLn4ugy6ELoIugC6FLnMudC6nLqguhy56LnUuey6pLqYueS06LVstYC1cLWotbS1sLT4tYS1jLWUtYi1nLWgtZi1kLWktOy08LW8tcC1rLV4tPS1fLXEtbi1dLa0tzi3TLc8t3S3gLd8tsS3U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BEQERQQeBAsEBgQMBEYEQwQKBgkGDgYTBg8GHQYgBh8GDQYUBhYGGAYVBhoGGwYZBhcGHAYKBgsGIgYjBh4GEQYMBhIGJAYhBhAF8QX2BfsF9wYFBggGBwX1BfwF/gYABf0GAgYDBgEF/wYEBfIF8wYmBicGBgX5BfQF+gYoBiUF+ASMBK4EswSvBL0EwwTCBJEEtAS2BLgEtQS6BLsEuQS3BLwEjgSPBMYExwS+BLEEkASyBMgExQSwBSwFTQVSBU4FXAVfBV4FMAVTBVUFVwVUBVkFWgVYBVYFWwUtBS4FYQViBV0FUAUvBVEFYwVgBU8FMQU2BTsFNwVFBUgFRwU1BTwFPgVABT0FQgVDBUEFPwVEBTIFMwVKBUsFRgU5BTQFOgVMBUkFOASSBJcEnASYBKYEqQSoBJYEnQSfBKEEngSjBKQEogSgBKUEkwSUBKsErASnBJoElQSbBK0EqgSZBikGLgYzBi8GPQZABj8GLQY0BjYGOAY1BjoGOwY5BjcGPAYqBisGQgZDBj4GMQYsBjIGRAZBBjAE0gTpBQsE6gUVBRkFGAToBQwFDgUQBQ0FEgUTBREFDwUUBOUE5gUoBSkFFwUJBOcFCgUqBSUE6wWcBaEFpgWiBbAFswWyBaAFpwWpBasFqAWtBa4FrAWqBa8FnQWeBbUFtgWxBaQFnwWlBbcFtAWjBWQFaQVuBWoFeAV7BXoFaAVvBXEFcwVwBXUFdgV0BXIFdwVlBWYFfQV+BXkFbAVnBW0FfwV8BWsFgAWFBYoFhgWUBZcFlgWEBYsFjQWPBYwFkQWSBZAFjgWTBYEFggWZBZoFlQWIBYMFiQWbBZgFhwZJBk4GUwZPBl0GYAZfBk0GVAZWBlgGVQZaBlsGWQZXBlwGSgZLBmIGYwZeBlEGTAZSBmQGYQZQBEcETARRBE0EWwReBF0ESwRSBFQEVgRTBFgEWQRXBFUEWgRIBEkEYARhBFwETwRKBFAEYgRfBE4E7ATyBPcE8wUBBQQFAwTxBPgE+gT8BPkE/gT/BP0E+wUABO4E7wUGBQcFAgT1BPAE9gUIBQUE9ARlBHQEeQR1BIMEhgSFBHMEegR8BH4EewSABIEEfwR9BIIEcARxBIgEiQSEBHcEcgR4BIoEhwR2FkQWaBZzFmkWfRaJFogWSxZ0FnYWeBZ1FnoWexZ5FncWfBZIFkkWjhaQFoQWcRZKFnIWkRaNFmoWTBZRFlYWUhZgFmMWYhZQFlcWWRZbFlgWXRZeFlwWWhZfFk0WThZlFmYWYRZUFk8WVRZnFmQWUxqfGsAaxRrBGs8a0hrRGqMaxhrIGsoaxxrMGs0ayxrJGs4aoBqhGtQa1RrQGsMaohrEGtYa0xrCGqQaqRquGqoauBq7GroaqBqvGrEasxqwGrUathq0GrIatxqlGqYavRq+GrkarBqnGq0avxq8GqsWuRa+FsQWvxbOFtEW0Ba9FsUWxxbJFsYWyxbMFsoWyBbNFroWuxbTFtQWzxbCFrwWwxbVFtIWwBaWFqEWqBaiFrIWuBa3FqAWqRarFq0WqhavFrAWrhasFrEWnRaeFtcW2Ba0FqYWnxanFtkW1hajGu8a9Br5GvUbAxsGGwUa8xr6Gvwa/hr7GwAbARr/Gv0bAhrwGvEbCBsJGwQa9xryGvgbChsHGvYa1xrcGuEa3RrrGu4a7RrbGuIa5BrmGuMa6BrpGuca5RrqGtga2RsMGw0a7BrfGtoa4BsOGwsa3hlwGZIZlxmTGaEZpRmkGXUZmBmaGZwZmRmeGZ8ZnRmbGaAZchlzGagZqRmiGZUZdBmWGaoZpxmUGg0aLxo1GjAaPxpCGkEaEho2GjgaOho3GjwaPRo7GjkaPhoPGhAaRBpFGkAaMxoRGjQaRhpDGjEaExoYGh0aGRonGioaKRoXGh4aIBoiGh8aJBolGiMaIRomGhQaFRosGi0aKBobGhYaHBouGisaGhl2GXsZgBl8GYoZjRmMGXoZgRmDGYUZghmHGYgZhhmEGYkZdxl4GY8ZkBmLGX4ZeRl/GZEZjhl9GxAbFRsaGxYbJBsnGyYbFBsbGx0bHxscGyEbIhsgGx4bIxsRGxIbKRsqGyUbGBsTGxkbKxsoGxcZthnMGfEZzRn7Gf4Z/RnLGfIZ9Bn2GfMZ+Bn5GfcZ9Rn6GcgZyRoIGgkZ/BnvGcoZ8BoKGgUZzhqBGoYaixqHGpUamBqXGoUajBqOGpAajRqSGpMakRqPGpQaghqDGpsanBqWGokahBqKGp0amhqIGkgaTRpSGk4aXBpfGl4aTBpTGlUaVxpUGlkaWhpYGlYaWxpJGkoaYRpiGl0aUBpLGlEaYxpgGk8aZBppGm8aahp5GnwaexpoGnAachp0GnEadhp3GnUacxp4GmUaZhp+Gn8aehptGmcabhqAGn0aaxssGzEbNhsyG0AbQxtCGzAbNxs5GzsbOBs9Gz4bPBs6Gz8bLRsuG0UbRhtBGzQbLxs1G0cbRBszFtoW3xbkFuAW7hbxFvAW3hblFucW6RbmFusW7BbqFugW7RbbFtwW8xb0Fu8W4hbdFuMW9RbyFuEZzxnYGd0Z2RnnGeoZ6RnXGd4Z4BniGd8Z5BnlGeMZ4RnmGdQZ1RnsGe0Z6BnbGdYZ3BnuGesZ2hb/FwcXDRcIFxcXGhcZFwMXDhcQFxIXDxcUFxUXExcRFxYXABcBFxwXHRcYFwsXAhcMFx4XGxcJMH4wqTC2MKowwDDPMM4wjDC3MLkwuzC4ML0wvjC8MLowvzCIMIkw1jDXMMcwtDCLMLUw2DDVMKswjTCSMJcwkzChMKQwozCRMJgwmjCcMJkwnjCfMJ0wmzCgMI4wjzCmMKcwojCVMJAwljCoMKUwlDUaNTs1QDU8NUo1TTVMNR41QTVDNUU1QjVHNUg1RjVENUk1GzUcNU81UDVLNT41HTU/NVE1TjU9NR81JDUpNSU1MzU2NTU1IzUqNSw1LjUrNTA1MTUvNS01MjUgNSE1ODU5NTQ1JzUiNSg1OjU3NSYw+DD9MQIw/jEMMQ8xDjD8MQMxBTEHMQQxCTEKMQgxBjELMPkw+jERMRIxDTEAMPsxATETMRAw/zDdMOQw6TDlMPMw9zD2MOMw6jDsMO4w6zDwMPEw7zDtMPIw4DDhMRUxFjD0MOcw4jDoMRcxFDDmNWo1bzV0NXA1fjWBNYA1bjV1NXc1eTV2NXs1fDV6NXg1fTVrNWw1gzWENX81cjVtNXM1hTWCNXE1UjVXNVw1WDVmNWk1aDVWNV01XzVhNV41YzVkNWI1YDVlNVM1VDWHNYg1ZzVaNVU1WzWJNYY1WTGIMaoxrzGrMbkxwTHAMY0xsDGyMbQxsTG2MbcxtTGzMbgxijGLMcQxxTG6Ma0xjDGuMcYxwzGsNIs0rTSyNK40vDS/NL40kDSzNLU0tzS0NLk0ujS4NLY0uzSNNI40wTTCNL00sDSPNLE0wzTANK80kTSWNJs0lzSlNKg0pzSVNJw0njSgNJ00ojSjNKE0nzSkNJI0kzSqNKs0pjSZNJQ0mjSsNKk0mDGOMZMxmDGUMaIxpTGkMZIxmTGbMZ0xmjGfMaAxnjGcMaExjzGQMacxqDGjMZYxkTGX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AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACxFKw8AABb/AAAwihsQAAAAAAAAAAAAAAAAAAAAAAAAAAAqkAAAIjAAABssDfYAAAAAGXAZcCvUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAEAAQABAAEAAQABAAEAAQABAAEAAQABAAEwfTB9AAEAAQABAAEAAQABAAEAAQABAAEAAQABAAEAAQABAAEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAEAAQABAAEAAQABAAEAAQABAAEAAQABAAEAAQABAAEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAEAAQABAAEAAQABAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABqAABAAEAAQABAAEAAQABAAEAAQABAAEAAQABAAEAAQABAAEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAEAAQABAAE=', 'base64') as codes, '["","0","00","08","1","10","100","1000","10000","100000","1000000","10000000","100000000","1000000000","11","12","13","14","15","16","160","17","18","19","2","20","240","3","30","32","4","40","48","4rt","5","50","6","60","64","7","70","8","80","88","9","90","900","a","a e","a sha","a ya","aa","aai","aan","aay","ab","abs","ach","ad","ae","aeb","aebs","aech","aed","aeg","aegs","aeh","aej","aek","aekk","ael","aelb","aelg","aelh","aelm","aelp","aels","aelt","aem","aen","aeng","aenh","aenj","aep","aes","aess","aet","aeu","af","ag","ags","ah","ai","ai e","ai ei","ai kai","ai yi","ai zhu","ainn","aj","ak","akk","al","alb","alg","alh","alm","alp","als","alt","am","an","an gan","an han","an yan","an ye","ang","ang yang","anh","anj","ann","ao","ao niu","ao qiao","ao wa","ao xiao","ao you","ao yu","ap","as","ass","at","au","aue","aunn","av","aw","ax","ay","b","ba","ba ao","ba bo","ba fu","ba ke","ba pa","ba pi","ba quan","baak","baan","baat","bab","babs","bach","bad","bae","baeb","baebs","baech","baed","baeg","baegs","baeh","baej","baek","baekk","bael","baelb","baelg","baelh","baelm","baelp","baels","baelt","baem","baen","baeng","baenh","baenj","baep","baes","baess","baet","bag","bags","bah","bai","bai bei","bai bo","bai mo","bai pi","bai ting","baj","bak","bakk","bal","balb","balg","balh","balm","balp","bals","balt","bam","ban","ban bo","ban fen","ban pan","bang","bang beng","bang pang","bang peng","bang pou","banh","banj","bao","bao bo","bao bu","bao fu","bao pao","bao pu","bao shi","bap","bas","bass","bat","bax","bb","bba","bbap","bbat","bbax","bbe","bbep","bbex","bbi","bbie","bbiep","bbiet","bbiex","bbip","bbit","bbix","bbo","bbop","bbot","bbox","bbu","bbuo","bbuop","bbuox","bbup","bbur","bburx","bbut","bbux","bby","bbyp","bbyt","bbyx","bch","bd","be","beb","bebs","bech","bed","beg","begs","beh","bei","bei bai","bei bo","bei fei","bei mo","bei pei","bei pi","bei po","bej","bek","bekk","bel","belb","belg","belh","belm","belp","bels","belt","bem","ben","ben bi","ben fan","ben fei","beng","beng fang","beng feng","beng pei","beng peng","beng pian","benh","benj","beo","beob","beobs","beoch","beod","beog","beogs","beoh","beoj","beok","beokk","beol","beolb","beolg","beolh","beolm","beolp","beols","beolt","beom","beon","beong","beonh","beonj","beop","beos","beoss","beot","bep","bes","bess","bet","beu","beub","beubs","beuch","beud","beug","beugs","beuh","beuj","beuk","beukk","beul","beulb","beulg","beulh","beulm","beulp","beuls","beult","beum","beun","beung","beunh","beunj","beup","beus","beuss","beut","bex","bg","bh","bi","bi bei","bi ben","bi bie","bi bing","bi mi","bi pi","bi po","bi qi","bi tu","bian","bian guan","bian mian","bian pian","bian ying","biao","biao diu","biao hu","biao pao","bib","bibs","bich","bid","bie","biep","biet","biex","big","bigs","bih","bij","bik","bikk","bil","bilb","bilg","bilh","bilm","bilp","bils","bilt","bim","bin","bin bing","bin fen","bin pa","bin pian","bin pin","bing","bing ben","bing beng","bing fang","bing pin","bing ping","binh","binj","bip","bis","bismillahalrahmanalrahim","biss","bit","biu","bix","bj","bk","bl","blp","bm","bn","bo","bo ba","bo bai","bo bao","bo bei","bo bi","bo bu","bo di","bo jue","bo mo","bo pao","bo pi","bo po","boa","bob","bobs","boch","bod","boe","boeb","boebs","boech","boed","boeg","boegs","boeh","boej","boek","boekk","boel","boelb","boelg","boelh","boelm","boelp","boels","boelt","boem","boen","boeng","boenh","boenj","boep","boes","boess","boet","bog","bogs","boh","boj","bok","bokk","bol","bolb","bolg","bolh","bolm","bolp","bols","bolt","bom","bon","bong","bonh","bonj","boo","bop","bos","boss","bot","bou","box","bp","bs","bsb","bsd","bsg","bsj","bss","bst","bt","bu","bu bo","bu fou","bu pu","bub","bubs","buch","bud","bug","bugs","buh","bui","buib","buibs","buich","buid","buig","buigs","buih","buij","buik","buikk","buil","builb","builg","builh","builm","builp","buils","built","buim","buin","buing","buinh","buinj","buip","buis","buiss","buit","buj","buk","bukk","bul","bulb","bulg","bulh","bulm","bulp","buls","bult","bum","bun","bung","bunh","bunj","buo","buop","buox","bup","bur","burx","bus","buss","but","bux","bwa","bwab","bwabs","bwach","bwad","bwae","bwaeb","bwaebs","bwaech","bwaed","bwaeg","bwaegs","bwaeh","bwaej","bwaek","bwaekk","bwael","bwaelb","bwaelg","bwaelh","bwaelm","bwaelp","bwaels","bwaelt","bwaem","bwaen","bwaeng","bwaenh","bwaenj","bwaep","bwaes","bwaess","bwaet","bwag","bwags","bwah","bwaj","bwak","bwakk","bwal","bwalb","bwalg","bwalh","bwalm","bwalp","bwals","bwalt","bwam","bwan","bwang","bwanh","bwanj","bwap","bwas","bwass","bwat","bwe","bweb","bwebs","bwech","bwed","bweg","bwegs","bweh","bwej","bwek","bwekk","bwel","bwelb","bwelg","bwelh","bwelm","bwelp","bwels","bwelt","bwem","bwen","bweng","bwenh","bwenj","bwep","bwes","bwess","bwet","bwi","bwib","bwibs","bwich","bwid","bwig","bwigs","bwih","bwij","bwik","bwikk","bwil","bwilb","bwilg","bwilh","bwilm","bwilp","bwils","bwilt","bwim","bwin","bwing","bwinh","bwinj","bwip","bwis","bwiss","bwit","bwo","bwob","bwobs","bwoch","bwod","bwog","bwogs","bwoh","bwoj","bwok","bwokk","bwol","bwolb","bwolg","bwolh","bwolm","bwolp","bwols","bwolt","bwom","bwon","bwong","bwonh","bwonj","bwop","bwos","bwoss","bwot","bxg","by","bya","byab","byabs","byach","byad","byae","byaeb","byaebs","byaech","byaed","byaeg","byaegs","byaeh","byaej","byaek","byaekk","byael","byaelb","byaelg","byaelh","byaelm","byaelp","byaels","byaelt","byaem","byaen","byaeng","byaenh","byaenj","byaep","byaes","byaess","byaet","byag","byags","byah","byaj","byak","byakk","byal","byalb","byalg","byalh","byalm","byalp","byals","byalt","byam","byan","byang","byanh","byanj","byap","byas","byass","byat","bye","byeb","byebs","byech","byed","byeg","byegs","byeh","byej","byek","byekk","byel","byelb","byelg","byelh","byelm","byelp","byels","byelt","byem","byen","byeng","byenh","byenj","byeo","byeob","byeobs","byeoch","byeod","byeog","byeogs","byeoh","byeoj","byeok","byeokk","byeol","byeolb","byeolg","byeolh","byeolm","byeolp","byeols","byeolt","byeom","byeon","byeong","byeonh","byeonj","byeop","byeos","byeoss","byeot","byep","byes","byess","byet","byo","byob","byobs","byoch","byod","byog","byogs","byoh","byoj","byok","byokk","byol","byolb","byolg","byolh","byolm","byolp","byols","byolt","byom","byon","byong","byonh","byonj","byop","byos","byoss","byot","byp","byr","byrx","byt","byu","byub","byubs","byuch","byud","byug","byugs","byuh","byuj","byuk","byukk","byul","byulb","byulg","byulh","byulm","byulp","byuls","byult","byum","byun","byung","byunh","byunj","byup","byus","byuss","byut","byx","c","ca","ca sa","caa","caam","caan","caap","cai","cai si","cam","can","can qian","can shen","can sun","cang","cang chen","cang qiang","cang zang","cao","cao cong","cao sao","cap","cat","cau","cax","cbrt","cch","ce","ce ji","ce se","ce ze","cen","cen jin","ceng","ceng cheng","ceng zeng","ceoi","ceon","cep","cex","ch","cha","cha ca","cha chai","cha na","cha sha","cha zha","chab","chabs","chach","chad","chae","chaeb","chaebs","chaech","chaed","chaeg","chaegs","chaeh","chaej","chaek","chaekk","chael","chaelb","chaelg","chaelh","chaelm","chaelp","chaels","chaelt","chaem","chaen","chaeng","chaenh","chaenj","chaep","chaes","chaess","chaet","chag","chags","chah","chai","chai ca","chai cha","chai cuo","chaj","chak","chakk","chal","chalb","chalg","chalh","chalm","chalp","chals","chalt","cham","chan","chan can","chan chen","chan dan","chan jie","chan shan","chan sun","chan tan","chan xian","chan yan","chan yin","chan zhan","chang","chang an","chang dang","chang tang","chang zhang","chanh","chanj","chao","chao jiao","chao ju","chao ke","chao miao","chao zhao","chao zhuo","chap","chas","chass","chat","chax","che","che cao","che ju","cheb","chebs","chech","ched","cheg","chegs","cheh","chej","chek","chekk","chel","chelb","chelg","chelh","chelm","chelp","chels","chelt","chem","chen","chen cang","chen lin","chen shen","chen tian","chen xin","chen zhen","cheng","cheng chen","cheng deng","cheng sheng","cheng tang","cheng ting","cheng zheng","chenh","chenj","cheo","cheob","cheobs","cheoch","cheod","cheog","cheogs","cheoh","cheoj","cheok","cheokk","cheol","cheolb","cheolg","cheolh","cheolm","cheolp","cheols","cheolt","cheom","cheon","cheong","cheonh","cheonj","cheop","cheos","cheoss","cheot","chep","ches","chess","chet","cheu","cheub","cheubs","cheuch","cheud","cheug","cheugs","cheuh","cheuj","cheuk","cheukk","cheul","cheulb","cheulg","cheulh","cheulm","cheulp","cheuls","cheult","cheum","cheun","cheung","cheunh","cheunj","cheup","cheus","cheuss","cheut","chex","chh","chi","chi che","chi chuai","chi lai","chi li","chi nuo","chi qi","chi shi","chi si","chi xi","chi zhi","chib","chibs","chich","chid","chig","chigs","chih","chij","chik","chikk","chil","chilb","chilg","chilh","chilm","chilp","chils","chilt","chim","chin","ching","chinh","chinj","chip","chis","chiss","chit","chk","cho","choa","chob","chobs","choch","chod","choe","choeb","choebs","choech","choed","choeg","choegs","choeh","choej","choek","choekk","choel","choelb","choelg","choelh","choelm","choelp","choels","choelt","choem","choen","choeng","choenh","choenj","choep","choes","choess","choet","chog","chogs","choh","choj","chok","chokk","chol","cholb","cholg","cholh","cholm","cholp","chols","cholt","chom","chon","chong","chong dong","chong shuang","chong zhong","chonh","chonj","choo","chop","chos","choss","chot","chou","chou dai","chou dao","chou qiao","chou qiu","chou xiu","chou zhou","chou zou","chox","chu","chu ji","chu qi","chu qu","chu she","chu shou","chu ti","chu tou","chu xu","chu zhu","chu zou","chua","chua xu","chuai","chuai tuan","chuan","chuan zhi","chuan zhuan","chuang","chub","chubs","chuch","chud","chug","chugs","chuh","chui","chui chuan","chuib","chuibs","chuich","chuid","chuig","chuigs","chuih","chuij","chuik","chuikk","chuil","chuilb","chuilg","chuilh","chuilm","chuilp","chuils","chuilt","chuim","chuin","chuing","chuinh","chuinj","chuip","chuis","chuiss","chuit","chuj","chuk","chukk","chul","chulb","chulg","chulh","chulm","chulp","chuls","chult","chum","chun","chun zhun","chung","chunh","chunj","chuo","chuo chao","chuo chuai","chuo chui","chuo lai","chuo nao","chuo yue","chuo zhuo","chuop","chuot","chuox","chup","chur","churx","chus","chuss","chut","chux","chwa","chwab","chwabs","chwach","chwad","chwae","chwaeb","chwaebs","chwaech","chwaed","chwaeg","chwaegs","chwaeh","chwaej","chwaek","chwaekk","chwael","chwaelb","chwaelg","chwaelh","chwaelm","chwaelp","chwaels","chwaelt","chwaem","chwaen","chwaeng","chwaenh","chwaenj","chwaep","chwaes","chwaess","chwaet","chwag","chwags","chwah","chwaj","chwak","chwakk","chwal","chwalb","chwalg","chwalh","chwalm","chwalp","chwals","chwalt","chwam","chwan","chwang","chwanh","chwanj","chwap","chwas","chwass","chwat","chwe","chweb","chwebs","chwech","chwed","chweg","chwegs","chweh","chwej","chwek","chwekk","chwel","chwelb","chwelg","chwelh","chwelm","chwelp","chwels","chwelt","chwem","chwen","chweng","chwenh","chwenj","chwep","chwes","chwess","chwet","chwi","chwib","chwibs","chwich","chwid","chwig","chwigs","chwih","chwij","chwik","chwikk","chwil","chwilb","chwilg","chwilh","chwilm","chwilp","chwils","chwilt","chwim","chwin","chwing","chwinh","chwinj","chwip","chwis","chwiss","chwit","chwo","chwob","chwobs","chwoch","chwod","chwog","chwogs","chwoh","chwoj","chwok","chwokk","chwol","chwolb","chwolg","chwolh","chwolm","chwolp","chwols","chwolt","chwom","chwon","chwong","chwonh","chwonj","chwop","chwos","chwoss","chwot","chy","chya","chyab","chyabs","chyach","chyad","chyae","chyaeb","chyaebs","chyaech","chyaed","chyaeg","chyaegs","chyaeh","chyaej","chyaek","chyaekk","chyael","chyaelb","chyaelg","chyaelh","chyaelm","chyaelp","chyaels","chyaelt","chyaem","chyaen","chyaeng","chyaenh","chyaenj","chyaep","chyaes","chyaess","chyaet","chyag","chyags","chyah","chyaj","chyak","chyakk","chyal","chyalb","chyalg","chyalh","chyalm","chyalp","chyals","chyalt","chyam","chyan","chyang","chyanh","chyanj","chyap","chyas","chyass","chyat","chye","chyeb","chyebs","chyech","chyed","chyeg","chyegs","chyeh","chyej","chyek","chyekk","chyel","chyelb","chyelg","chyelh","chyelm","chyelp","chyels","chyelt","chyem","chyen","chyeng","chyenh","chyenj","chyeo","chyeob","chyeobs","chyeoch","chyeod","chyeog","chyeogs","chyeoh","chyeoj","chyeok","chyeokk","chyeol","chyeolb","chyeolg","chyeolh","chyeolm","chyeolp","chyeols","chyeolt","chyeom","chyeon","chyeong","chyeonh","chyeonj","chyeop","chyeos","chyeoss","chyeot","chyep","chyes","chyess","chyet","chyo","chyob","chyobs","chyoch","chyod","chyog","chyogs","chyoh","chyoj","chyok","chyokk","chyol","chyolb","chyolg","chyolh","chyolm","chyolp","chyols","chyolt","chyom","chyon","chyong","chyonh","chyonj","chyop","chyos","chyoss","chyot","chyp","chyr","chyrx","chyt","chyu","chyub","chyubs","chyuch","chyud","chyug","chyugs","chyuh","chyuj","chyuk","chyukk","chyul","chyulb","chyulg","chyulh","chyulm","chyulp","chyuls","chyult","chyum","chyun","chyung","chyunh","chyunj","chyup","chyus","chyuss","chyut","chyx","ci","ci cuo","ci zi","cie","ciep","ciet","ciex","cii","cik","cim","cin","cip","cit","ciu","cix","ciy","co","coek","coeng","cong","cong song","cong zong","coo","cop","cot","cou","cou zou","cox","cr","cs","cu","cu chu","cu ju","cu za","cu zuo","cuan","cuan zan","cui","cui qi","cui se","cui shuai","cui sui","cui zhi","cui zu","cui zui","cuk","cun","cun dou","cun zun","cung","cuo","cuo cha","cuo zhuai","cuo zuo","cuop","cuox","cup","cur","curx","cut","cux","cwa","cwaa","cwe","cwi","cwii","cwo","cwoo","cy","cyp","cyr","cyrx","cyt","cyu","cyun","cyx","d","da","da dai","da dan","da fu","da ta","da tai","da xia","da zha","daai","daam","daan","daap","daat","dab","dabs","dach","dachu","dad","dae","daeb","daebs","daech","daed","daeg","daegs","daeh","daej","daek","daekk","dael","daelb","daelg","daelh","daelm","daelp","daels","daelt","daem","daen","daeng","daenh","daenj","daep","daes","daess","daet","dag","dags","daguo","dah","dai","dai de","dai duo","dai tai","dai te","daj","dak","dakk","dal","dalb","dalg","dalh","dalm","dalp","dals","dalt","dam","dan","dan da","dan shan","dan shen","dan tan","dan zhan","dang","dang cheng","dang tan","dang tang","dang xiang","dang yang","danh","danj","dao","dao bian","dao chou","dao tao","dao tiao","dao zhou","dap","das","dass","dat","dau","dax","dayou","dazhuang","db","dch","dd","dda","ddap","ddat","ddax","dde","ddep","ddex","ddi","ddie","ddiep","ddiex","ddip","ddit","ddix","ddo","ddop","ddot","ddox","ddu","dduo","dduop","dduox","ddup","ddur","ddurx","ddut","ddux","de","de dei","de di","de te","de zhe","deb","debs","dech","ded","deg","degs","deh","dej","dek","dekk","del","delb","delg","delh","delm","delp","dels","delt","dem","den","deng","denh","denj","deo","deob","deobs","deoch","deod","deog","deogs","deoh","deoi","deoj","deok","deokk","deol","deolb","deolg","deolh","deolm","deolp","deols","deolt","deom","deon","deong","deonh","deonj","deop","deos","deoss","deot","dep","des","dess","det","deu","deub","deubs","deuch","deud","deug","deugs","deuh","deuj","deuk","deukk","deul","deulb","deulg","deulh","deulm","deulp","deuls","deult","deum","deun","deung","deunh","deunj","deup","deus","deuss","deut","dex","dg","dh","dha","dhe","dhi","dho","dhu","di","di chi","di dai","di de","di die","di duo","di fang","di lan","di shi","di ti","di tu","di zhi","di zhu","dia","dian","dian chen","dian die","dian tian","dian zhen","diao","diao di","diao dou","diao tiao","diao zhao","diao zhuo","dib","dibs","dich","did","die","die sha","die she","die ti","die tu","die ye","die zha","die zhi","diep","diex","dig","digs","dih","dij","dik","dikk","dil","dilb","dilg","dilh","dilm","dilp","dils","dilt","dim","din","ding","ding tian","ding ting","ding zheng","dinh","dinj","dip","dis","diss","dit","diu","dix","dj","dl","dla","dle","dli","dlo","dloo","dlu","dm","do","doa","dob","dobs","doch","dod","doe","doeb","doebs","doech","doed","doeg","doegs","doeh","doej","doek","doekk","doel","doelb","doelg","doelh","doelm","doelp","doels","doelt","doem","doen","doeng","doenh","doenj","doep","does","doess","doet","dog","dogs","doh","doi","doj","dok","dokk","dol","dolb","dolg","dolh","dolm","dolp","dols","dolt","dom","don","dong","dong tong","donh","donj","doo","dop","dos","doss","dot","dou","dou du","dou nuo","dou ru","dox","dram","ds","dsg","dt","du","du dai","du dou","du duo","du she","du shu","du zhuo","duan","duan zhi","dub","dubs","duch","dud","dug","dugs","duh","dui","dui dun","dui rui","dui zhui","duib","duibs","duich","duid","duig","duigs","duih","duij","duik","duikk","duil","duilb","duilg","duilh","duilm","duilp","duils","duilt","duim","duin","duing","duinh","duinj","duip","duis","duiss","duit","duj","duk","dukk","dul","dulb","dulg","dulh","dulm","dulp","duls","dult","dum","dun","dun cun","dun du","dun dui","dun shun","dun tun","dun zhuan","dung","dunh","dunj","duo","duo che","duo chuan","duo dui","duo hui","duo que","duo tuo","duo zha","duo zuo","duox","dup","dur","durx","dus","duss","dut","dux","dv","dw","dwa","dwab","dwabs","dwach","dwad","dwae","dwaeb","dwaebs","dwaech","dwaed","dwaeg","dwaegs","dwaeh","dwaej","dwaek","dwaekk","dwael","dwaelb","dwaelg","dwaelh","dwaelm","dwaelp","dwaels","dwaelt","dwaem","dwaen","dwaeng","dwaenh","dwaenj","dwaep","dwaes","dwaess","dwaet","dwag","dwags","dwah","dwaj","dwak","dwakk","dwal","dwalb","dwalg","dwalh","dwalm","dwalp","dwals","dwalt","dwam","dwan","dwang","dwanh","dwanj","dwap","dwas","dwass","dwat","dwe","dweb","dwebs","dwech","dwed","dweg","dwegs","dweh","dwej","dwek","dwekk","dwel","dwelb","dwelg","dwelh","dwelm","dwelp","dwels","dwelt","dwem","dwen","dweng","dwenh","dwenj","dwep","dwes","dwess","dwet","dwi","dwib","dwibs","dwich","dwid","dwig","dwigs","dwih","dwij","dwik","dwikk","dwil","dwilb","dwilg","dwilh","dwilm","dwilp","dwils","dwilt","dwim","dwin","dwing","dwinh","dwinj","dwip","dwis","dwiss","dwit","dwo","dwob","dwobs","dwoch","dwod","dwog","dwogs","dwoh","dwoj","dwok","dwokk","dwol","dwolb","dwolg","dwolh","dwolm","dwolp","dwols","dwolt","dwom","dwon","dwong","dwonh","dwonj","dwop","dwos","dwoss","dwot","dya","dyab","dyabs","dyach","dyad","dyae","dyaeb","dyaebs","dyaech","dyaed","dyaeg","dyaegs","dyaeh","dyaej","dyaek","dyaekk","dyael","dyaelb","dyaelg","dyaelh","dyaelm","dyaelp","dyaels","dyaelt","dyaem","dyaen","dyaeng","dyaenh","dyaenj","dyaep","dyaes","dyaess","dyaet","dyag","dyags","dyah","dyaj","dyak","dyakk","dyal","dyalb","dyalg","dyalh","dyalm","dyalp","dyals","dyalt","dyam","dyan","dyang","dyanh","dyanj","dyap","dyas","dyass","dyat","dye","dyeb","dyebs","dyech","dyed","dyeg","dyegs","dyeh","dyej","dyek","dyekk","dyel","dyelb","dyelg","dyelh","dyelm","dyelp","dyels","dyelt","dyem","dyen","dyeng","dyenh","dyenj","dyeo","dyeob","dyeobs","dyeoch","dyeod","dyeog","dyeogs","dyeoh","dyeoj","dyeok","dyeokk","dyeol","dyeolb","dyeolg","dyeolh","dyeolm","dyeolp","dyeols","dyeolt","dyeom","dyeon","dyeong","dyeonh","dyeonj","dyeop","dyeos","dyeoss","dyeot","dyep","dyes","dyess","dyet","dyo","dyob","dyobs","dyoch","dyod","dyog","dyogs","dyoh","dyoj","dyok","dyokk","dyol","dyolb","dyolg","dyolh","dyolm","dyolp","dyols","dyolt","dyom","dyon","dyong","dyonh","dyonj","dyop","dyos","dyoss","dyot","dyu","dyub","dyubs","dyuch","dyud","dyug","dyugs","dyuh","dyuj","dyuk","dyukk","dyul","dyulb","dyulg","dyulh","dyulm","dyulp","dyuls","dyult","dyum","dyun","dyung","dyunh","dyunj","dyup","dyus","dyuss","dyut","dz","dza","dze","dzh","dzi","dzo","dzoo","dzu","dzw","e","e an","e hua","e qi","e wu","e ya","e yan","e yi","ea","eb","ebs","ech","ed","ee","eg","egs","eh","ei","ei xi","ej","ek","ekk","el","elb","elg","elh","elm","elp","els","elt","em","en","en yun","eng","enh","enj","enn","eo","eob","eobs","eoch","eod","eoeu","eog","eogs","eoh","eoj","eok","eokk","eol","eolb","eolg","eolh","eolm","eolp","eols","eolt","eom","eon","eong","eonh","eonj","eoo","eop","eos","eoss","eot","eou","ep","er","er nai","er nu","er wa","es","ess","et","eu","eua","eub","eubs","euch","eud","eue","eueo","eueu","eug","eugs","euh","euj","euk","eukk","eul","eulb","eulg","eulh","eulm","eulp","euls","eult","eum","eun","eung","eunh","eunj","euo","eup","eus","euss","eut","euu","ex","ey","f","fa","fa bian","fa fei","fa pei","fa po","faa","faan","fan","fan bo","fan fu","fan gui","fan huan","fan pan","fan po","fang","fang bang","fang bing","fang pang","fap","fat","fau","fax","fe","fei","fei bi","fei fu","fei ku","fei pei","fei zi","fen","fen ben","fen bin","fen fei","feng","feng hong","feng peng","feng ping","ff","fi","fiao","fii","fip","fit","fix","fiy","fl","fng","fo","fo fu","fom","fong","foo","fop","fou","fou bo","fou pei","fou pi","fox","fu","fu bi","fu bo","fu bu","fu fan","fu fei","fu gui","fu m","fu nie","fu pao","fu pu","fu su","fu you","fu zhou","fui","fuk","fun","fung","fup","fur","furx","fut","futsu","fux","fwa","fwaa","fwe","fwi","fy","fya","fyp","fyt","fyx","g","ga","gaa","gaai","gaak","gaam","gaan","gaap","gab","gabs","gach","gad","gae","gaeb","gaebs","gaech","gaed","gaeg","gaegs","gaeh","gaej","gaek","gaekk","gael","gaelb","gaelg","gaelh","gaelm","gaelp","gaels","gaelt","gaem","gaen","gaeng","gaenh","gaenj","gaep","gaes","gaess","gaet","gag","gags","gah","gai","gai ai","gai ge","gai hai","gai qi","gai xi","gaj","gak","gakk","gal","galb","galg","galh","galm","galp","gals","galt","gam","gan","gan gong","gan han","gang","gang jiang","gang qiang","gang zhuang","ganh","ganj","gao","gao hao","gao yao","gap","gas","gass","gat","gau","gax","gb","gba","gbe","gbi","gbo","gbu","gch","gd","ge","ge ga","ge guo","ge he","ge ji","ge jia","ge le","ge li","ge lie","ge luo","ge ma","ge qiu","ge ta","ge yi","geb","gebs","gech","ged","geg","gegs","geh","gei","gei ji","gej","gek","gekk","gel","gelb","gelg","gelh","gelm","gelp","gels","gelt","gem","gen","gen hen","geng","geng huan","genh","genj","geo","geob","geobs","geoch","geod","geog","geogs","geoh","geoi","geoj","geok","geokk","geol","geolb","geolg","geolh","geolm","geolp","geols","geolt","geom","geon","geong","geonh","geonj","geop","geos","geoss","geot","gep","ges","gess","get","geu","geub","geubs","geuch","geud","geug","geugs","geuh","geuj","geuk","geukk","geul","geulb","geulg","geulh","geulm","geulp","geuls","geult","geum","geun","geung","geunh","geunj","geup","geus","geuss","geut","gex","gg","gga","ggap","ggat","ggax","gge","ggep","gget","ggex","ggi","ggie","ggiep","ggiex","ggit","ggix","ggo","ggop","ggot","ggox","ggu","gguo","gguop","gguot","gguox","ggup","ggur","ggurx","ggut","ggux","gh","gha","ghe","ghi","gho","ghoo","ghu","ghw","gi","gib","gibs","gich","gid","gie","giep","giet","giex","gig","gigs","gih","gij","gik","gikk","gil","gilb","gilg","gilh","gilm","gilp","gils","gilt","gim","gin","ging","ginh","ginj","gip","gis","giss","git","giu","gix","gk","gl","gn","go","goa","gob","gobs","goch","god","goe","goeb","goebs","goech","goed","goeg","goegs","goeh","goej","goek","goekk","goel","goelb","goelg","goelh","goelm","goelp","goels","goelt","goem","goen","goeng","goenh","goenj","goep","goes","goess","goet","gog","gogs","goh","goi","goj","gok","gokk","gol","golb","golg","golh","golm","golp","gols","golt","gom","gon","gong","gong gan","gong hong","gong wo","gong zhong","gonh","gonj","goo","gop","gos","goss","got","gotsu","gou","gou du","gou jiang","gou ju","gou qu","gox","gr","gs","gsg","gu","gu gai","gu gou","gu hu","gu jia","gu jie","gu ying","gu yu","gua","gua gu","gua guai","gua huo","gua kua","gua kuo","gua wo","guai","guai dai","guan","guan huan","guan kuang","guan quan","guan wan","guang","guang an","guang jiong","guang kuang","gub","gubs","guch","gud","gug","gugs","guh","gui","gui gua","gui hui","gui jiu","gui ju","gui jue","gui jun","gui kui","gui qiu","gui wei","gui xi","gui xie","guib","guibs","guich","guid","guig","guigs","guih","guij","guik","guikk","guil","guilb","guilg","guilh","guilm","guilp","guils","guilt","guim","guimei","guin","guing","guinh","guinj","guip","guis","guiss","guit","guj","guk","gukk","gul","gulb","gulg","gulh","gulm","gulp","guls","gult","gum","gun","gun hun","gung","gunh","gunj","guo","guo guai","guo guan","guo gui","guo kua","guo wo","guop","guot","guox","gup","gur","gurx","gus","guss","gut","gux","gv","gw","gwa","gwaan","gwab","gwabs","gwach","gwad","gwae","gwaeb","gwaebs","gwaech","gwaed","gwaeg","gwaegs","gwaeh","gwaej","gwaek","gwaekk","gwael","gwaelb","gwaelg","gwaelh","gwaelm","gwaelp","gwaels","gwaelt","gwaem","gwaen","gwaeng","gwaenh","gwaenj","gwaep","gwaes","gwaess","gwaet","gwag","gwags","gwah","gwai","gwaj","gwak","gwakk","gwal","gwalb","gwalg","gwalh","gwalm","gwalp","gwals","gwalt","gwam","gwan","gwang","gwanh","gwanj","gwap","gwas","gwass","gwat","gwe","gweb","gwebs","gwech","gwed","gweg","gwegs","gweh","gwej","gwek","gwekk","gwel","gwelb","gwelg","gwelh","gwelm","gwelp","gwels","gwelt","gwem","gwen","gweng","gwenh","gwenj","gwep","gwes","gwess","gwet","gwi","gwib","gwibs","gwich","gwid","gwig","gwigs","gwih","gwij","gwik","gwikk","gwil","gwilb","gwilg","gwilh","gwilm","gwilp","gwils","gwilt","gwim","gwin","gwing","gwinh","gwinj","gwip","gwis","gwiss","gwit","gwo","gwob","gwobs","gwoch","gwod","gwog","gwogs","gwoh","gwoj","gwok","gwokk","gwol","gwolb","gwolg","gwolh","gwolm","gwolp","gwols","gwolt","gwom","gwon","gwong","gwonh","gwonj","gwop","gwos","gwoss","gwot","gy","gya","gyab","gyabs","gyach","gyad","gyae","gyaeb","gyaebs","gyaech","gyaed","gyaeg","gyaegs","gyaeh","gyaej","gyaek","gyaekk","gyael","gyaelb","gyaelg","gyaelh","gyaelm","gyaelp","gyaels","gyaelt","gyaem","gyaen","gyaeng","gyaenh","gyaenj","gyaep","gyaes","gyaess","gyaet","gyag","gyags","gyah","gyaj","gyak","gyakk","gyal","gyalb","gyalg","gyalh","gyalm","gyalp","gyals","gyalt","gyam","gyan","gyang","gyanh","gyanj","gyap","gyas","gyass","gyat","gye","gyeb","gyebs","gyech","gyed","gyeg","gyegs","gyeh","gyej","gyek","gyekk","gyel","gyelb","gyelg","gyelh","gyelm","gyelp","gyels","gyelt","gyem","gyen","gyeng","gyenh","gyenj","gyeo","gyeob","gyeobs","gyeoch","gyeod","gyeog","gyeogs","gyeoh","gyeoj","gyeok","gyeokk","gyeol","gyeolb","gyeolg","gyeolh","gyeolm","gyeolp","gyeols","gyeolt","gyeom","gyeon","gyeong","gyeonh","gyeonj","gyeop","gyeos","gyeoss","gyeot","gyep","gyes","gyess","gyet","gyi","gyo","gyob","gyobs","gyoch","gyod","gyog","gyogs","gyoh","gyoj","gyok","gyokk","gyol","gyolb","gyolg","gyolh","gyolm","gyolp","gyols","gyolt","gyom","gyon","gyong","gyonh","gyonj","gyop","gyos","gyoss","gyot","gyu","gyub","gyubs","gyuch","gyud","gyug","gyugs","gyuh","gyuj","gyuk","gyukk","gyul","gyulb","gyulg","gyulh","gyulm","gyulp","gyuls","gyult","gyum","gyun","gyung","gyunh","gyunj","gyup","gyus","gyuss","gyut","h","ha","ha ge","ha ke","ha po","haa","haak","haam","haan","haap","haau","hab","habs","hach","had","hae","haeb","haebs","haech","haed","haeg","haegs","haeh","haej","haek","haekk","hael","haelb","haelg","haelh","haelm","haelp","haels","haelt","haem","haen","haeng","haenh","haenj","haep","haes","haess","haet","hag","hags","hah","hai","hai huan","hai jie","hai ke","haj","hak","hakk","hal","halb","halg","halh","halm","halp","hals","halt","ham","han","han an","han bi","han dang","han gan","han jian","han nan","han qin","han ran","hang","hang ben","hanh","hanj","hao","hao gao","hao jiao","hao mao","hao xia","hao xiao","hao xue","hao yi","hap","has","hass","hat","hau","hax","hb","he","he a","he ge","he hu","he huo","he jie","he ke","he mo","he qia","he qiao","he xia","he xiao","he xie","he ye","heb","hebs","hech","hed","heg","hegs","heh","hei","hei hai","hei mo","hej","hek","hekk","hel","helb","helg","helh","helm","help","hels","helt","hem","hen","heng","heng guang","heng hang","heng hng","heng peng","henh","henj","heo","heob","heobs","heoch","heod","heog","heogs","heoh","heoi","heoj","heok","heokk","heol","heolb","heolg","heolh","heolm","heolp","heols","heolt","heom","heon","heong","heonh","heonj","heop","heos","heoss","heot","hep","hes","hess","het","heu","heub","heubs","heuch","heud","heug","heugs","heuh","heuj","heuk","heukk","heul","heulb","heulg","heulh","heulm","heulp","heuls","heult","heum","heun","heung","heunh","heunj","heup","heus","heuss","heut","hex","hg","hh","hi","hib","hibs","hich","hid","hie","hiex","hig","higs","hih","hii","hij","hik","hikk","hil","hilb","hilg","hilh","hilm","hilp","hils","hilt","him","hin","hing","hinh","hinj","hip","his","hiss","hit","hiu","hk","hl","hla","hlaa","hlap","hlat","hlax","hle","hlep","hlex","hli","hlie","hliep","hliex","hlii","hlip","hlit","hlix","hlo","hlop","hlox","hlu","hluo","hluop","hluox","hlup","hlur","hlurx","hlut","hluu","hlux","hly","hlyp","hlyr","hlyrx","hlyt","hlyx","hm","hma","hmap","hmat","hmax","hmi","hmie","hmiep","hmiex","hmip","hmit","hmix","hmo","hmop","hmot","hmox","hmu","hmuo","hmuop","hmuox","hmup","hmur","hmurx","hmut","hmux","hmy","hmyp","hmyr","hmyrx","hmyx","hn","hna","hnap","hnat","hnax","hne","hnep","hnex","hni","hnie","hniep","hniet","hniex","hnip","hnit","hnix","hnop","hnot","hnox","hnuo","hnuox","hnut","ho","hoa","hob","hobs","hoch","hod","hoe","hoeb","hoebs","hoech","hoed","hoeg","hoegs","hoeh","hoej","hoek","hoekk","hoel","hoelb","hoelg","hoelh","hoelm","hoelp","hoels","hoelt","hoem","hoen","hoeng","hoenh","hoenj","hoep","hoes","hoess","hoet","hog","hogs","hoh","hoj","hok","hokk","hol","holb","holg","holh","holm","holp","hols","holt","hom","hon","hong","hong gong","hong hou","hong jiang","hong juan","hong long","hong pang","hong qing","hong xiang","honh","honj","hop","hos","hoss","hot","hou","hou qu","hou xiang","hou xu","hox","hp","hpwg","hs","ht","hu","hu chi","hu chu","hu di","hu gu","hu huang","hu huo","hu kua","hu xi","hu xia","hu xu","hua","hua gua","hua huo","hua ke","hua qi","hua wu","hua xie","hua xu","huai","huai gui","huai hui","huai pei","huai shi","huai wai","huan","huan hai","huan quan","huan wan","huan xun","huan ye","huan yuan","huang","huang guang","huang guo","huang mang","huang yong","hub","hubs","huch","hud","hug","hugs","huh","hui","hui duo","hui hu","hui hun","hui huo","hui kuai","hui min","hui sui","hui wei","hui xie","hui yun","huib","huibs","huich","huid","huig","huigs","huih","huij","huik","huikk","huil","huilb","huilg","huilh","huilm","huilp","huils","huilt","huim","huin","huing","huinh","huinj","huip","huis","huiss","huit","huj","huk","hukk","hul","hulb","hulg","hulh","hulm","hulp","huls","hult","hum","hun","hun hui","hun kun","hun mei","hun men","hun xun","hung","hunh","hunj","huo","huo biao","huo chi","huo hua","huo kuo","huo o","huo shan","huo xu","huo yue","huop","huot","huox","hup","hus","huss","hut","huu","hv","hw","hwa","hwab","hwabs","hwach","hwad","hwae","hwaeb","hwaebs","hwaech","hwaed","hwaeg","hwaegs","hwaeh","hwaej","hwaek","hwaekk","hwael","hwaelb","hwaelg","hwaelh","hwaelm","hwaelp","hwaels","hwaelt","hwaem","hwaen","hwaeng","hwaenh","hwaenj","hwaep","hwaes","hwaess","hwaet","hwag","hwags","hwah","hwaj","hwak","hwakk","hwal","hwalb","hwalg","hwalh","hwalm","hwalp","hwals","hwalt","hwam","hwan","hwang","hwanh","hwanj","hwap","hwas","hwass","hwat","hwe","hweb","hwebs","hwech","hwed","hweg","hwegs","hweh","hwej","hwek","hwekk","hwel","hwelb","hwelg","hwelh","hwelm","hwelp","hwels","hwelt","hwem","hwen","hweng","hwenh","hwenj","hwep","hwes","hwess","hwet","hwi","hwib","hwibs","hwich","hwid","hwig","hwigs","hwih","hwij","hwik","hwikk","hwil","hwilb","hwilg","hwilh","hwilm","hwilp","hwils","hwilt","hwim","hwin","hwing","hwinh","hwinj","hwip","hwis","hwiss","hwit","hwo","hwob","hwobs","hwoch","hwod","hwog","hwogs","hwoh","hwoj","hwok","hwokk","hwol","hwolb","hwolg","hwolh","hwolm","hwolp","hwols","hwolt","hwom","hwon","hwong","hwonh","hwonj","hwop","hwos","hwoss","hwot","hxa","hxap","hxat","hxax","hxe","hxep","hxex","hxg","hxi","hxie","hxiep","hxiet","hxiex","hxip","hxit","hxix","hxo","hxop","hxot","hxox","hxuo","hxuop","hxuot","hxuox","hxwg","hy","hya","hyab","hyabs","hyach","hyad","hyae","hyaeb","hyaebs","hyaech","hyaed","hyaeg","hyaegs","hyaeh","hyaej","hyaek","hyaekk","hyael","hyaelb","hyaelg","hyaelh","hyaelm","hyaelp","hyaels","hyaelt","hyaem","hyaen","hyaeng","hyaenh","hyaenj","hyaep","hyaes","hyaess","hyaet","hyag","hyags","hyah","hyaj","hyak","hyakk","hyal","hyalb","hyalg","hyalh","hyalm","hyalp","hyals","hyalt","hyam","hyan","hyang","hyanh","hyanj","hyap","hyas","hyass","hyat","hye","hyeb","hyebs","hyech","hyed","hyeg","hyegs","hyeh","hyej","hyek","hyekk","hyel","hyelb","hyelg","hyelh","hyelm","hyelp","hyels","hyelt","hyem","hyen","hyeng","hyenh","hyenj","hyeo","hyeob","hyeobs","hyeoch","hyeod","hyeog","hyeogs","hyeoh","hyeoj","hyeok","hyeokk","hyeol","hyeolb","hyeolg","hyeolh","hyeolm","hyeolp","hyeols","hyeolt","hyeom","hyeon","hyeong","hyeonh","hyeonj","hyeop","hyeos","hyeoss","hyeot","hyep","hyes","hyess","hyet","hyi","hyo","hyob","hyobs","hyoch","hyod","hyog","hyogs","hyoh","hyoj","hyok","hyokk","hyol","hyolb","hyolg","hyolh","hyolm","hyolp","hyols","hyolt","hyom","hyon","hyong","hyonh","hyonj","hyop","hyos","hyoss","hyot","hyu","hyub","hyubs","hyuch","hyud","hyug","hyugs","hyuh","hyuj","hyuk","hyukk","hyul","hyulb","hyulg","hyulh","hyulm","hyulp","hyuls","hyult","hyum","hyun","hyung","hyunh","hyunj","hyup","hyus","hyuss","hyut","hz","hzg","hzt","hzw","hzwg","hzz","hzzp","hzzz","hzzzg","i","ia","ib","ibs","ich","id","ie","iep","iet","ieu","iex","ig","igs","ih","ii","ij","ik","ikk","il","ilb","ilg","ilh","ilm","ilp","ils","ilt","im","in","ing","inh","inj","inn","io","ioi","ip","ir","is","iss","it","iu","ix","iy","iya","iyae","iyao","iye","iyeo","iyo","iyu","j","ja","jab","jabs","jach","jad","jae","jaeb","jaebs","jaech","jaed","jaeg","jaegs","jaeh","jaej","jaek","jaekk","jael","jaelb","jaelg","jaelh","jaelm","jaelp","jaels","jaelt","jaem","jaen","jaeng","jaenh","jaenj","jaep","jaes","jaess","jaet","jag","jags","jah","jaj","jak","jakk","jal","jalb","jalg","jalh","jalm","jalp","jals","jalt","jam","jan","jang","janh","janj","jap","jas","jass","jat","jau","jb","je","jeb","jebs","jech","jed","jeg","jegs","jeh","jej","jek","jekk","jel","jelb","jelg","jelh","jelm","jelp","jels","jelt","jem","jen","jeng","jenh","jenj","jeo","jeob","jeobs","jeoch","jeod","jeog","jeogs","jeoh","jeoi","jeoj","jeok","jeokk","jeol","jeolb","jeolg","jeolh","jeolm","jeolp","jeols","jeolt","jeom","jeon","jeong","jeonh","jeonj","jeop","jeos","jeoss","jeot","jep","jes","jess","jet","jeu","jeub","jeubs","jeuch","jeud","jeug","jeugs","jeuh","jeuj","jeuk","jeukk","jeul","jeulb","jeulg","jeulh","jeulm","jeulp","jeuls","jeult","jeum","jeun","jeung","jeunh","jeunj","jeup","jeus","jeuss","jeut","jh","ji","ji bi","ji ci","ji cuo","ji gui","ji jiao","ji jie","ji qi","ji sha","ji she","ji xi","ji xue","ji zhai","ji zhi","ji zi","jia","jia ga","jia gu","jia jie","jia qia","jia qian","jia qie","jia xia","jia ya","jian","jian bian","jian chan","jian chen","jian cun","jian jin","jian kan","jian lan","jian nan","jian qian","jian san","jian xian","jian yan","jian zan","jian zhan","jian zun","jiang","jiang qiang","jiang xiang","jiao","jiao chao","jiao dao","jiao jue","jiao ku","jiao liao","jiao qiao","jiao qiu","jiao xiao","jiao yao","jiao zhuo","jiaren","jib","jibs","jich","jid","jie","jie gai","jie ge","jie ji","jie jia","jie ke","jie qi","jie qie","jie sha","jie suo","jie xie","jie ya","jie zan","jie zhe","jiep","jiet","jiex","jig","jigs","jih","jij","jiji","jik","jikk","jil","jilb","jilg","jilh","jilm","jilp","jils","jilt","jim","jin","jin guan","jin jing","jin qin","jin qun","jin san","jin yin","jing","jing cheng","jing dan","jing geng","jing liang","jing qing","jing xing","jing ying","jing zhen","jinh","jinj","jiong","jiong gui","jip","jis","jiss","jit","jiu","jiu le","jiu liao","jiu liu","jiu you","jix","jj","jja","jjab","jjabs","jjach","jjad","jjae","jjaeb","jjaebs","jjaech","jjaed","jjaeg","jjaegs","jjaeh","jjaej","jjaek","jjaekk","jjael","jjaelb","jjaelg","jjaelh","jjaelm","jjaelp","jjaels","jjaelt","jjaem","jjaen","jjaeng","jjaenh","jjaenj","jjaep","jjaes","jjaess","jjaet","jjag","jjags","jjah","jjaj","jjak","jjakk","jjal","jjalb","jjalg","jjalh","jjalm","jjalp","jjals","jjalt","jjam","jjan","jjang","jjanh","jjanj","jjap","jjas","jjass","jjat","jje","jjeb","jjebs","jjech","jjed","jjeg","jjegs","jjeh","jjej","jjek","jjekk","jjel","jjelb","jjelg","jjelh","jjelm","jjelp","jjels","jjelt","jjem","jjen","jjeng","jjenh","jjenj","jjeo","jjeob","jjeobs","jjeoch","jjeod","jjeog","jjeogs","jjeoh","jjeoj","jjeok","jjeokk","jjeol","jjeolb","jjeolg","jjeolh","jjeolm","jjeolp","jjeols","jjeolt","jjeom","jjeon","jjeong","jjeonh","jjeonj","jjeop","jjeos","jjeoss","jjeot","jjep","jjes","jjess","jjet","jjeu","jjeub","jjeubs","jjeuch","jjeud","jjeug","jjeugs","jjeuh","jjeuj","jjeuk","jjeukk","jjeul","jjeulb","jjeulg","jjeulh","jjeulm","jjeulp","jjeuls","jjeult","jjeum","jjeun","jjeung","jjeunh","jjeunj","jjeup","jjeus","jjeuss","jjeut","jjh","jji","jjib","jjibs","jjich","jjid","jjie","jjiep","jjiet","jjiex","jjig","jjigs","jjih","jjij","jjik","jjikk","jjil","jjilb","jjilg","jjilh","jjilm","jjilp","jjils","jjilt","jjim","jjin","jjing","jjinh","jjinj","jjip","jjis","jjiss","jjit","jjix","jjo","jjob","jjobs","jjoch","jjod","jjoe","jjoeb","jjoebs","jjoech","jjoed","jjoeg","jjoegs","jjoeh","jjoej","jjoek","jjoekk","jjoel","jjoelb","jjoelg","jjoelh","jjoelm","jjoelp","jjoels","jjoelt","jjoem","jjoen","jjoeng","jjoenh","jjoenj","jjoep","jjoes","jjoess","jjoet","jjog","jjogs","jjoh","jjoj","jjok","jjokk","jjol","jjolb","jjolg","jjolh","jjolm","jjolp","jjols","jjolt","jjom","jjon","jjong","jjonh","jjonj","jjop","jjos","jjoss","jjot","jjox","jju","jjub","jjubs","jjuch","jjud","jjug","jjugs","jjuh","jjui","jjuib","jjuibs","jjuich","jjuid","jjuig","jjuigs","jjuih","jjuij","jjuik","jjuikk","jjuil","jjuilb","jjuilg","jjuilh","jjuilm","jjuilp","jjuils","jjuilt","jjuim","jjuin","jjuing","jjuinh","jjuinj","jjuip","jjuis","jjuiss","jjuit","jjuj","jjuk","jjukk","jjul","jjulb","jjulg","jjulh","jjulm","jjulp","jjuls","jjult","jjum","jjun","jjung","jjunh","jjunj","jjuo","jjuop","jjuox","jjup","jjur","jjurx","jjus","jjuss","jjut","jjux","jjwa","jjwab","jjwabs","jjwach","jjwad","jjwae","jjwaeb","jjwaebs","jjwaech","jjwaed","jjwaeg","jjwaegs","jjwaeh","jjwaej","jjwaek","jjwaekk","jjwael","jjwaelb","jjwaelg","jjwaelh","jjwaelm","jjwaelp","jjwaels","jjwaelt","jjwaem","jjwaen","jjwaeng","jjwaenh","jjwaenj","jjwaep","jjwaes","jjwaess","jjwaet","jjwag","jjwags","jjwah","jjwaj","jjwak","jjwakk","jjwal","jjwalb","jjwalg","jjwalh","jjwalm","jjwalp","jjwals","jjwalt","jjwam","jjwan","jjwang","jjwanh","jjwanj","jjwap","jjwas","jjwass","jjwat","jjwe","jjweb","jjwebs","jjwech","jjwed","jjweg","jjwegs","jjweh","jjwej","jjwek","jjwekk","jjwel","jjwelb","jjwelg","jjwelh","jjwelm","jjwelp","jjwels","jjwelt","jjwem","jjwen","jjweng","jjwenh","jjwenj","jjwep","jjwes","jjwess","jjwet","jjwi","jjwib","jjwibs","jjwich","jjwid","jjwig","jjwigs","jjwih","jjwij","jjwik","jjwikk","jjwil","jjwilb","jjwilg","jjwilh","jjwilm","jjwilp","jjwils","jjwilt","jjwim","jjwin","jjwing","jjwinh","jjwinj","jjwip","jjwis","jjwiss","jjwit","jjwo","jjwob","jjwobs","jjwoch","jjwod","jjwog","jjwogs","jjwoh","jjwoj","jjwok","jjwokk","jjwol","jjwolb","jjwolg","jjwolh","jjwolm","jjwolp","jjwols","jjwolt","jjwom","jjwon","jjwong","jjwonh","jjwonj","jjwop","jjwos","jjwoss","jjwot","jjy","jjya","jjyab","jjyabs","jjyach","jjyad","jjyae","jjyaeb","jjyaebs","jjyaech","jjyaed","jjyaeg","jjyaegs","jjyaeh","jjyaej","jjyaek","jjyaekk","jjyael","jjyaelb","jjyaelg","jjyaelh","jjyaelm","jjyaelp","jjyaels","jjyaelt","jjyaem","jjyaen","jjyaeng","jjyaenh","jjyaenj","jjyaep","jjyaes","jjyaess","jjyaet","jjyag","jjyags","jjyah","jjyaj","jjyak","jjyakk","jjyal","jjyalb","jjyalg","jjyalh","jjyalm","jjyalp","jjyals","jjyalt","jjyam","jjyan","jjyang","jjyanh","jjyanj","jjyap","jjyas","jjyass","jjyat","jjye","jjyeb","jjyebs","jjyech","jjyed","jjyeg","jjyegs","jjyeh","jjyej","jjyek","jjyekk","jjyel","jjyelb","jjyelg","jjyelh","jjyelm","jjyelp","jjyels","jjyelt","jjyem","jjyen","jjyeng","jjyenh","jjyenj","jjyeo","jjyeob","jjyeobs","jjyeoch","jjyeod","jjyeog","jjyeogs","jjyeoh","jjyeoj","jjyeok","jjyeokk","jjyeol","jjyeolb","jjyeolg","jjyeolh","jjyeolm","jjyeolp","jjyeols","jjyeolt","jjyeom","jjyeon","jjyeong","jjyeonh","jjyeonj","jjyeop","jjyeos","jjyeoss","jjyeot","jjyep","jjyes","jjyess","jjyet","jjyo","jjyob","jjyobs","jjyoch","jjyod","jjyog","jjyogs","jjyoh","jjyoj","jjyok","jjyokk","jjyol","jjyolb","jjyolg","jjyolh","jjyolm","jjyolp","jjyols","jjyolt","jjyom","jjyon","jjyong","jjyonh","jjyonj","jjyop","jjyos","jjyoss","jjyot","jjyp","jjyt","jjyu","jjyub","jjyubs","jjyuch","jjyud","jjyug","jjyugs","jjyuh","jjyuj","jjyuk","jjyukk","jjyul","jjyulb","jjyulg","jjyulh","jjyulm","jjyulp","jjyuls","jjyult","jjyum","jjyun","jjyung","jjyunh","jjyunj","jjyup","jjyus","jjyuss","jjyut","jjyx","jn","jny","jo","joa","job","jobs","joch","jod","joe","joeb","joebs","joech","joed","joeg","joegs","joeh","joej","joek","joekk","joel","joelb","joelg","joelh","joelm","joelp","joels","joelt","joem","joen","joeng","joenh","joenj","joep","joes","joess","joet","jog","jogs","joh","joj","jok","jokk","jol","jolb","jolg","jolh","jolm","jolp","jols","jolt","jom","jon","jong","jonh","jonj","joo","jop","jos","joss","jot","jox","jpp","ju","ju cha","ju che","ju gou","ju ji","ju jie","ju jue","ju lou","ju qie","ju qu","ju xu","juan","juan jian","juan quan","juan xuan","juan ye","juan zui","jub","jubs","juch","jud","jue","jue gui","jue ji","jue jiao","jue qiong","jue que","jue xue","jue zhang","jue zhuo","jug","jugs","juh","jui","juib","juibs","juich","juid","juig","juigs","juih","juij","juik","juikk","juil","juilb","juilg","juilh","juilm","juilp","juils","juilt","juim","juin","juing","juinh","juinj","juip","juis","juiss","juit","juj","juk","jukk","jul","julb","julg","julh","julm","julp","juls","jult","jum","jun","jun juan","jun pei","jun qu","jun qun","jun suo","jun xun","jung","junh","junj","juo","juop","juot","juox","jup","jur","jurx","jus","juss","jut","jux","jwa","jwab","jwabs","jwach","jwad","jwae","jwaeb","jwaebs","jwaech","jwaed","jwaeg","jwaegs","jwaeh","jwaej","jwaek","jwaekk","jwael","jwaelb","jwaelg","jwaelh","jwaelm","jwaelp","jwaels","jwaelt","jwaem","jwaen","jwaeng","jwaenh","jwaenj","jwaep","jwaes","jwaess","jwaet","jwag","jwags","jwah","jwaj","jwak","jwakk","jwal","jwalb","jwalg","jwalh","jwalm","jwalp","jwals","jwalt","jwam","jwan","jwang","jwanh","jwanj","jwap","jwas","jwass","jwat","jwe","jweb","jwebs","jwech","jwed","jweg","jwegs","jweh","jwej","jwek","jwekk","jwel","jwelb","jwelg","jwelh","jwelm","jwelp","jwels","jwelt","jwem","jwen","jweng","jwenh","jwenj","jwep","jwes","jwess","jwet","jwi","jwib","jwibs","jwich","jwid","jwig","jwigs","jwih","jwij","jwik","jwikk","jwil","jwilb","jwilg","jwilh","jwilm","jwilp","jwils","jwilt","jwim","jwin","jwing","jwinh","jwinj","jwip","jwis","jwiss","jwit","jwo","jwob","jwobs","jwoch","jwod","jwog","jwogs","jwoh","jwoj","jwok","jwokk","jwol","jwolb","jwolg","jwolh","jwolm","jwolp","jwols","jwolt","jwom","jwon","jwong","jwonh","jwonj","jwop","jwos","jwoss","jwot","jy","jya","jyab","jyabs","jyach","jyad","jyae","jyaeb","jyaebs","jyaech","jyaed","jyaeg","jyaegs","jyaeh","jyaej","jyaek","jyaekk","jyael","jyaelb","jyaelg","jyaelh","jyaelm","jyaelp","jyaels","jyaelt","jyaem","jyaen","jyaeng","jyaenh","jyaenj","jyaep","jyaes","jyaess","jyaet","jyag","jyags","jyah","jyaj","jyak","jyakk","jyal","jyalb","jyalg","jyalh","jyalm","jyalp","jyals","jyalt","jyam","jyan","jyang","jyanh","jyanj","jyap","jyas","jyass","jyat","jye","jyeb","jyebs","jyech","jyed","jyeg","jyegs","jyeh","jyej","jyek","jyekk","jyel","jyelb","jyelg","jyelh","jyelm","jyelp","jyels","jyelt","jyem","jyen","jyeng","jyenh","jyenj","jyeo","jyeob","jyeobs","jyeoch","jyeod","jyeog","jyeogs","jyeoh","jyeoj","jyeok","jyeokk","jyeol","jyeolb","jyeolg","jyeolh","jyeolm","jyeolp","jyeols","jyeolt","jyeom","jyeon","jyeong","jyeonh","jyeonj","jyeop","jyeos","jyeoss","jyeot","jyep","jyes","jyess","jyet","jyo","jyob","jyobs","jyoch","jyod","jyog","jyogs","jyoh","jyoj","jyok","jyokk","jyol","jyolb","jyolg","jyolh","jyolm","jyolp","jyols","jyolt","jyom","jyon","jyong","jyonh","jyonj","jyop","jyos","jyoss","jyot","jyp","jyr","jyrx","jyt","jyu","jyub","jyubs","jyuch","jyud","jyug","jyugs","jyuh","jyuj","jyuk","jyukk","jyul","jyulb","jyulg","jyulh","jyulm","jyulp","jyuls","jyult","jyum","jyun","jyung","jyunh","jyunj","jyup","jyus","jyuss","jyut","jyx","k","ka","ka ga","ka qia","kaa","kab","kabs","kach","kad","kae","kaeb","kaebs","kaech","kaed","kaeg","kaegs","kaeh","kaej","kaek","kaekk","kael","kaelb","kaelg","kaelh","kaelm","kaelp","kaels","kaelt","kaem","kaen","kaeng","kaenh","kaenj","kaep","kaes","kaess","kaet","kag","kags","kah","kai","kai ai","kai ge","kai jie","kai qi","kai xi","kaj","kak","kakk","kal","kalb","kalg","kalh","kalm","kalp","kals","kalt","kam","kan","kan han","kan jian","kan ke","kan qian","kan xian","kan zhan","kang","kang gang","kang hang","kang jing","kanh","kanj","kao","kao hao","kao qiao","kap","kas","kashidori","kass","kat","kau","kax","kay","kd","ke","ke e","ke he","ke huo","ke jie","ke qia","ke qiao","keb","kebs","kech","ked","keg","kegs","keh","kei","kei ke","kej","kek","kekk","kel","kelb","kelg","kelh","kelm","kelp","kels","kelt","kem","ken","ken kun","keng","keng hang","keng qian","kenh","kenj","keo","keob","keobs","keoch","keod","keog","keogs","keoh","keoi","keoj","keok","keokk","keol","keolb","keolg","keolh","keolm","keolp","keols","keolt","keom","keon","keong","keonh","keonj","keop","keos","keoss","keot","kep","kes","kess","ket","keu","keub","keubs","keuch","keud","keug","keugs","keuh","keuj","keuk","keukk","keul","keulb","keulg","keulh","keulm","keulp","keuls","keult","keum","keun","keung","keunh","keunj","keup","keus","keuss","keut","kex","kh","kha","khe","khi","kho","khoo","khr","khu","ki","kib","kibs","kich","kid","kie","kiep","kiex","kig","kigs","kih","kii","kij","kik","kikk","kil","kilb","kilg","kilh","kilm","kilp","kils","kilt","kim","kin","king","kinh","kinj","kip","kis","kiss","kit","kiu","kix","kiy","kk","kka","kkab","kkabs","kkach","kkad","kkae","kkaeb","kkaebs","kkaech","kkaed","kkaeg","kkaegs","kkaeh","kkaej","kkaek","kkaekk","kkael","kkaelb","kkaelg","kkaelh","kkaelm","kkaelp","kkaels","kkaelt","kkaem","kkaen","kkaeng","kkaenh","kkaenj","kkaep","kkaes","kkaess","kkaet","kkag","kkags","kkah","kkaj","kkak","kkakk","kkal","kkalb","kkalg","kkalh","kkalm","kkalp","kkals","kkalt","kkam","kkan","kkang","kkanh","kkanj","kkap","kkas","kkass","kkat","kke","kkeb","kkebs","kkech","kked","kkeg","kkegs","kkeh","kkej","kkek","kkekk","kkel","kkelb","kkelg","kkelh","kkelm","kkelp","kkels","kkelt","kkem","kken","kkeng","kkenh","kkenj","kkeo","kkeob","kkeobs","kkeoch","kkeod","kkeog","kkeogs","kkeoh","kkeoj","kkeok","kkeokk","kkeol","kkeolb","kkeolg","kkeolh","kkeolm","kkeolp","kkeols","kkeolt","kkeom","kkeon","kkeong","kkeonh","kkeonj","kkeop","kkeos","kkeoss","kkeot","kkep","kkes","kkess","kket","kkeu","kkeub","kkeubs","kkeuch","kkeud","kkeug","kkeugs","kkeuh","kkeuj","kkeuk","kkeukk","kkeul","kkeulb","kkeulg","kkeulh","kkeulm","kkeulp","kkeuls","kkeult","kkeum","kkeun","kkeung","kkeunh","kkeunj","kkeup","kkeus","kkeuss","kkeut","kki","kkib","kkibs","kkich","kkid","kkig","kkigs","kkih","kkij","kkik","kkikk","kkil","kkilb","kkilg","kkilh","kkilm","kkilp","kkils","kkilt","kkim","kkin","kking","kkinh","kkinj","kkip","kkis","kkiss","kkit","kko","kkob","kkobs","kkoch","kkod","kkoe","kkoeb","kkoebs","kkoech","kkoed","kkoeg","kkoegs","kkoeh","kkoej","kkoek","kkoekk","kkoel","kkoelb","kkoelg","kkoelh","kkoelm","kkoelp","kkoels","kkoelt","kkoem","kkoen","kkoeng","kkoenh","kkoenj","kkoep","kkoes","kkoess","kkoet","kkog","kkogs","kkoh","kkoj","kkok","kkokk","kkol","kkolb","kkolg","kkolh","kkolm","kkolp","kkols","kkolt","kkom","kkon","kkong","kkonh","kkonj","kkop","kkos","kkoss","kkot","kku","kkub","kkubs","kkuch","kkud","kkug","kkugs","kkuh","kkui","kkuib","kkuibs","kkuich","kkuid","kkuig","kkuigs","kkuih","kkuij","kkuik","kkuikk","kkuil","kkuilb","kkuilg","kkuilh","kkuilm","kkuilp","kkuils","kkuilt","kkuim","kkuin","kkuing","kkuinh","kkuinj","kkuip","kkuis","kkuiss","kkuit","kkuj","kkuk","kkukk","kkul","kkulb","kkulg","kkulh","kkulm","kkulp","kkuls","kkult","kkum","kkun","kkung","kkunh","kkunj","kkup","kkus","kkuss","kkut","kkwa","kkwab","kkwabs","kkwach","kkwad","kkwae","kkwaeb","kkwaebs","kkwaech","kkwaed","kkwaeg","kkwaegs","kkwaeh","kkwaej","kkwaek","kkwaekk","kkwael","kkwaelb","kkwaelg","kkwaelh","kkwaelm","kkwaelp","kkwaels","kkwaelt","kkwaem","kkwaen","kkwaeng","kkwaenh","kkwaenj","kkwaep","kkwaes","kkwaess","kkwaet","kkwag","kkwags","kkwah","kkwaj","kkwak","kkwakk","kkwal","kkwalb","kkwalg","kkwalh","kkwalm","kkwalp","kkwals","kkwalt","kkwam","kkwan","kkwang","kkwanh","kkwanj","kkwap","kkwas","kkwass","kkwat","kkwe","kkweb","kkwebs","kkwech","kkwed","kkweg","kkwegs","kkweh","kkwej","kkwek","kkwekk","kkwel","kkwelb","kkwelg","kkwelh","kkwelm","kkwelp","kkwels","kkwelt","kkwem","kkwen","kkweng","kkwenh","kkwenj","kkwep","kkwes","kkwess","kkwet","kkwi","kkwib","kkwibs","kkwich","kkwid","kkwig","kkwigs","kkwih","kkwij","kkwik","kkwikk","kkwil","kkwilb","kkwilg","kkwilh","kkwilm","kkwilp","kkwils","kkwilt","kkwim","kkwin","kkwing","kkwinh","kkwinj","kkwip","kkwis","kkwiss","kkwit","kkwo","kkwob","kkwobs","kkwoch","kkwod","kkwog","kkwogs","kkwoh","kkwoj","kkwok","kkwokk","kkwol","kkwolb","kkwolg","kkwolh","kkwolm","kkwolp","kkwols","kkwolt","kkwom","kkwon","kkwong","kkwonh","kkwonj","kkwop","kkwos","kkwoss","kkwot","kkya","kkyab","kkyabs","kkyach","kkyad","kkyae","kkyaeb","kkyaebs","kkyaech","kkyaed","kkyaeg","kkyaegs","kkyaeh","kkyaej","kkyaek","kkyaekk","kkyael","kkyaelb","kkyaelg","kkyaelh","kkyaelm","kkyaelp","kkyaels","kkyaelt","kkyaem","kkyaen","kkyaeng","kkyaenh","kkyaenj","kkyaep","kkyaes","kkyaess","kkyaet","kkyag","kkyags","kkyah","kkyaj","kkyak","kkyakk","kkyal","kkyalb","kkyalg","kkyalh","kkyalm","kkyalp","kkyals","kkyalt","kkyam","kkyan","kkyang","kkyanh","kkyanj","kkyap","kkyas","kkyass","kkyat","kkye","kkyeb","kkyebs","kkyech","kkyed","kkyeg","kkyegs","kkyeh","kkyej","kkyek","kkyekk","kkyel","kkyelb","kkyelg","kkyelh","kkyelm","kkyelp","kkyels","kkyelt","kkyem","kkyen","kkyeng","kkyenh","kkyenj","kkyeo","kkyeob","kkyeobs","kkyeoch","kkyeod","kkyeog","kkyeogs","kkyeoh","kkyeoj","kkyeok","kkyeokk","kkyeol","kkyeolb","kkyeolg","kkyeolh","kkyeolm","kkyeolp","kkyeols","kkyeolt","kkyeom","kkyeon","kkyeong","kkyeonh","kkyeonj","kkyeop","kkyeos","kkyeoss","kkyeot","kkyep","kkyes","kkyess","kkyet","kkyo","kkyob","kkyobs","kkyoch","kkyod","kkyog","kkyogs","kkyoh","kkyoj","kkyok","kkyokk","kkyol","kkyolb","kkyolg","kkyolh","kkyolm","kkyolp","kkyols","kkyolt","kkyom","kkyon","kkyong","kkyonh","kkyonj","kkyop","kkyos","kkyoss","kkyot","kkyu","kkyub","kkyubs","kkyuch","kkyud","kkyug","kkyugs","kkyuh","kkyuj","kkyuk","kkyukk","kkyul","kkyulb","kkyulg","kkyulh","kkyulm","kkyulp","kkyuls","kkyult","kkyum","kkyun","kkyung","kkyunh","kkyunj","kkyup","kkyus","kkyuss","kkyut","kl","ko","koa","kob","kobs","koch","kod","koe","koeb","koebs","koech","koed","koeg","koegs","koeh","koej","koek","koekk","koel","koelb","koelg","koelh","koelm","koelp","koels","koelt","koem","koen","koeng","koenh","koenj","koep","koes","koess","koet","kog","kogs","koh","koj","kok","kokk","kol","kolb","kolg","kolh","kolm","kolp","kols","kolt","kom","kon","kong","kong nang","konh","konj","koo","kop","kos","koss","kot","kou","kou ji","kou ju","kox","kp","kpa","kpe","kpi","kpo","kpu","ks","ku","ku hu","ku zhu","kua","kua hu","kua ku","kua wu","kuai","kuai hui","kuai jue","kuai tui","kuan","kuan cuan","kuang","kuang guan","kuang guang","kuang guo","kuang wang","kub","kubs","kuch","kud","kug","kugs","kuh","kui","kui gui","kui hui","kui kuai","kui li","kuib","kuibs","kuich","kuid","kuig","kuigs","kuih","kuij","kuik","kuikk","kuil","kuilb","kuilg","kuilh","kuilm","kuilp","kuils","kuilt","kuim","kuin","kuing","kuinh","kuinj","kuip","kuis","kuiss","kuit","kuj","kuk","kukk","kul","kulb","kulg","kulh","kulm","kulp","kuls","kult","kum","kun","kung","kunh","kunj","kuo","kuo gua","kuo guang","kuo yue","kuop","kuox","kup","kur","kurx","kus","kuss","kut","kux","kw","kwa","kwaa","kwab","kwabs","kwach","kwad","kwae","kwaeb","kwaebs","kwaech","kwaed","kwaeg","kwaegs","kwaeh","kwaej","kwaek","kwaekk","kwael","kwaelb","kwaelg","kwaelh","kwaelm","kwaelp","kwaels","kwaelt","kwaem","kwaen","kwaeng","kwaenh","kwaenj","kwaep","kwaes","kwaess","kwaet","kwag","kwags","kwah","kwai","kwaj","kwak","kwakk","kwal","kwalb","kwalg","kwalh","kwalm","kwalp","kwals","kwalt","kwam","kwan","kwang","kwanh","kwanj","kwap","kwas","kwass","kwat","kway","kwe","kweb","kwebs","kwech","kwed","kweg","kwegs","kweh","kwej","kwek","kwekk","kwel","kwelb","kwelg","kwelh","kwelm","kwelp","kwels","kwelt","kwem","kwen","kweng","kwenh","kwenj","kwep","kwes","kwess","kwet","kwi","kwib","kwibs","kwich","kwid","kwig","kwigs","kwih","kwii","kwij","kwik","kwikk","kwil","kwilb","kwilg","kwilh","kwilm","kwilp","kwils","kwilt","kwim","kwin","kwing","kwinh","kwinj","kwip","kwis","kwiss","kwit","kwo","kwob","kwobs","kwoch","kwod","kwog","kwogs","kwoh","kwoj","kwok","kwokk","kwol","kwolb","kwolg","kwolh","kwolm","kwolp","kwols","kwolt","kwom","kwon","kwong","kwonh","kwonj","kwoo","kwop","kwos","kwoss","kwot","ky","kya","kyab","kyabs","kyach","kyad","kyae","kyaeb","kyaebs","kyaech","kyaed","kyaeg","kyaegs","kyaeh","kyaej","kyaek","kyaekk","kyael","kyaelb","kyaelg","kyaelh","kyaelm","kyaelp","kyaels","kyaelt","kyaem","kyaen","kyaeng","kyaenh","kyaenj","kyaep","kyaes","kyaess","kyaet","kyag","kyags","kyah","kyaj","kyak","kyakk","kyal","kyalb","kyalg","kyalh","kyalm","kyalp","kyals","kyalt","kyam","kyan","kyang","kyanh","kyanj","kyap","kyas","kyass","kyat","kye","kyeb","kyebs","kyech","kyed","kyeg","kyegs","kyeh","kyej","kyek","kyekk","kyel","kyelb","kyelg","kyelh","kyelm","kyelp","kyels","kyelt","kyem","kyen","kyeng","kyenh","kyenj","kyeo","kyeob","kyeobs","kyeoch","kyeod","kyeog","kyeogs","kyeoh","kyeoj","kyeok","kyeokk","kyeol","kyeolb","kyeolg","kyeolh","kyeolm","kyeolp","kyeols","kyeolt","kyeom","kyeon","kyeong","kyeonh","kyeonj","kyeop","kyeos","kyeoss","kyeot","kyep","kyes","kyess","kyet","kyi","kyo","kyob","kyobs","kyoch","kyod","kyog","kyogs","kyoh","kyoj","kyok","kyokk","kyol","kyolb","kyolg","kyolh","kyolm","kyolp","kyols","kyolt","kyom","kyon","kyong","kyonh","kyonj","kyop","kyos","kyoss","kyot","kyu","kyub","kyubs","kyuch","kyud","kyug","kyugs","kyuh","kyuj","kyuk","kyukk","kyul","kyulb","kyulg","kyulh","kyulm","kyulp","kyuls","kyult","kyum","kyun","kyung","kyunh","kyunj","kyup","kyus","kyuss","kyut","l","la","la ge","la lai","la li","la lie","la xi","la xie","la zha","laa","laam","laap","lab","labs","lach","lad","lae","laeb","laebs","laech","laed","laeg","laegs","laeh","laej","laek","laekk","lael","laelb","laelg","laelh","laelm","laelp","laels","laelt","laem","laen","laeng","laenh","laenj","laep","laes","laess","laet","laew","lag","lags","lah","lai","laj","lak","lakk","lal","lalb","lalg","lalh","lalm","lalp","lals","lalt","lam","lan","lan lin","lan qian","lan xian","lang","lang liang","lanh","lanj","lao","lao liao","lao luo","lao mu","lap","las","lass","lat","lau","lax","lay","lb","lbd","lbh","lbp","lbs","ld","ldh","le","le jin","le lei","le li","le liao","le yue","leb","lebs","lech","led","lee","leg","legs","leh","lei","lei hui","lei le","lej","lek","lekk","lel","lelb","lelg","lelh","lelm","lelp","lels","lelt","lem","len","leng","leng ling","lenh","lenj","leo","leob","leobs","leoch","leod","leog","leogs","leoh","leoi","leoj","leok","leokk","leol","leolb","leolg","leolh","leolm","leolp","leols","leolt","leom","leon","leong","leonh","leonj","leop","leos","leoss","leot","lep","les","less","let","leu","leub","leubs","leuch","leud","leug","leugs","leuh","leuj","leuk","leukk","leul","leulb","leulg","leulh","leulm","leulp","leuls","leult","leum","leun","leung","leunh","leunj","leup","leus","leuss","leut","lex","lg","lgh","lgs","lh","lha","lhe","lhi","lho","lhoo","lhu","li","li chi","li dai","li ji","li lai","li lie","li lu","li luo","li sa","li shai","li si","li tai","li xi","li yue","li zhi","lia liang","lian","lian han","lian li","lian nian","lian qian","liang","liang jing","liang lang","liang lia","liao","liao lao","liao liu","liao lu","lib","libs","lich","lid","lie","lie lu","liep","liet","liex","lig","ligs","lih","lii","lij","lik","likk","lil","lilb","lilg","lilh","lilm","lilp","lils","lilt","lim","lin","lin lan","lin ma","lin miao","ling","ling leng","linh","linj","lip","lis","liss","lit","liu","liu liao","liu lu","lix","liy","lj","lk","lkh","lkk","ll","llk","lm","lmg","lmh","lms","ln","lng","lo","loa","lob","lobs","loch","lod","loe","loeb","loebs","loech","loed","loeg","loegs","loeh","loej","loek","loekk","loel","loelb","loelg","loelh","loelm","loelp","loels","loelt","loem","loen","loeng","loenh","loenj","loep","loes","loess","loet","log","logs","loh","loj","lok","lokk","lol","lolb","lolg","lolh","lolm","lolp","lols","lolt","lom","lon","long","long shuang","lonh","lonj","loo","lop","los","loss","lot","lou","lou ju","lou lu","lox","lp","lpp","lq","lqh","ls","lss","lt","ltt","lu","lu ao","lu biao","lu chu","lu fu","lu jiu","lu liu","lu lou","lu luo","lu shuai","luan","lub","lubs","luch","lud","lue","lue luo","lueu","lug","lugs","luh","lui","luib","luibs","luich","luid","luig","luigs","luih","luij","luik","luikk","luil","luilb","luilg","luilh","luilm","luilp","luils","luilt","luim","luin","luing","luinh","luinj","luip","luis","luiss","luit","luj","luk","lukk","lul","lulb","lulg","lulh","lulm","lulp","luls","lult","lum","lun","lun guan","lun hua","lung","lunh","lunj","luo","luo ge","luo ke","luo la","luo lao","luo li","luo long","luo luan","luo po","luo ta","luo wo","luop","luot","luox","lup","lur","lurx","lus","luss","lut","lux","lv","lwa","lwaa","lwab","lwabs","lwach","lwad","lwae","lwaeb","lwaebs","lwaech","lwaed","lwaeg","lwaegs","lwaeh","lwaej","lwaek","lwaekk","lwael","lwaelb","lwaelg","lwaelh","lwaelm","lwaelp","lwaels","lwaelt","lwaem","lwaen","lwaeng","lwaenh","lwaenj","lwaep","lwaes","lwaess","lwaet","lwag","lwags","lwah","lwaj","lwak","lwakk","lwal","lwalb","lwalg","lwalh","lwalm","lwalp","lwals","lwalt","lwam","lwan","lwang","lwanh","lwanj","lwap","lwas","lwass","lwat","lwe","lweb","lwebs","lwech","lwed","lweg","lwegs","lweh","lwej","lwek","lwekk","lwel","lwelb","lwelg","lwelh","lwelm","lwelp","lwels","lwelt","lwem","lwen","lweng","lwenh","lwenj","lwep","lwes","lwess","lwet","lwi","lwib","lwibs","lwich","lwid","lwig","lwigs","lwih","lwii","lwij","lwik","lwikk","lwil","lwilb","lwilg","lwilh","lwilm","lwilp","lwils","lwilt","lwim","lwin","lwing","lwinh","lwinj","lwip","lwis","lwiss","lwit","lwo","lwob","lwobs","lwoch","lwod","lwog","lwogs","lwoh","lwoj","lwok","lwokk","lwol","lwolb","lwolg","lwolh","lwolm","lwolp","lwols","lwolt","lwom","lwon","lwong","lwonh","lwonj","lwoo","lwop","lwos","lwoss","lwot","ly","lya","lyab","lyabs","lyach","lyad","lyae","lyaeb","lyaebs","lyaech","lyaed","lyaeg","lyaegs","lyaeh","lyaej","lyaek","lyaekk","lyael","lyaelb","lyaelg","lyaelh","lyaelm","lyaelp","lyaels","lyaelt","lyaem","lyaen","lyaeng","lyaenh","lyaenj","lyaep","lyaes","lyaess","lyaet","lyag","lyags","lyah","lyaj","lyak","lyakk","lyal","lyalb","lyalg","lyalh","lyalm","lyalp","lyals","lyalt","lyam","lyan","lyang","lyanh","lyanj","lyap","lyas","lyass","lyat","lye","lyeb","lyebs","lyech","lyed","lyeg","lyegs","lyeh","lyej","lyek","lyekk","lyel","lyelb","lyelg","lyelh","lyelm","lyelp","lyels","lyelt","lyem","lyen","lyeng","lyenh","lyenj","lyeo","lyeob","lyeobs","lyeoch","lyeod","lyeog","lyeogs","lyeoh","lyeoj","lyeok","lyeokk","lyeol","lyeolb","lyeolg","lyeolh","lyeolm","lyeolp","lyeols","lyeolt","lyeom","lyeon","lyeong","lyeonh","lyeonj","lyeop","lyeos","lyeoss","lyeot","lyep","lyes","lyess","lyet","lyo","lyob","lyobs","lyoch","lyod","lyog","lyogs","lyoh","lyoj","lyok","lyokk","lyol","lyolb","lyolg","lyolh","lyolm","lyolp","lyols","lyolt","lyom","lyon","lyong","lyonh","lyonj","lyop","lyos","lyoss","lyot","lyp","lyr","lyrx","lyt","lyu","lyub","lyubs","lyuch","lyud","lyug","lyugs","lyuh","lyuj","lyuk","lyukk","lyul","lyulb","lyulg","lyulh","lyulm","lyulp","lyuls","lyult","lyum","lyun","lyung","lyunh","lyunj","lyup","lyus","lyuss","lyut","lyx","lz","lzh","m","m mou","m2","m3","ma","ma lin","ma mo","ma zi","maa","maan","mab","mabs","mach","mad","mae","maeb","maebs","maech","maed","maeg","maegs","maeh","maej","maek","maekk","mael","maelb","maelg","maelh","maelm","maelp","maels","maelt","maem","maen","maeng","maenh","maenj","maep","maes","maess","maet","mag","mags","mah","mai","mai man","mai mo","maj","mak","makk","mal","malb","malg","malh","malm","malp","mals","malt","mam","man","man men","man wan","mang","mang bang","mang dou","mang meng","mang wang","manh","manj","mao","mao li","mao meng","mao mo","mao mou","mao wan","map","mas","mass","mat","mau","max","may","mb","mba","mbe","mben","mbi","mbo","mbs","mbu","mch","md","me","me mei","me mo","meb","mebs","mech","med","mee","meg","megs","meh","mei","mei fen","mei gao","mei meng","mei mo","mei wa","mej","mek","mekk","mel","melb","melg","melh","melm","melp","mels","melt","mem","men","men mei","men qi","men yun","meng","meng mang","menh","menj","meo","meob","meobs","meoch","meod","meog","meogs","meoh","meoj","meok","meokk","meol","meolb","meolg","meolh","meolm","meolp","meols","meolt","meom","meon","meong","meonh","meonj","meop","meos","meoss","meot","mep","mes","mess","met","meu","meub","meubs","meuch","meud","meug","meugs","meuh","meuj","meuk","meukk","meul","meulb","meulg","meulh","meulm","meulp","meuls","meult","meum","meun","meung","meunh","meunj","meup","meus","meuss","meut","mex","mg","mga","mgap","mgat","mgax","mgba","mgbe","mgbi","mgbo","mgbu","mge","mgep","mgex","mgie","mgiex","mgo","mgop","mgot","mgox","mgu","mguo","mguop","mguox","mgup","mgur","mgurx","mgut","mgux","mh","mi","mi bi","mi fu","mi li","mi mei","mi mie","mi ming","mi mo","mi ni","mi si","mi wu","mi xi","mian","mian bian","mian min","mian sheng","miao","miao mao","mib","mibs","mich","mid","mie","mie mei","miep","miex","mig","migs","mih","mii","mij","mik","mikk","mil","milb","milg","milh","milm","milp","mils","milt","mim","min","min hun","min men","min wen","ming","mingyi","minh","minj","mip","mis","miss","mit","miu","miu mou","mix","miy","mj","ml","mm","mn","mnn","mo","mo he","mo ma","mo me","mo mie","mo mu","mo wa","moa","mob","mobs","moch","mod","moe","moeb","moebs","moech","moed","moeg","moegs","moeh","moej","moek","moekk","moel","moelb","moelg","moelh","moelm","moelp","moels","moelt","moem","moen","moeng","moenh","moenj","moep","moes","moess","moet","mog","mogs","moh","moj","mok","mokk","mol","molb","molg","molh","molm","molp","mols","molt","mom","mon","mong","monh","monj","moo","mop","mos","moss","mot","mou","mou miu","mou mu","mox","mp","mr","ms","mss","mu","mu mou","mub","mubs","much","mud","mug","mugs","muh","mui","muib","muibs","muich","muid","muig","muigs","muih","muij","muik","muikk","muil","muilb","muilg","muilh","muilm","muilp","muils","muilt","muim","muin","muing","muinh","muinj","muip","muis","muiss","muit","muj","muk","mukk","mul","mulb","mulg","mulh","mulm","mulp","muls","mult","mum","mun","mung","munh","munj","muo","muop","muot","muox","mup","mur","murx","mus","muss","mut","mux","mv","mw","mwa","mwaa","mwab","mwabs","mwach","mwad","mwae","mwaeb","mwaebs","mwaech","mwaed","mwaeg","mwaegs","mwaeh","mwaej","mwaek","mwaekk","mwael","mwaelb","mwaelg","mwaelh","mwaelm","mwaelp","mwaels","mwaelt","mwaem","mwaen","mwaeng","mwaenh","mwaenj","mwaep","mwaes","mwaess","mwaet","mwag","mwags","mwah","mwaj","mwak","mwakk","mwal","mwalb","mwalg","mwalh","mwalm","mwalp","mwals","mwalt","mwam","mwan","mwang","mwanh","mwanj","mwap","mwas","mwass","mwat","mwe","mweb","mwebs","mwech","mwed","mweg","mwegs","mweh","mwej","mwek","mwekk","mwel","mwelb","mwelg","mwelh","mwelm","mwelp","mwels","mwelt","mwem","mwen","mweng","mwenh","mwenj","mwep","mwes","mwess","mwet","mwi","mwib","mwibs","mwich","mwid","mwig","mwigs","mwih","mwii","mwij","mwik","mwikk","mwil","mwilb","mwilg","mwilh","mwilm","mwilp","mwils","mwilt","mwim","mwin","mwing","mwinh","mwinj","mwip","mwis","mwiss","mwit","mwo","mwob","mwobs","mwoch","mwod","mwog","mwogs","mwoh","mwoj","mwok","mwokk","mwol","mwolb","mwolg","mwolh","mwolm","mwolp","mwols","mwolt","mwom","mwon","mwong","mwonh","mwonj","mwoo","mwop","mwos","mwoss","mwot","my","mya","myab","myabs","myach","myad","myae","myaeb","myaebs","myaech","myaed","myaeg","myaegs","myaeh","myaej","myaek","myaekk","myael","myaelb","myaelg","myaelh","myaelm","myaelp","myaels","myaelt","myaem","myaen","myaeng","myaenh","myaenj","myaep","myaes","myaess","myaet","myag","myags","myah","myaj","myak","myakk","myal","myalb","myalg","myalh","myalm","myalp","myals","myalt","myam","myan","myang","myanh","myanj","myap","myas","myass","myat","mye","myeb","myebs","myech","myed","myeg","myegs","myeh","myej","myek","myekk","myel","myelb","myelg","myelh","myelm","myelp","myels","myelt","myem","myen","myeng","myenh","myenj","myeo","myeob","myeobs","myeoch","myeod","myeog","myeogs","myeoh","myeoj","myeok","myeokk","myeol","myeolb","myeolg","myeolh","myeolm","myeolp","myeols","myeolt","myeom","myeon","myeong","myeonh","myeonj","myeop","myeos","myeoss","myeot","myep","myes","myess","myet","myo","myob","myobs","myoch","myod","myog","myogs","myoh","myoj","myok","myokk","myol","myolb","myolg","myolh","myolm","myolp","myols","myolt","myom","myon","myong","myonh","myonj","myop","myos","myoss","myot","myp","myt","myu","myub","myubs","myuch","myud","myug","myugs","myuh","myuj","myuk","myukk","myul","myulb","myulg","myulh","myulm","myulp","myuls","myult","myum","myun","myung","myunh","myunj","myup","myus","myuss","myut","myx","mz","n","na","na jue","na nai","na nan","na ne","na nei","na nuo","na ru","naa","naai","naam","nab","nabs","nach","nad","nae","naeb","naebs","naech","naed","naeg","naegs","naeh","naej","naek","naekk","nael","naelb","naelg","naelh","naelm","naelp","naels","naelt","naem","naen","naeng","naenh","naenj","naep","naes","naess","naet","nag","nags","nah","nai","nai neng","nai ni","nai zhi","naj","nak","nakk","nal","nalb","nalg","nalh","nalm","nalp","nals","nalt","nam","nan","nan na","nan nuo","nang","nanh","nanj","nao","nao chuo","nao gang","nao nang","nao niu","nao you","nap","nas","nass","nat","nax","nay","nb","nba","nbap","nbat","nbax","nbi","nbie","nbiep","nbiex","nbip","nbit","nbix","nbo","nbop","nbot","nbox","nbu","nbup","nbur","nburx","nbut","nbux","nby","nbyp","nbyr","nbyrx","nbyt","nbyx","nc","nch","nd","nda","ndaa","ndap","ndat","ndax","nde","ndep","ndex","ndi","ndie","ndiex","ndip","ndit","ndix","ndo","ndop","ndot","ndox","ndu","ndup","ndur","ndurx","ndut","ndux","ne","ne ni","neb","nebs","nech","ned","neg","negs","neh","nei","nei na","nei sui","nej","nek","nekk","nel","nelb","nelg","nelh","nelm","nelp","nels","nelt","nem","nen","nen nin","neng","neng nai","nenh","nenj","neo","neob","neobs","neoch","neod","neog","neogs","neoh","neoj","neok","neokk","neol","neolb","neolg","neolh","neolm","neolp","neols","neolt","neom","neon","neong","neonh","neonj","neop","neos","neoss","neot","nep","nes","ness","net","neu","neub","neubs","neuch","neud","neug","neugs","neuh","neuj","neuk","neukk","neul","neulb","neulg","neulh","neulm","neulp","neuls","neult","neum","neun","neung","neunh","neunj","neup","neus","neuss","neut","nex","ng","nga","ngaa","ngaak","ngai","ngap","ngat","ngau","ngax","nge","ngep","ngex","ngg","ngga","ngge","nggi","nggo","nggu","ngh","ngi","ngie","ngiep","ngiex","ngii","ngit","ngiy","ngk","ngkk","ngkwen","ngm","ngng","ngo","ngoi","ngok","ngop","ngot","ngou","ngox","ngs","ngu","nguo","nguot","nguox","nguu","ngwa","ngwe","ngwi","ngz","nh","ni","ni chi","ni ji","ni jian","ni luan","ni mi","ni na","ni niao","ni yi","nian","nian nie","nian shen","nian zhan","niang","niao","niao diao","niao mu","niao sui","nib","nibs","nich","nid","nie","nie che","nie mie","nie ni","nie ren","niep","niex","nig","nigs","nih","nii","nij","nik","nikk","nil","nilb","nilg","nilh","nilm","nilp","nils","nilt","nim","nin","ning","ning cheng","ninh","ninj","nip","nis","niss","nit","niu","niu chou","niu you","nix","niy","nj","nja","nje","njem","nji","njie","njiep","njiet","njiex","njip","njit","njix","njo","njop","njot","njox","nju","njue","njuo","njuox","njup","njur","njurx","njux","njy","njyp","njyr","njyrx","njyt","njyx","nl","nn","nng","nnga","nngaa","nngi","nngii","nngu","nnguu","no","noa","nob","nobs","noch","nod","noe","noeb","noebs","noech","noed","noeg","noegs","noeh","noej","noek","noekk","noel","noelb","noelg","noelh","noelm","noelp","noels","noelt","noem","noen","noeng","noenh","noenj","noep","noes","noess","noet","nog","nogs","noh","noj","nok","nokk","nol","nolb","nolg","nolh","nolm","nolp","nols","nolt","nom","non","nong","nong long","nonh","nonj","noo","nop","nos","noss","not","nou","nou ru","nou ruan","nox","noy","nr","nra","nrap","nrat","nrax","nre","nrep","nret","nrex","nro","nrop","nrox","nru","nrup","nrur","nrurx","nrut","nrux","nry","nryp","nryr","nryrx","nryt","nryx","ns","nsha","nt","nte","nu","nu niu","nu nuo","nu ru","nuan","nub","nubs","nuch","nud","nue","nue an","nue yao","nueng","nug","nugs","nuh","nui","nuib","nuibs","nuich","nuid","nuig","nuigs","nuih","nuij","nuik","nuikk","nuil","nuilb","nuilg","nuilh","nuilm","nuilp","nuils","nuilt","nuim","nuin","nuing","nuinh","nuinj","nuip","nuis","nuiss","nuit","nuj","nuk","nukk","nul","nulb","nulg","nulh","nulm","nulp","nuls","nult","num","nun","nung","nunh","nunj","nuo","nuo re","nuop","nuox","nup","nur","nurx","nus","nuss","nut","nux","nv","nw","nwa","nwaa","nwab","nwabs","nwach","nwad","nwae","nwaeb","nwaebs","nwaech","nwaed","nwaeg","nwaegs","nwaeh","nwaej","nwaek","nwaekk","nwael","nwaelb","nwaelg","nwaelh","nwaelm","nwaelp","nwaels","nwaelt","nwaem","nwaen","nwaeng","nwaenh","nwaenj","nwaep","nwaes","nwaess","nwaet","nwag","nwags","nwah","nwaj","nwak","nwakk","nwal","nwalb","nwalg","nwalh","nwalm","nwalp","nwals","nwalt","nwam","nwan","nwang","nwanh","nwanj","nwap","nwas","nwass","nwat","nwe","nweb","nwebs","nwech","nwed","nweg","nwegs","nweh","nwej","nwek","nwekk","nwel","nwelb","nwelg","nwelh","nwelm","nwelp","nwels","nwelt","nwem","nwen","nweng","nwenh","nwenj","nwep","nwes","nwess","nwet","nwi","nwib","nwibs","nwich","nwid","nwig","nwigs","nwih","nwii","nwij","nwik","nwikk","nwil","nwilb","nwilg","nwilh","nwilm","nwilp","nwils","nwilt","nwim","nwin","nwing","nwinh","nwinj","nwip","nwis","nwiss","nwit","nwo","nwob","nwobs","nwoch","nwod","nwog","nwogs","nwoh","nwoj","nwok","nwokk","nwol","nwolb","nwolg","nwolh","nwolm","nwolp","nwols","nwolt","nwom","nwon","nwong","nwonh","nwonj","nwoo","nwop","nwos","nwoss","nwot","ny","nya","nyab","nyabs","nyach","nyad","nyae","nyaeb","nyaebs","nyaech","nyaed","nyaeg","nyaegs","nyaeh","nyaej","nyaek","nyaekk","nyael","nyaelb","nyaelg","nyaelh","nyaelm","nyaelp","nyaels","nyaelt","nyaem","nyaen","nyaeng","nyaenh","nyaenj","nyaep","nyaes","nyaess","nyaet","nyag","nyags","nyah","nyaj","nyak","nyakk","nyal","nyalb","nyalg","nyalh","nyalm","nyalp","nyals","nyalt","nyam","nyan","nyang","nyanh","nyanj","nyap","nyas","nyass","nyat","nye","nyeb","nyebs","nyech","nyed","nyeg","nyegs","nyeh","nyej","nyek","nyekk","nyel","nyelb","nyelg","nyelh","nyelm","nyelp","nyels","nyelt","nyem","nyen","nyeng","nyenh","nyenj","nyeo","nyeob","nyeobs","nyeoch","nyeod","nyeog","nyeogs","nyeoh","nyeoj","nyeok","nyeokk","nyeol","nyeolb","nyeolg","nyeolh","nyeolm","nyeolp","nyeols","nyeolt","nyeom","nyeon","nyeong","nyeonh","nyeonj","nyeop","nyeos","nyeoss","nyeot","nyep","nyes","nyess","nyet","nyi","nyie","nyiep","nyiet","nyiex","nyip","nyit","nyix","nyj","nyo","nyoa","nyob","nyobs","nyoch","nyod","nyog","nyogs","nyoh","nyoj","nyok","nyokk","nyol","nyolb","nyolg","nyolh","nyolm","nyolp","nyols","nyolt","nyom","nyon","nyong","nyonh","nyonj","nyop","nyos","nyoss","nyot","nyox","nyu","nyub","nyubs","nyuch","nyud","nyug","nyugs","nyuh","nyuj","nyuk","nyukk","nyul","nyulb","nyulg","nyulh","nyulm","nyulp","nyuls","nyult","nyum","nyun","nyung","nyunh","nyunj","nyuo","nyuop","nyuox","nyup","nyus","nyuss","nyut","nyux","nywa","nz","nza","nzap","nzat","nzax","nze","nzex","nzi","nzie","nziep","nziex","nzip","nzit","nzix","nzop","nzox","nzu","nzuo","nzuox","nzup","nzur","nzurx","nzux","nzy","nzyp","nzyr","nzyrx","nzyt","nzyx","o","o e","oa","oai","oay","ob","obs","och","od","oe","oea","oeb","oebs","oech","oed","oeg","oegs","oeh","oej","oek","oekk","oel","oelb","oelg","oelh","oelm","oelp","oels","oelt","oem","oen","oeng","oenh","oenj","oeo","oep","oes","oess","oet","og","ogs","oh","oi","oj","ok","okk","ol","olb","olg","olh","olm","olp","ols","olt","om","on","ong","onh","onj","onn","oo","ooi","ooo","op","os","oss","ot","ou","ou qiu","oun","ov","ox","oy","oya","oyae","oye","oyeo","p","pa","pa ba","pa bo","paa","paang","pab","pabs","pach","pad","pae","paeb","paebs","paech","paed","paeg","paegs","paeh","paej","paek","paekk","pael","paelb","paelg","paelh","paelm","paelp","paels","paelt","paem","paen","paeng","paenh","paenj","paep","paes","paess","paet","pag","pags","pah","pai","pai bei","paj","pak","pakk","pal","palb","palg","palh","palm","palp","pals","palt","pam","pan","pan ban","pan bo","pang","pang bang","pang beng","pang fang","pang feng","pang pan","pang peng","panh","panj","pao","pao ba","pao bao","pao fou","pap","pas","pass","pat","pax","pay","pb","pc","pd","pe","peb","pebs","pech","ped","peg","pegs","peh","pei","pei fei","pej","pek","pekk","pel","pelb","pelg","pelh","pelm","pelp","pels","pelt","pem","pen","pen ben","pen fen","peng","peng bang","peng ben","peng beng","peng feng","peng ping","penh","penj","peo","peob","peobs","peoch","peod","peog","peogs","peoh","peoj","peok","peokk","peol","peolb","peolg","peolh","peolm","peolp","peols","peolt","peom","peon","peong","peonh","peonj","peop","peos","peoss","peot","pep","pes","pess","pet","peu","peub","peubs","peuch","peud","peug","peugs","peuh","peuj","peuk","peukk","peul","peulb","peulg","peulh","peulm","peulp","peuls","peult","peum","peun","peung","peunh","peunj","peup","peus","peuss","peut","pg","ph","pi","pi bei","pi bi","pi bing","pi bo","pi che","pi mi","pi pei","pi pie","pi ya","pi zhao","pian","pian bian","piao","piao biao","piao fu","pib","pibs","pich","pid","pie","pie mie","piep","piex","pig","pigs","pih","pii","pij","pik","pikk","pil","pilb","pilg","pilh","pilm","pilp","pils","pilt","pim","pin","pin bin","pin pan","pin ping","ping","ping bing","ping bo","ping peng","pinh","pinj","pip","pis","piss","pit","pix","piy","pl","po","po bo","po fa","po pai","po pei","poa","pob","pobs","poch","pod","poe","poeb","poebs","poech","poed","poeg","poegs","poeh","poej","poek","poekk","poel","poelb","poelg","poelh","poelm","poelp","poels","poelt","poem","poen","poeng","poenh","poenj","poep","poes","poess","poet","pog","pogs","poh","poj","pok","pokk","pol","polb","polg","polh","polm","polp","pols","polt","pom","pon","pong","ponh","ponj","poo","pop","pos","poss","pot","pou","pou bi","pou bu","pou fu","pou pei","pox","poy","pp","ppa","ppab","ppabs","ppach","ppad","ppae","ppaeb","ppaebs","ppaech","ppaed","ppaeg","ppaegs","ppaeh","ppaej","ppaek","ppaekk","ppael","ppaelb","ppaelg","ppaelh","ppaelm","ppaelp","ppaels","ppaelt","ppaem","ppaen","ppaeng","ppaenh","ppaenj","ppaep","ppaes","ppaess","ppaet","ppag","ppags","ppah","ppaj","ppak","ppakk","ppal","ppalb","ppalg","ppalh","ppalm","ppalp","ppals","ppalt","ppam","ppan","ppang","ppanh","ppanj","ppap","ppas","ppass","ppat","ppe","ppeb","ppebs","ppech","pped","ppeg","ppegs","ppeh","ppej","ppek","ppekk","ppel","ppelb","ppelg","ppelh","ppelm","ppelp","ppels","ppelt","ppem","ppen","ppeng","ppenh","ppenj","ppeo","ppeob","ppeobs","ppeoch","ppeod","ppeog","ppeogs","ppeoh","ppeoj","ppeok","ppeokk","ppeol","ppeolb","ppeolg","ppeolh","ppeolm","ppeolp","ppeols","ppeolt","ppeom","ppeon","ppeong","ppeonh","ppeonj","ppeop","ppeos","ppeoss","ppeot","ppep","ppes","ppess","ppet","ppeu","ppeub","ppeubs","ppeuch","ppeud","ppeug","ppeugs","ppeuh","ppeuj","ppeuk","ppeukk","ppeul","ppeulb","ppeulg","ppeulh","ppeulm","ppeulp","ppeuls","ppeult","ppeum","ppeun","ppeung","ppeunh","ppeunj","ppeup","ppeus","ppeuss","ppeut","ppi","ppib","ppibs","ppich","ppid","ppig","ppigs","ppih","ppij","ppik","ppikk","ppil","ppilb","ppilg","ppilh","ppilm","ppilp","ppils","ppilt","ppim","ppin","pping","ppinh","ppinj","ppip","ppis","ppiss","ppit","ppo","ppob","ppobs","ppoch","ppod","ppoe","ppoeb","ppoebs","ppoech","ppoed","ppoeg","ppoegs","ppoeh","ppoej","ppoek","ppoekk","ppoel","ppoelb","ppoelg","ppoelh","ppoelm","ppoelp","ppoels","ppoelt","ppoem","ppoen","ppoeng","ppoenh","ppoenj","ppoep","ppoes","ppoess","ppoet","ppog","ppogs","ppoh","ppoj","ppok","ppokk","ppol","ppolb","ppolg","ppolh","ppolm","ppolp","ppols","ppolt","ppom","ppon","ppong","pponh","pponj","ppop","ppos","pposs","ppot","ppu","ppub","ppubs","ppuch","ppud","ppug","ppugs","ppuh","ppui","ppuib","ppuibs","ppuich","ppuid","ppuig","ppuigs","ppuih","ppuij","ppuik","ppuikk","ppuil","ppuilb","ppuilg","ppuilh","ppuilm","ppuilp","ppuils","ppuilt","ppuim","ppuin","ppuing","ppuinh","ppuinj","ppuip","ppuis","ppuiss","ppuit","ppuj","ppuk","ppukk","ppul","ppulb","ppulg","ppulh","ppulm","ppulp","ppuls","ppult","ppum","ppun","ppung","ppunh","ppunj","ppup","ppus","ppuss","pput","ppwa","ppwab","ppwabs","ppwach","ppwad","ppwae","ppwaeb","ppwaebs","ppwaech","ppwaed","ppwaeg","ppwaegs","ppwaeh","ppwaej","ppwaek","ppwaekk","ppwael","ppwaelb","ppwaelg","ppwaelh","ppwaelm","ppwaelp","ppwaels","ppwaelt","ppwaem","ppwaen","ppwaeng","ppwaenh","ppwaenj","ppwaep","ppwaes","ppwaess","ppwaet","ppwag","ppwags","ppwah","ppwaj","ppwak","ppwakk","ppwal","ppwalb","ppwalg","ppwalh","ppwalm","ppwalp","ppwals","ppwalt","ppwam","ppwan","ppwang","ppwanh","ppwanj","ppwap","ppwas","ppwass","ppwat","ppwe","ppweb","ppwebs","ppwech","ppwed","ppweg","ppwegs","ppweh","ppwej","ppwek","ppwekk","ppwel","ppwelb","ppwelg","ppwelh","ppwelm","ppwelp","ppwels","ppwelt","ppwem","ppwen","ppweng","ppwenh","ppwenj","ppwep","ppwes","ppwess","ppwet","ppwi","ppwib","ppwibs","ppwich","ppwid","ppwig","ppwigs","ppwih","ppwij","ppwik","ppwikk","ppwil","ppwilb","ppwilg","ppwilh","ppwilm","ppwilp","ppwils","ppwilt","ppwim","ppwin","ppwing","ppwinh","ppwinj","ppwip","ppwis","ppwiss","ppwit","ppwo","ppwob","ppwobs","ppwoch","ppwod","ppwog","ppwogs","ppwoh","ppwoj","ppwok","ppwokk","ppwol","ppwolb","ppwolg","ppwolh","ppwolm","ppwolp","ppwols","ppwolt","ppwom","ppwon","ppwong","ppwonh","ppwonj","ppwop","ppwos","ppwoss","ppwot","ppya","ppyab","ppyabs","ppyach","ppyad","ppyae","ppyaeb","ppyaebs","ppyaech","ppyaed","ppyaeg","ppyaegs","ppyaeh","ppyaej","ppyaek","ppyaekk","ppyael","ppyaelb","ppyaelg","ppyaelh","ppyaelm","ppyaelp","ppyaels","ppyaelt","ppyaem","ppyaen","ppyaeng","ppyaenh","ppyaenj","ppyaep","ppyaes","ppyaess","ppyaet","ppyag","ppyags","ppyah","ppyaj","ppyak","ppyakk","ppyal","ppyalb","ppyalg","ppyalh","ppyalm","ppyalp","ppyals","ppyalt","ppyam","ppyan","ppyang","ppyanh","ppyanj","ppyap","ppyas","ppyass","ppyat","ppye","ppyeb","ppyebs","ppyech","ppyed","ppyeg","ppyegs","ppyeh","ppyej","ppyek","ppyekk","ppyel","ppyelb","ppyelg","ppyelh","ppyelm","ppyelp","ppyels","ppyelt","ppyem","ppyen","ppyeng","ppyenh","ppyenj","ppyeo","ppyeob","ppyeobs","ppyeoch","ppyeod","ppyeog","ppyeogs","ppyeoh","ppyeoj","ppyeok","ppyeokk","ppyeol","ppyeolb","ppyeolg","ppyeolh","ppyeolm","ppyeolp","ppyeols","ppyeolt","ppyeom","ppyeon","ppyeong","ppyeonh","ppyeonj","ppyeop","ppyeos","ppyeoss","ppyeot","ppyep","ppyes","ppyess","ppyet","ppyo","ppyob","ppyobs","ppyoch","ppyod","ppyog","ppyogs","ppyoh","ppyoj","ppyok","ppyokk","ppyol","ppyolb","ppyolg","ppyolh","ppyolm","ppyolp","ppyols","ppyolt","ppyom","ppyon","ppyong","ppyonh","ppyonj","ppyop","ppyos","ppyoss","ppyot","ppyu","ppyub","ppyubs","ppyuch","ppyud","ppyug","ppyugs","ppyuh","ppyuj","ppyuk","ppyukk","ppyul","ppyulb","ppyulg","ppyulh","ppyulm","ppyulp","ppyuls","ppyult","ppyum","ppyun","ppyung","ppyunh","ppyunj","ppyup","ppyus","ppyuss","ppyut","pr","ps","pt","pu","pu bao","pu bu","pu fu","pu po","pub","pubs","puch","pud","pue","pug","pugs","puh","pui","puib","puibs","puich","puid","puig","puigs","puih","puij","puik","puikk","puil","puilb","puilg","puilh","puilm","puilp","puils","puilt","puim","puin","puing","puinh","puinj","puip","puis","puiss","puit","puj","puk","pukk","pul","pulb","pulg","pulh","pulm","pulp","puls","pult","pum","pun","pung","punh","punj","puo","puop","puox","pup","pur","purx","pus","puss","put","pux","pw","pwa","pwaa","pwab","pwabs","pwach","pwad","pwae","pwaeb","pwaebs","pwaech","pwaed","pwaeg","pwaegs","pwaeh","pwaej","pwaek","pwaekk","pwael","pwaelb","pwaelg","pwaelh","pwaelm","pwaelp","pwaels","pwaelt","pwaem","pwaen","pwaeng","pwaenh","pwaenj","pwaep","pwaes","pwaess","pwaet","pwag","pwags","pwah","pwaj","pwak","pwakk","pwal","pwalb","pwalg","pwalh","pwalm","pwalp","pwals","pwalt","pwam","pwan","pwang","pwanh","pwanj","pwap","pwas","pwass","pwat","pwe","pweb","pwebs","pwech","pwed","pweg","pwegs","pweh","pwej","pwek","pwekk","pwel","pwelb","pwelg","pwelh","pwelm","pwelp","pwels","pwelt","pwem","pwen","pweng","pwenh","pwenj","pwep","pwes","pwess","pwet","pwi","pwib","pwibs","pwich","pwid","pwig","pwigs","pwih","pwii","pwij","pwik","pwikk","pwil","pwilb","pwilg","pwilh","pwilm","pwilp","pwils","pwilt","pwim","pwin","pwing","pwinh","pwinj","pwip","pwis","pwiss","pwit","pwo","pwob","pwobs","pwoch","pwod","pwog","pwogs","pwoh","pwoj","pwok","pwokk","pwol","pwolb","pwolg","pwolh","pwolm","pwolp","pwols","pwolt","pwom","pwon","pwong","pwonh","pwonj","pwoo","pwop","pwos","pwoss","pwot","pwoy","py","pya","pyab","pyabs","pyach","pyad","pyae","pyaeb","pyaebs","pyaech","pyaed","pyaeg","pyaegs","pyaeh","pyaej","pyaek","pyaekk","pyael","pyaelb","pyaelg","pyaelh","pyaelm","pyaelp","pyaels","pyaelt","pyaem","pyaen","pyaeng","pyaenh","pyaenj","pyaep","pyaes","pyaess","pyaet","pyag","pyags","pyah","pyaj","pyak","pyakk","pyal","pyalb","pyalg","pyalh","pyalm","pyalp","pyals","pyalt","pyam","pyan","pyang","pyanh","pyanj","pyap","pyas","pyass","pyat","pye","pyeb","pyebs","pyech","pyed","pyeg","pyegs","pyeh","pyej","pyek","pyekk","pyel","pyelb","pyelg","pyelh","pyelm","pyelp","pyels","pyelt","pyem","pyen","pyeng","pyenh","pyenj","pyeo","pyeob","pyeobs","pyeoch","pyeod","pyeog","pyeogs","pyeoh","pyeoj","pyeok","pyeokk","pyeol","pyeolb","pyeolg","pyeolh","pyeolm","pyeolp","pyeols","pyeolt","pyeom","pyeon","pyeong","pyeonh","pyeonj","pyeop","pyeos","pyeoss","pyeot","pyep","pyes","pyess","pyet","pyo","pyob","pyobs","pyoch","pyod","pyog","pyogs","pyoh","pyoj","pyok","pyokk","pyol","pyolb","pyolg","pyolh","pyolm","pyolp","pyols","pyolt","pyom","pyon","pyong","pyonh","pyonj","pyop","pyos","pyoss","pyot","pyp","pyr","pyrx","pyt","pyu","pyub","pyubs","pyuch","pyud","pyug","pyugs","pyuh","pyuj","pyuk","pyukk","pyul","pyulb","pyulg","pyulh","pyulm","pyulp","pyuls","pyult","pyum","pyun","pyung","pyunh","pyunj","pyup","pyus","pyuss","pyut","pyx","pz","q","qa","qaa","qai","qc","qi","qi cou","qi du","qi ji","qi kai","qi qie","qi se","qi shi","qi xi","qi yi","qi yin","qi zhai","qi zhi","qi zhu","qia","qian","qian gan","qian jian","qian jin","qian kan","qian lian","qian qin","qian qing","qian shan","qian su","qian wan","qian xi","qian xian","qian xun","qian yan","qian zan","qiang","qiang cang","qiang cheng","qiang jiang","qiang kong","qiang qian","qiang se","qiao","qiao ao","qiao jiao","qiao que","qiao san","qiao sao","qiao shao","qiao xiao","qiao yao","qiao zhao","qie","qie he","qie ji","qie jia","qie jie","qie ju","qie ni","qie qian","qiep","qiet","qiex","qii","qin","qin chen","qin jin","qin qian","qin qing","qin shen","qin tan","qin xian","qing","qing jing","qing keng","qing qi","qing qian","qing zheng","qiong","qiong huan","qiong wei","qip","qit","qiu","qiu chou","qiu jiao","qiu rou","qiu wu","qix","qiy","qo","qop","qot","qox","qp","qq","qu","qu chu","qu cu","qu ju","qu jue","qu kou","qu ou","qu xu","qu yu","qua","quan","quan juan","quan shuan","quan xuan","quan zhuan","que","que hu","que jue","que ke","que qi","que qiao","que xi","qui","qun","quo","quop","quot","quox","qup","qur","qurx","qut","quu","quv","qux","qy","qyp","qyr","qyrx","qyt","qyx","r","ra","raa","ran","ran yan","rang","rang xiang","rao","rao nao","rap","rat","rax","ray","re","re ruo","ren","ren er","ren shen","reng","rep","reu","rex","rh","ri","ri ren","rie","rii","riy","rkh","ro","roa","rong","rong keng","rong nang","rong ying","rong yong","roo","rop","rot","rou","rox","rr","rra","rrax","rre","rrep","rret","rrex","rro","rrop","rrot","rrox","rru","rruo","rruox","rrup","rrur","rrurx","rrut","rrux","rry","rryp","rryr","rryrx","rryt","rryx","rs","ru","ru na","ruan","ruan nen","ruan nuo","rue","rueu","rui","run","ruo","ruo chuo","ruo re","ruo rua","ruo wei","ruop","ruox","rup","rur","rurx","rut","rux","rwa","rwaa","rwe","rwi","rwii","rwo","rwoo","ry","rya","ryp","ryr","ryrx","ryt","ryx","s","sa","sa sha","sa xi","saa","saam","saan","saap","saat","sab","sabs","sach","sad","sae","saeb","saebs","saech","saed","saeg","saegs","saeh","saej","saek","saekk","sael","saelb","saelg","saelh","saelm","saelp","saels","saelt","saem","saen","saeng","saenh","saenj","saep","saes","saess","saet","sag","sags","sah","sai","sai se","sai si","sai sui","sai xi","sai zong","saj","sak","sakikusa","sakk","sako","sal","salb","salg","salh","salm","salp","sals","salt","sam","san","san sa","san shen","san xian","sang","sanh","sanj","sao","sao sou","sap","sas","sass","sat","sau","sax","say","sb","sbg","sch","scwa","sd","se","se mi","se qi","se sha","se shai","se xi","seb","sebs","sech","sed","seg","segs","seh","sei","sej","sek","seki","sekk","sel","selb","selg","selh","selm","selp","sels","selt","sem","sen","seng","senh","senj","seo","seob","seobs","seoch","seod","seog","seogs","seoh","seoi","seoj","seok","seokk","seol","seolb","seolg","seolh","seolm","seolp","seols","seolt","seom","seon","seong","seonh","seonj","seop","seos","seoss","seot","sep","ses","sess","set","seu","seub","seubs","seuch","seud","seug","seugs","seuh","seuj","seuk","seukk","seul","seulb","seulg","seulh","seulm","seulp","seuls","seult","seum","seun","seung","seunh","seunj","seup","seus","seuss","seut","sex","sg","sh","sha","sha chao","sha qie","sha sa","sha suo","sha xia","sha xie","shaa","shai","shai shi","shai si","shan","shan can","shan chan","shan dan","shan dian","shan qian","shan qiao","shan sha","shan shuo","shan xian","shan yan","shan zha","shang","shang chang","shang jiong","shang zhang","shao","shao biao","shao que","shao sao","shao xiao","shap","shat","shax","shay","shch","she","she nie","she xie","she ye","she yi","she yu","shen","shen chen","shen ren","shen san","shen shi","shen xin","shen zhen","sheng","sheng cheng","sheng rui","sheng xing","shep","shet","shex","shi","shi dan","shi di","shi die","shi fei","shi kuo","shi she","shi si","shi ti","shi yi","shi zhe","shi zhi","shii","shike","shima","shin","sho","shoa","shoo","shop","shot","shou","shou sou","shou tao","shox","shoy","sht","shu","shu chou","shu dou","shu dui","shu qiao","shu shou","shu shuo","shu song","shu xun","shu zhu","shua","shuai","shuai cui","shuai lu","shuan","shuang","shui","shui lei","shui shei","shun","shun run","shuo","shuo shi","shuo shui","shuo sou","shuo su","shuo xi","shuop","shuox","shup","shur","shurx","shut","shutsu","shux","shw","shwa","shwaa","shwe","shwi","shwii","shwo","shwoo","shwoy","shy","shyp","shyr","shyrx","shyt","shyx","si","si ci","si mou","si qi","si sai","si shi","si ti","si tuo","si zhi","sib","sibs","sich","sid","sie","siep","siex","sig","sigs","sih","sii","sij","sik","sikk","sil","silb","silg","silh","silm","silp","sils","silt","sim","sin","sing","sinh","sinj","sip","sis","siss","sit","siu","six","siy","sj","sk","skw","skwa","sl","sm","sn","so","soa","sob","sobs","soch","sod","soe","soeb","soebs","soech","soed","soeg","soegs","soeh","soej","soek","soekk","soel","soelb","soelg","soelh","soelm","soelp","soels","soelt","soem","soen","soeng","soenh","soenj","soep","soes","soess","soet","sog","sogs","soh","soj","sok","sokk","sol","solb","solg","solh","solm","solp","sols","solt","som","son","song","song cong","song zhong","sonh","sonj","soo","sop","sos","soss","sot","sou","sou shu","sou song","sox","soy","sp","spwa","ss","ssa","ssab","ssabs","ssach","ssad","ssae","ssaeb","ssaebs","ssaech","ssaed","ssaeg","ssaegs","ssaeh","ssaej","ssaek","ssaekk","ssael","ssaelb","ssaelg","ssaelh","ssaelm","ssaelp","ssaels","ssaelt","ssaem","ssaen","ssaeng","ssaenh","ssaenj","ssaep","ssaes","ssaess","ssaet","ssag","ssags","ssah","ssaj","ssak","ssakk","ssal","ssalb","ssalg","ssalh","ssalm","ssalp","ssals","ssalt","ssam","ssan","ssang","ssanh","ssanj","ssap","ssas","ssass","ssat","ssax","ssb","ssd","sse","sseb","ssebs","ssech","ssed","sseg","ssegs","sseh","ssej","ssek","ssekk","ssel","sselb","sselg","sselh","sselm","sselp","ssels","sselt","ssem","ssen","sseng","ssenh","ssenj","sseo","sseob","sseobs","sseoch","sseod","sseog","sseogs","sseoh","sseoj","sseok","sseokk","sseol","sseolb","sseolg","sseolh","sseolm","sseolp","sseols","sseolt","sseom","sseon","sseong","sseonh","sseonj","sseop","sseos","sseoss","sseot","ssep","sses","ssess","sset","sseu","sseub","sseubs","sseuch","sseud","sseug","sseugs","sseuh","sseuj","sseuk","sseukk","sseul","sseulb","sseulg","sseulh","sseulm","sseulp","sseuls","sseult","sseum","sseun","sseung","sseunh","sseunj","sseup","sseus","sseuss","sseut","ssex","ssg","ssi","ssib","ssibs","ssich","ssid","ssie","ssiep","ssiex","ssig","ssigs","ssih","ssij","ssik","ssikk","ssil","ssilb","ssilg","ssilh","ssilm","ssilp","ssils","ssilt","ssim","ssin","ssing","ssinh","ssinj","ssip","ssis","ssiss","ssit","ssix","sso","ssob","ssobs","ssoch","ssod","ssoe","ssoeb","ssoebs","ssoech","ssoed","ssoeg","ssoegs","ssoeh","ssoej","ssoek","ssoekk","ssoel","ssoelb","ssoelg","ssoelh","ssoelm","ssoelp","ssoels","ssoelt","ssoem","ssoen","ssoeng","ssoenh","ssoenj","ssoep","ssoes","ssoess","ssoet","ssog","ssogs","ssoh","ssoj","ssok","ssokk","ssol","ssolb","ssolg","ssolh","ssolm","ssolp","ssols","ssolt","ssom","sson","ssong","ssonh","ssonj","ssop","ssos","ssoss","ssot","ssox","sss","ssu","ssub","ssubs","ssuch","ssud","ssug","ssugs","ssuh","ssui","ssuib","ssuibs","ssuich","ssuid","ssuig","ssuigs","ssuih","ssuij","ssuik","ssuikk","ssuil","ssuilb","ssuilg","ssuilh","ssuilm","ssuilp","ssuils","ssuilt","ssuim","ssuin","ssuing","ssuinh","ssuinj","ssuip","ssuis","ssuiss","ssuit","ssuj","ssuk","ssukk","ssul","ssulb","ssulg","ssulh","ssulm","ssulp","ssuls","ssult","ssum","ssun","ssung","ssunh","ssunj","ssup","ssus","ssuss","ssut","ssux","sswa","sswab","sswabs","sswach","sswad","sswae","sswaeb","sswaebs","sswaech","sswaed","sswaeg","sswaegs","sswaeh","sswaej","sswaek","sswaekk","sswael","sswaelb","sswaelg","sswaelh","sswaelm","sswaelp","sswaels","sswaelt","sswaem","sswaen","sswaeng","sswaenh","sswaenj","sswaep","sswaes","sswaess","sswaet","sswag","sswags","sswah","sswaj","sswak","sswakk","sswal","sswalb","sswalg","sswalh","sswalm","sswalp","sswals","sswalt","sswam","sswan","sswang","sswanh","sswanj","sswap","sswas","sswass","sswat","sswe","ssweb","sswebs","sswech","sswed","ssweg","sswegs","ssweh","sswej","sswek","sswekk","sswel","sswelb","sswelg","sswelh","sswelm","sswelp","sswels","sswelt","sswem","sswen","ssweng","sswenh","sswenj","sswep","sswes","sswess","sswet","sswi","sswib","sswibs","sswich","sswid","sswig","sswigs","sswih","sswij","sswik","sswikk","sswil","sswilb","sswilg","sswilh","sswilm","sswilp","sswils","sswilt","sswim","sswin","sswing","sswinh","sswinj","sswip","sswis","sswiss","sswit","sswo","sswob","sswobs","sswoch","sswod","sswog","sswogs","sswoh","sswoj","sswok","sswokk","sswol","sswolb","sswolg","sswolh","sswolm","sswolp","sswols","sswolt","sswom","sswon","sswong","sswonh","sswonj","sswop","sswos","sswoss","sswot","ssy","ssya","ssyab","ssyabs","ssyach","ssyad","ssyae","ssyaeb","ssyaebs","ssyaech","ssyaed","ssyaeg","ssyaegs","ssyaeh","ssyaej","ssyaek","ssyaekk","ssyael","ssyaelb","ssyaelg","ssyaelh","ssyaelm","ssyaelp","ssyaels","ssyaelt","ssyaem","ssyaen","ssyaeng","ssyaenh","ssyaenj","ssyaep","ssyaes","ssyaess","ssyaet","ssyag","ssyags","ssyah","ssyaj","ssyak","ssyakk","ssyal","ssyalb","ssyalg","ssyalh","ssyalm","ssyalp","ssyals","ssyalt","ssyam","ssyan","ssyang","ssyanh","ssyanj","ssyap","ssyas","ssyass","ssyat","ssye","ssyeb","ssyebs","ssyech","ssyed","ssyeg","ssyegs","ssyeh","ssyej","ssyek","ssyekk","ssyel","ssyelb","ssyelg","ssyelh","ssyelm","ssyelp","ssyels","ssyelt","ssyem","ssyen","ssyeng","ssyenh","ssyenj","ssyeo","ssyeob","ssyeobs","ssyeoch","ssyeod","ssyeog","ssyeogs","ssyeoh","ssyeoj","ssyeok","ssyeokk","ssyeol","ssyeolb","ssyeolg","ssyeolh","ssyeolm","ssyeolp","ssyeols","ssyeolt","ssyeom","ssyeon","ssyeong","ssyeonh","ssyeonj","ssyeop","ssyeos","ssyeoss","ssyeot","ssyep","ssyes","ssyess","ssyet","ssyo","ssyob","ssyobs","ssyoch","ssyod","ssyog","ssyogs","ssyoh","ssyoj","ssyok","ssyokk","ssyol","ssyolb","ssyolg","ssyolh","ssyolm","ssyolp","ssyols","ssyolt","ssyom","ssyon","ssyong","ssyonh","ssyonj","ssyop","ssyos","ssyoss","ssyot","ssyp","ssyr","ssyrx","ssyt","ssyu","ssyub","ssyubs","ssyuch","ssyud","ssyug","ssyugs","ssyuh","ssyuj","ssyuk","ssyukk","ssyul","ssyulb","ssyulg","ssyulh","ssyulm","ssyulp","ssyuls","ssyult","ssyum","ssyun","ssyung","ssyunh","ssyunj","ssyup","ssyus","ssyuss","ssyut","ssyx","st","strs","stwa","su","su qiu","su xie","su xiu","su yin","suan","sub","subs","such","sud","sug","sugs","suh","sui","sui duo","sui nei","sui su","sui zui","suib","suibs","suich","suid","suig","suigs","suih","suij","suik","suikk","suil","suilb","suilg","suilh","suilm","suilp","suils","suilt","suim","suin","suing","suinh","suinj","suip","suis","suiss","suit","suj","suk","sukk","sul","sulb","sulg","sulh","sulm","sulp","suls","sult","sum","sun","sun xun","sun zhuan","sung","sunh","sunj","suo","suo rui","suo se","suo sha","suo su","suop","suox","sup","sur","surx","sus","suss","sut","suu","sux","sv","sw","swa","swaa","swab","swabs","swach","swad","swae","swaeb","swaebs","swaech","swaed","swaeg","swaegs","swaeh","swaej","swaek","swaekk","swael","swaelb","swaelg","swaelh","swaelm","swaelp","swaels","swaelt","swaem","swaen","swaeng","swaenh","swaenj","swaep","swaes","swaess","swaet","swag","swags","swah","swaj","swak","swakk","swal","swalb","swalg","swalh","swalm","swalp","swals","swalt","swam","swan","swang","swanh","swanj","swap","swas","swass","swat","swe","sweb","swebs","swech","swed","sweg","swegs","sweh","swej","swek","swekk","swel","swelb","swelg","swelh","swelm","swelp","swels","swelt","swem","swen","sweng","swenh","swenj","swep","swes","swess","swet","swg","swi","swib","swibs","swich","swid","swig","swigs","swih","swii","swij","swik","swikk","swil","swilb","swilg","swilh","swilm","swilp","swils","swilt","swim","swin","swing","swinh","swinj","swip","swis","swiss","swit","swo","swob","swobs","swoch","swod","swog","swogs","swoh","swoj","swok","swokk","swol","swolb","swolg","swolh","swolm","swolp","swols","swolt","swom","swon","swong","swonh","swonj","swoo","swop","swos","swoss","swot","swz","sy","sya","syab","syabs","syach","syad","syae","syaeb","syaebs","syaech","syaed","syaeg","syaegs","syaeh","syaej","syaek","syaekk","syael","syaelb","syaelg","syaelh","syaelm","syaelp","syaels","syaelt","syaem","syaen","syaeng","syaenh","syaenj","syaep","syaes","syaess","syaet","syag","syags","syah","syaj","syak","syakk","syal","syalb","syalg","syalh","syalm","syalp","syals","syalt","syam","syan","syang","syanh","syanj","syap","syas","syass","syat","sye","syeb","syebs","syech","syed","syeg","syegs","syeh","syej","syek","syekk","syel","syelb","syelg","syelh","syelm","syelp","syels","syelt","syem","syen","syeng","syenh","syenj","syeo","syeob","syeobs","syeoch","syeod","syeog","syeogs","syeoh","syeoj","syeok","syeokk","syeol","syeolb","syeolg","syeolh","syeolm","syeolp","syeols","syeolt","syeom","syeon","syeong","syeonh","syeonj","syeop","syeos","syeoss","syeot","syep","syes","syess","syet","syo","syob","syobs","syoch","syod","syog","syogs","syoh","syoj","syok","syokk","syol","syolb","syolg","syolh","syolm","syolp","syols","syolt","syom","syon","syong","syonh","syonj","syop","syos","syoss","syot","syp","syr","syrx","syt","syu","syub","syubs","syuch","syud","syug","syugs","syuh","syuj","syuk","syukk","syul","syulb","syulg","syulh","syulm","syulp","syuls","syult","syum","syun","syung","syunh","syunj","syup","syus","syuss","syut","syx","sz","szp","szwg","szz","t","ta","ta da","ta jie","ta shi","ta tan","ta tuo","taa","taai","taam","taap","tab","tabs","tabu","tach","tad","tae","taeb","taebs","taech","taed","taeg","taegs","taeh","taej","taek","taekk","tael","taelb","taelg","taelh","taelm","taelp","taels","taelt","taem","taen","taeng","taenh","taenj","taep","taes","taess","taet","tag","tags","tah","tai","tai chi","tai dai","tai lie","tai shi","tai si","tai ying","tai zhi","taj","tak","takk","tal","talb","talg","talh","talm","talp","tals","talt","tam","tan","tan chan","tan dan","tan dian","tan shan","tan shi","tan xian","tang","tang chang","tang cheng","tang dang","tang nu","tang shang","tang xing","tanh","tanj","tao","tao ben","tao chou","tao dao","tao yao","tap","tas","tass","tat","tax","tay","tc","tch","te","te tei","te zhi","teb","tebs","tech","ted","teg","tegs","teh","tej","tek","tekk","tel","telb","telg","telh","telm","telp","tels","telt","tem","ten","teng","teng chong","tenh","tenj","teo","teob","teobs","teoch","teod","teog","teogs","teoh","teoj","teok","teokk","teol","teolb","teolg","teolh","teolm","teolp","teols","teolt","teom","teon","teong","teonh","teonj","teop","teos","teoss","teot","tep","tes","tess","tet","teu","teub","teubs","teuch","teud","teug","teugs","teuh","teuj","teuk","teukk","teul","teulb","teulg","teulh","teulm","teulp","teuls","teult","teum","teun","teung","teunh","teunj","teup","teus","teuss","teut","tex","th","tha","thaa","the","thi","thii","tho","thoo","thth","thu","thwa","thwaa","thwe","thwi","thwii","thwo","thwoo","ti","ti chi","ti di","ti shi","ti xi","ti zhai","tian","tian dian","tian shen","tian tan","tian xian","tian zhen","tiao","tiao diao","tiao shao","tiao tao","tiao yao","tib","tibs","tich","tid","tie","tie che","tie jian","tie zhan","tie zhe","tiep","tiex","tig","tigs","tih","tii","tij","tik","tikk","til","tilb","tilg","tilh","tilm","tilp","tils","tilt","tim","tin","ting","ting ding","ting ying","tinh","tinj","tip","tis","tiss","tit","tix","tiy","tj","tla","tle","tli","tlo","tloo","tlu","tlv","tlwe","tn","to","toa","tob","tobs","toch","tod","toe","toeb","toebs","toech","toed","toeg","toegs","toeh","toej","toek","toekk","toel","toelb","toelg","toelh","toelm","toelp","toels","toelt","toem","toen","toeng","toenh","toenj","toep","toes","toess","toet","tog","togs","toh","toj","tok","tokk","tol","tolb","tolg","tolh","tolm","tolp","tols","tolt","tom","ton","tong","tong chuang","tong dong","tong zhong","tong zhuang","tongren","tonh","tonj","too","top","tos","toss","tot","tou","tou dou","tou tiao","tou tu","tou xu","tou yu","tox","tr","ts","tsa","tse","tsh","tsi","tso","tsoa","tsoo","tsu","tsv","tsw","tswa","tt","tta","ttab","ttabs","ttach","ttad","ttae","ttaeb","ttaebs","ttaech","ttaed","ttaeg","ttaegs","ttaeh","ttaej","ttaek","ttaekk","ttael","ttaelb","ttaelg","ttaelh","ttaelm","ttaelp","ttaels","ttaelt","ttaem","ttaen","ttaeng","ttaenh","ttaenj","ttaep","ttaes","ttaess","ttaet","ttag","ttags","ttah","ttaj","ttak","ttakk","ttal","ttalb","ttalg","ttalh","ttalm","ttalp","ttals","ttalt","ttam","ttan","ttang","ttanh","ttanj","ttap","ttas","ttass","ttat","ttb","tte","tteb","ttebs","ttech","tted","tteg","ttegs","tteh","ttej","ttek","ttekk","ttel","ttelb","ttelg","ttelh","ttelm","ttelp","ttels","ttelt","ttem","tten","tteng","ttenh","ttenj","tteo","tteob","tteobs","tteoch","tteod","tteog","tteogs","tteoh","tteoj","tteok","tteokk","tteol","tteolb","tteolg","tteolh","tteolm","tteolp","tteols","tteolt","tteom","tteon","tteong","tteonh","tteonj","tteop","tteos","tteoss","tteot","ttep","ttes","ttess","ttet","tteu","tteub","tteubs","tteuch","tteud","tteug","tteugs","tteuh","tteuj","tteuk","tteukk","tteul","tteulb","tteulg","tteulh","tteulm","tteulp","tteuls","tteult","tteum","tteun","tteung","tteunh","tteunj","tteup","tteus","tteuss","tteut","tth","ttha","tthaa","tthe","tthi","ttho","tthoo","tthwe","tti","ttib","ttibs","ttich","ttid","ttig","ttigs","ttih","ttij","ttik","ttikk","ttil","ttilb","ttilg","ttilh","ttilm","ttilp","ttils","ttilt","ttim","ttin","tting","ttinh","ttinj","ttip","ttis","ttiss","ttit","tto","ttob","ttobs","ttoch","ttod","ttoe","ttoeb","ttoebs","ttoech","ttoed","ttoeg","ttoegs","ttoeh","ttoej","ttoek","ttoekk","ttoel","ttoelb","ttoelg","ttoelh","ttoelm","ttoelp","ttoels","ttoelt","ttoem","ttoen","ttoeng","ttoenh","ttoenj","ttoep","ttoes","ttoess","ttoet","ttog","ttogs","ttoh","ttoj","ttok","ttokk","ttol","ttolb","ttolg","ttolh","ttolm","ttolp","ttols","ttolt","ttom","tton","ttong","ttonh","ttonj","ttop","ttos","ttoss","ttot","ttu","ttub","ttubs","ttuch","ttud","ttug","ttugs","ttuh","ttui","ttuib","ttuibs","ttuich","ttuid","ttuig","ttuigs","ttuih","ttuij","ttuik","ttuikk","ttuil","ttuilb","ttuilg","ttuilh","ttuilm","ttuilp","ttuils","ttuilt","ttuim","ttuin","ttuing","ttuinh","ttuinj","ttuip","ttuis","ttuiss","ttuit","ttuj","ttuk","ttukk","ttul","ttulb","ttulg","ttulh","ttulm","ttulp","ttuls","ttult","ttum","ttun","ttung","ttunh","ttunj","ttup","ttus","ttuss","ttut","ttwa","ttwab","ttwabs","ttwach","ttwad","ttwae","ttwaeb","ttwaebs","ttwaech","ttwaed","ttwaeg","ttwaegs","ttwaeh","ttwaej","ttwaek","ttwaekk","ttwael","ttwaelb","ttwaelg","ttwaelh","ttwaelm","ttwaelp","ttwaels","ttwaelt","ttwaem","ttwaen","ttwaeng","ttwaenh","ttwaenj","ttwaep","ttwaes","ttwaess","ttwaet","ttwag","ttwags","ttwah","ttwaj","ttwak","ttwakk","ttwal","ttwalb","ttwalg","ttwalh","ttwalm","ttwalp","ttwals","ttwalt","ttwam","ttwan","ttwang","ttwanh","ttwanj","ttwap","ttwas","ttwass","ttwat","ttwe","ttweb","ttwebs","ttwech","ttwed","ttweg","ttwegs","ttweh","ttwej","ttwek","ttwekk","ttwel","ttwelb","ttwelg","ttwelh","ttwelm","ttwelp","ttwels","ttwelt","ttwem","ttwen","ttweng","ttwenh","ttwenj","ttwep","ttwes","ttwess","ttwet","ttwi","ttwib","ttwibs","ttwich","ttwid","ttwig","ttwigs","ttwih","ttwij","ttwik","ttwikk","ttwil","ttwilb","ttwilg","ttwilh","ttwilm","ttwilp","ttwils","ttwilt","ttwim","ttwin","ttwing","ttwinh","ttwinj","ttwip","ttwis","ttwiss","ttwit","ttwo","ttwob","ttwobs","ttwoch","ttwod","ttwog","ttwogs","ttwoh","ttwoj","ttwok","ttwokk","ttwol","ttwolb","ttwolg","ttwolh","ttwolm","ttwolp","ttwols","ttwolt","ttwom","ttwon","ttwong","ttwonh","ttwonj","ttwop","ttwos","ttwoss","ttwot","ttya","ttyab","ttyabs","ttyach","ttyad","ttyae","ttyaeb","ttyaebs","ttyaech","ttyaed","ttyaeg","ttyaegs","ttyaeh","ttyaej","ttyaek","ttyaekk","ttyael","ttyaelb","ttyaelg","ttyaelh","ttyaelm","ttyaelp","ttyaels","ttyaelt","ttyaem","ttyaen","ttyaeng","ttyaenh","ttyaenj","ttyaep","ttyaes","ttyaess","ttyaet","ttyag","ttyags","ttyah","ttyaj","ttyak","ttyakk","ttyal","ttyalb","ttyalg","ttyalh","ttyalm","ttyalp","ttyals","ttyalt","ttyam","ttyan","ttyang","ttyanh","ttyanj","ttyap","ttyas","ttyass","ttyat","ttye","ttyeb","ttyebs","ttyech","ttyed","ttyeg","ttyegs","ttyeh","ttyej","ttyek","ttyekk","ttyel","ttyelb","ttyelg","ttyelh","ttyelm","ttyelp","ttyels","ttyelt","ttyem","ttyen","ttyeng","ttyenh","ttyenj","ttyeo","ttyeob","ttyeobs","ttyeoch","ttyeod","ttyeog","ttyeogs","ttyeoh","ttyeoj","ttyeok","ttyeokk","ttyeol","ttyeolb","ttyeolg","ttyeolh","ttyeolm","ttyeolp","ttyeols","ttyeolt","ttyeom","ttyeon","ttyeong","ttyeonh","ttyeonj","ttyeop","ttyeos","ttyeoss","ttyeot","ttyep","ttyes","ttyess","ttyet","ttyo","ttyob","ttyobs","ttyoch","ttyod","ttyog","ttyogs","ttyoh","ttyoj","ttyok","ttyokk","ttyol","ttyolb","ttyolg","ttyolh","ttyolm","ttyolp","ttyols","ttyolt","ttyom","ttyon","ttyong","ttyonh","ttyonj","ttyop","ttyos","ttyoss","ttyot","ttyu","ttyub","ttyubs","ttyuch","ttyud","ttyug","ttyugs","ttyuh","ttyuj","ttyuk","ttyukk","ttyul","ttyulb","ttyulg","ttyulh","ttyulm","ttyulp","ttyuls","ttyult","ttyum","ttyun","ttyung","ttyunh","ttyunj","ttyup","ttyus","ttyuss","ttyut","tu","tu cha","tu die","tu jia","tu shu","tu zha","tuan","tuan dong","tuan nuan","tuan shuan","tuan zhuan","tub","tubs","tuch","tud","tug","tugs","tuh","tui","tui dun","tui tun","tui tuo","tuib","tuibs","tuich","tuid","tuig","tuigs","tuih","tuij","tuik","tuikk","tuil","tuilb","tuilg","tuilh","tuilm","tuilp","tuils","tuilt","tuim","tuin","tuing","tuinh","tuinj","tuip","tuis","tuiss","tuit","tuj","tuk","tukk","tul","tulb","tulg","tulh","tulm","tulp","tuls","tult","tum","tun","tun chun","tun dun","tun kuo","tun tian","tun yun","tun zhun","tung","tunh","tunj","tuo","tuo cha","tuo chi","tuo duo","tuo shui","tuo ta","tuo yi","tuo zhe","tuop","tuot","tuox","tup","tur","turx","tus","tuss","tut","tux","tw","twa","twaa","twab","twabs","twach","twad","twae","twaeb","twaebs","twaech","twaed","twaeg","twaegs","twaeh","twaej","twaek","twaekk","twael","twaelb","twaelg","twaelh","twaelm","twaelp","twaels","twaelt","twaem","twaen","twaeng","twaenh","twaenj","twaep","twaes","twaess","twaet","twag","twags","twah","twaj","twak","twakk","twal","twalb","twalg","twalh","twalm","twalp","twals","twalt","twam","twan","twang","twanh","twanj","twap","twas","twass","twat","twe","tweb","twebs","twech","twed","tweg","twegs","tweh","twej","twek","twekk","twel","twelb","twelg","twelh","twelm","twelp","twels","twelt","twem","twen","tweng","twenh","twenj","twep","twes","twess","twet","twi","twib","twibs","twich","twid","twig","twigs","twih","twii","twij","twik","twikk","twil","twilb","twilg","twilh","twilm","twilp","twils","twilt","twim","twin","twing","twinh","twinj","twip","twis","twiss","twit","two","twob","twobs","twoch","twod","twog","twogs","twoh","twoj","twok","twokk","twol","twolb","twolg","twolh","twolm","twolp","twols","twolt","twom","twon","twong","twonh","twonj","twoo","twop","twos","twoss","twot","tya","tyab","tyabs","tyach","tyad","tyae","tyaeb","tyaebs","tyaech","tyaed","tyaeg","tyaegs","tyaeh","tyaej","tyaek","tyaekk","tyael","tyaelb","tyaelg","tyaelh","tyaelm","tyaelp","tyaels","tyaelt","tyaem","tyaen","tyaeng","tyaenh","tyaenj","tyaep","tyaes","tyaess","tyaet","tyag","tyags","tyah","tyaj","tyak","tyakk","tyal","tyalb","tyalg","tyalh","tyalm","tyalp","tyals","tyalt","tyam","tyan","tyang","tyanh","tyanj","tyap","tyas","tyass","tyat","tye","tyeb","tyebs","tyech","tyed","tyeg","tyegs","tyeh","tyej","tyek","tyekk","tyel","tyelb","tyelg","tyelh","tyelm","tyelp","tyels","tyelt","tyem","tyen","tyeng","tyenh","tyenj","tyeo","tyeob","tyeobs","tyeoch","tyeod","tyeog","tyeogs","tyeoh","tyeoj","tyeok","tyeokk","tyeol","tyeolb","tyeolg","tyeolh","tyeolm","tyeolp","tyeols","tyeolt","tyeom","tyeon","tyeong","tyeonh","tyeonj","tyeop","tyeos","tyeoss","tyeot","tyep","tyes","tyess","tyet","tyo","tyob","tyobs","tyoch","tyod","tyog","tyogs","tyoh","tyoj","tyok","tyokk","tyol","tyolb","tyolg","tyolh","tyolm","tyolp","tyols","tyolt","tyom","tyon","tyong","tyonh","tyonj","tyop","tyos","tyoss","tyot","tyu","tyub","tyubs","tyuch","tyud","tyug","tyugs","tyuh","tyuj","tyuk","tyukk","tyul","tyulb","tyulg","tyulh","tyulm","tyulp","tyuls","tyult","tyum","tyun","tyung","tyunh","tyunj","tyup","tyus","tyuss","tyut","tz","u","ua","uae","ub","ubs","uch","ud","ue","uea","uei","ueoeu","ug","ugs","uh","ui","uib","uibs","uich","uid","uig","uigs","uih","uii","uij","uik","uikk","uil","uilb","uilg","uilh","uilm","uilp","uils","uilt","uim","uin","uing","uinh","uinj","uip","uis","uiss","uit","uiu","uj","uk","ukk","ul","ulb","ulg","ulh","ulm","ulp","uls","ult","um","un","ung","unh","unj","unn","uo","uop","uox","up","us","uss","ut","uu","uye","uyeo","v","va","vap","vat","vax","vb","ve","vep","vex","vi","vie","viep","viet","viex","vip","vit","vix","vo","vop","vot","vox","vu","vup","vur","vurx","vut","vux","vwa","vy","vyp","vyr","vyrx","vyt","vyx","w","wa","wa gu","wa gua","wa gui","wa tui","wa wang","waa","waan","wab","wabs","wach","wad","wae","waeb","waebs","waech","waed","waeg","waegs","waeh","waej","waek","waekk","wael","waelb","waelg","waelh","waelm","waelp","waels","waelt","waem","waen","waeng","waenh","waenj","waep","waes","waess","waet","wag","wags","wah","wai","wai he","wai wei","waj","wak","wakk","wal","walb","walg","walh","walm","walp","wals","walt","wam","wan","wan guan","wan jian","wan luan","wan man","wan mo","wan wa","wan yu","wan yuan","wan zhuan","wang","wang kuang","wang wu","wang you","wanh","wanj","wap","was","wass","wat","wax","way","we","web","webs","wech","wed","weg","wegs","weh","wei","wei ai","wei dui","wei guo","wei hui","wei kui","wei men","wei tong","wei tuo","wei yan","wei yi","wei you","wei yu","wei zui","weiji","wej","wek","wekk","wel","welb","welg","welh","welm","welp","wels","welt","wem","wen","wen men","wen mian","wen min","wen mo","wen wan","wen yun","weng","weng yang","wenh","wenj","wep","wes","wess","wet","wex","wg","wha","whe","whi","who","whoo","whu","wi","wib","wibs","wich","wid","wig","wigs","wih","wii","wij","wik","wikk","wil","wilb","wilg","wilh","wilm","wilp","wils","wilt","wim","win","wing","winh","winj","wip","wis","wiss","wit","wo","wo ai","wo guan","wo guo","wo mai","wo o","wo wan","wo wei","wo xia","wo yue","wo zhua","woa","wob","wobs","woch","wod","wog","wogs","woh","woj","wok","wokk","wol","wolb","wolg","wolh","wolm","wolp","wols","wolt","wom","won","wong","wonh","wonj","woo","wop","wos","woss","wot","wox","wu","wu hu","wu hua","wu mao","wu mei","wu meng","wu mi","wu mo","wu mou","wu ng","wu yu","wun","wuo","wuop","wuox","wuwang","wv","ww","x","xg","xh","xi","xi ai","xi cha","xi die","xi gui","xi hu","xi ji","xi kai","xi lie","xi pan","xi qi","xi qie","xi se","xi shai","xi she","xi shi","xi shu","xi xian","xi xiao","xi xie","xi yi","xi zhe","xia","xia ga","xia ha","xia he","xia jia","xia ke","xia qia","xian","xian gan","xian jian","xian kuo","xian lian","xian qian","xian shen","xian xi","xian xin","xian xuan","xian yan","xian zhen","xiang","xiang hang","xiang hong","xiang jiong","xiang nang","xiang yang","xiao","xiao ao","xiao hao","xiao jiao","xiao qiao","xiao rao","xiao shuo","xiao sou","xiao xue","xiaochu","xiaoguo","xie","xie che","xie die","xie hai","xie hui","xie jia","xie jie","xie lie","xie sa","xie suo","xie ti","xie ya","xie ye","xie yi","xiep","xiet","xiex","xin","xin hen","xin jin","xin shen","xin xian","xing","xing hang","xing jing","xing sheng","xing ying","xiong","xiong min","xiong xuan","xiong ying","xip","xit","xiu","xiu pi","xiu xu","xix","xo","xop","xot","xox","xu","xu chu","xu chua","xu hu","xu hui","xu huo","xu ju","xu kua","xu qiu","xu qu","xu shi","xu shu","xu wei","xu xue","xu yu","xu zhu","xuan","xuan huan","xuan juan","xuan qiong","xuan shun","xuan song","xuan xian","xuan xiong","xuan yuan","xue","xue bo","xue chuo","xue hu","xue xie","xun","xun quan","xun xuan","xun yin","xun ze","xun zhui","xuo","xuox","xx","xxx","xy","xyp","xyr","xyrx","xyt","xyx","y","ya","ya e","ya jia","ya wei","ya xia","ya ye","ya zha","yaa","yab","yabs","yach","yad","yae","yaeb","yaebs","yaech","yaed","yaeg","yaegs","yaeh","yaej","yaek","yaekk","yael","yaelb","yaelg","yaelh","yaelm","yaelp","yaels","yaelt","yaem","yaen","yaeng","yaenh","yaenj","yaep","yaes","yaess","yaet","yag","yags","yah","yaj","yak","yakk","yal","yalb","yalg","yalh","yalm","yalp","yals","yalt","yam","yan","yan a","yan an","yan dan","yan dian","yan gui","yan lian","yan shan","yan tao","yan xian","yan xun","yan ya","yan ye","yan yin","yang","yang ang","yang chang","yang dang","yang juan","yang ri","yang shang","yang xiang","yang ying","yanh","yanj","yao","yao ao","yao diao","yao fo","yao li","yao tao","yao xiao","yao you","yao yue","yao zhuo","yao zu","yap","yas","yass","yat","yau","yay","yayo","ye","ye ta","ye xie","ye yan","ye yu","ye zha","yeb","yebs","yech","yed","yeg","yegs","yeh","yej","yek","yekk","yel","yelb","yelg","yelh","yelm","yelp","yels","yelt","yem","yen","yeng","yenh","yenj","yeo","yeob","yeobs","yeoch","yeod","yeog","yeogs","yeoh","yeoj","yeok","yeokk","yeol","yeolb","yeolg","yeolh","yeolm","yeolp","yeols","yeolt","yeom","yeon","yeong","yeonh","yeonj","yeoo","yeop","yeos","yeoss","yeot","yeou","yeoya","yep","yes","yess","yet","yh","yi","yi chi","yi dai","yi die","yi du","yi duo","yi ge","yi ji","yi ni","yi nian","yi pei","yi qi","yi quan","yi shi","yi si","yi tai","yi ti","yi tu","yi tui","yi wei","yi xi","yi xie","yi xu","yi yin","yi ze","yi zhi","yie","yiep","yiet","yiex","yii","yin","yin jin","yin ken","yin shen","yin xun","yin yan","yin zhi","ying","ying cheng","ying hong","ying qing","ying xing","ying yang","yip","yit","yix","yiy","yo","yoa","yoae","yob","yobs","yoch","yod","yoeo","yog","yogs","yoh","yoi","yoj","yok","yokk","yol","yolb","yolg","yolh","yolm","yolp","yols","yolt","yom","yon","yong","yong chong","yong tong","yong yu","yonh","yonj","yoo","yop","yos","yoss","yot","you","you ao","you chao","you chou","you liu","you niu","you qiu","you su","you yao","you yin","you yong","you yu","you zha","yox","yoy","yoya","yoyae","yoyeo","yu","yu ao","yu hua","yu ju","yu mou","yu ou","yu shu","yu si","yu tou","yu wei","yu wu","yu xu","yu yao","yu yi","yu yo","yu zhong","yua","yuae","yuan","yuan gun","yuan huan","yuan juan","yuan wan","yuan wei","yuan xuan","yuan yan","yuan yun","yub","yubs","yuch","yud","yue","yue hui","yue jue","yue sa","yue ti","yue wa","yue yao","yueo","yug","yugs","yuh","yui","yuj","yuk","yukk","yul","yulb","yulg","yulh","yulm","yulp","yuls","yult","yum","yun","yun gun","yun hun","yun jun","yun wen","yun wo","yun ying","yun yu","yung","yunh","yunj","yuo","yuop","yuot","yuox","yup","yur","yurx","yus","yuss","yut","yuu","yux","yuye","yuyeo","yv","yw","ywa","ywaa","ywe","ywi","ywii","ywo","ywoo","yy","yyp","yyr","yyrx","yyt","yyx","yyy","z","za","za ca","za nie","za zan","za ze","zaai","zaak","zaam","zaan","zaap","zaau","zai","zai zeng","zai zi","zam","zan","zan cen","zan cuan","zan za","zan zen","zan zuan","zang","zang cang","zang zhuang","zao","zao cao","zao qiao","zao suo","zap","zat","zau","zax","zb","ze","ze hao","ze shi","ze zhai","ze zuo","zei","zek","zen","zeng","zeng ceng","zeoi","zeon","zep","zex","zh","zha","zha cha","zha cu","zha yu","zha za","zha ze","zha zhai","zha zu","zha zuo","zhai","zhai di","zhai shi","zhan","zhan chan","zhan jian","zhan nian","zhan shan","zhang","zhao","zhao dao","zhao shao","zhao zhan","zhao zhua","zhao zhuo","zhap","zhat","zhax","zhe","zhe nie","zhe she","zhe shi","zhe zhai","zhe zhei","zhe zhu","zhe zhuo","zhen","zhen jian","zhen qin","zhen yan","zheng","zheng cheng","zheng ding","zheng keng","zhep","zhet","zhex","zhi","zhi chi","zhi chou","zhi di","zhi die","zhi hu","zhi ji","zhi jie","zhi jin","zhi li","zhi luan","zhi nai","zhi qi","zhi shi","zhi si","zhi sun","zhi ti","zhi yi","zhi zhai","zhi zhe","zhi zheng","zhi zhong","zhi zhuo","zhi zi","zho","zhong","zhong chong","zhong chuang","zhong tong","zhong yong","zhongfu","zhop","zhot","zhou","zhou chou","zhou yu","zhou zhao","zhou zhuo","zhox","zhu","zhu chu","zhu chuo","zhu cu","zhu du","zhu ning","zhu shu","zhu tou","zhu wang","zhu zhuo","zhua","zhua wo","zhua zhao","zhuai","zhuai ye","zhuan","zhuan chuan","zhuan duan","zhuan juan","zhuan suan","zhuan tuan","zhuan zhuai","zhuan zuan","zhuang","zhuang chuang","zhuang gang","zhuang hun","zhui","zhui chui","zhui cui","zhui dui","zhui rui","zhui shui","zhui zi","zhun","zhun chun","zhuo","zhuo bao","zhuo bo","zhuo chu","zhuo chuo","zhuo huo","zhuo jiao","zhuo jue","zhuo que","zhuo yi","zhuo zhao","zhuo zhu","zhuo zuo","zhuop","zhuox","zhup","zhur","zhurx","zhut","zhux","zhw","zhwa","zhy","zhyp","zhyr","zhyrx","zhyt","zhyx","zi","zi ci","zi jiu","zi ju","zi zai","zi zui","zie","ziep","ziex","zik","zim","zin","zing","zip","zit","ziu","zix","zj","zl","zo","zoa","zoeng","zoi","zong","zong cong","zong song","zong zeng","zoo","zop","zot","zou","zou chu","zou sou","zou zhou","zox","zu","zu chuo","zu cu","zu cui","zu ju","zuan","zui","zui ju","zui juan","zui nie","zui sui","zui zu","zun","zun dun","zun jian","zung","zuo","zuo chuai","zuo ze","zuo zha","zuop","zuox","zup","zur","zurx","zut","zux","zv","zwa","zy","zyp","zyr","zyrx","zyt","zyu","zyx","zz","zza","zzap","zzat","zzax","zze","zzep","zzex","zzi","zzie","zziep","zziet","zziex","zzip","zzit","zzix","zzo","zzop","zzox","zzu","zzup","zzur","zzurx","zzux","zzy","zzyp","zzyr","zzyrx","zzyt","zzyx"]'::jsonb as readings) as lookup, regexp_split_to_table(run, '') with ordinality as t(glyph, position), lateral (select ascii(glyph) - 223 as code) as offsets order by position); end $fus_search$;

-- step create:function:fuselage:function-search-3-terms (additive)
create or replace function fus_search_terms(value text) returns table(kind text, lexeme text) language plpgsql immutable strict parallel safe set jit = off as $fus_search$ begin return query
with words as (select word from regexp_split_to_table(fus_search_fold(value), ' ') as word where word <> ''),
runs as (select distinct word, fus_search_romanize(word) as readings from words where word ~ '^[⺀-⿟぀-ヿ㄀-ㄯ㆐-ㇿ㐀-䶿一-鿿가-힯豈-﫿]'),
romanized as (select distinct array_to_string(array(select split_part(reading, ' ', 1) from unnest(fus_search_romanize(word)) with ordinality as t(reading, position) order by position), '') as word from words where word !~ '^[⺀-⿟぀-ヿ㄀-ㄯ㆐-ㇿ㐀-䶿一-鿿가-힯豈-﫿]' and word ~ '[^\x01-\x7f]'),
latin as (select regexp_replace(translate(replace(replace(word, 'ph', 'f'), 'ck', 'k'), 'cqzx', 'kkss'), '(.)\1+', '\1', 'g') as folded from (select word from words union select word from romanized) as spelled where word ~ '^[a-z]{3,}$')
select 'w', word from words where word !~ '^[⺀-⿟぀-ヿ㄀-ㄯ㆐-ㇿ㐀-䶿一-鿿가-힯豈-﫿]'
union all select 'a', romanized.word from romanized where romanized.word not in (select word from words)
union all select 's', '#' || left(folded, 1) || regexp_replace(substr(folded, 2), '[aeiouyhw]', '', 'g') from latin
union all select case when position = 1 then 'r' else 'c' end, substr(word, position, 8) from runs, generate_series(1, char_length(word)) as position
union all select 'p', syllable from runs, unnest(readings) as reading, unnest(string_to_array(reading, ' ')) as syllable
union all select 'j', head || tail from runs, generate_series(1, cardinality(readings) - 1) as position, unnest(string_to_array(readings[position], ' ')) as head, unnest(string_to_array(readings[position + 1], ' ')) as tail
union all select 'j', string_agg(split_part(readings[position + step], ' ', 1), '' order by step) from runs, generate_series(1, cardinality(readings) - 2) as position, generate_series(0, least(7, cardinality(readings) - position)) as step group by word, position;
end $fus_search$;

-- step create:function:fuselage:function-search-4-document (additive)
create or replace function fus_search_document(value text) returns tsvector language plpgsql immutable strict parallel safe as $fus_search$ begin return array_to_tsvector(array(select distinct lexeme from fus_search_terms(value) where lexeme <> '' and octet_length(lexeme) <= 256)); end $fus_search$;

-- step create:function:fuselage:function-search-5-query (additive)
create or replace function fus_search_query(term text, every boolean) returns tsquery language plpgsql immutable strict parallel safe as $fus_search$ begin return (select string_agg(distinct quote_literal(lexeme) || case when kind = 'j' then '' else ':*' end, case when every then ' & ' else ' | ' end)::tsquery from fus_search_terms(regexp_replace(term, '[''’]s\M', '', 'gi')) where lexeme <> '' and (kind in ('w', 'r') or (not every and (kind in ('a', 'j') or (kind = 's' and char_length(lexeme) >= 4))))); end $fus_search$;

-- step create:function:fuselage:function-search-6-filter (additive)
create or replace function fus_search_filter(term text) returns tsquery language plpgsql immutable strict parallel safe as $fus_search$ begin return (select string_agg('(' || q::text || ')', ' & ')::tsquery from regexp_split_to_table(fus_search_fold(regexp_replace(term, '[''’]s\M', '', 'gi')), ' ') as word, fus_search_query(word, false) as q where q is not null); end $fus_search$;

-- step create:function:fus_record_label_sys_api_key_9be4e5ac (additive)
create or replace function "fus_record_label_sys_api_key_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_challenge_9681bbb1 (additive)
create or replace function "fus_record_label_sys_challenge_9681bbb1"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['address_mac']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('address_mac', to_jsonb("address_mac")) AS j FROM (SELECT $1 AS "address_mac") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_config_5ea91b46 (additive)
create or replace function "fus_record_label_sys_config_5ea91b46"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['key']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('key', to_jsonb("key")) AS j FROM (SELECT $1 AS "key") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_conversation_5885c30b (additive)
create or replace function "fus_record_label_sys_conversation_5885c30b"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['title']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('title', to_jsonb("title")) AS j FROM (SELECT $1 AS "title") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_envoy_9be4e5ac (additive)
create or replace function "fus_record_label_sys_envoy_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_envoy_channel_61398706 (additive)
create or replace function "fus_record_label_sys_envoy_channel_61398706"(uuid) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['id']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('id', to_jsonb("id")) AS j FROM (SELECT $1 AS "id") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_file_9be4e5ac (additive)
create or replace function "fus_record_label_sys_file_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_inbox_1723f7a5 (additive)
create or replace function "fus_record_label_sys_inbox_1723f7a5"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['delivery']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('delivery', to_jsonb("delivery")) AS j FROM (SELECT $1 AS "delivery") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_integration_9be4e5ac (additive)
create or replace function "fus_record_label_sys_integration_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_invitation_81b83692 (additive)
create or replace function "fus_record_label_sys_invitation_81b83692"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['email']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('email', to_jsonb("email")) AS j FROM (SELECT $1 AS "email") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_memory_5885c30b (additive)
create or replace function "fus_record_label_sys_memory_5885c30b"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['title']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('title', to_jsonb("title")) AS j FROM (SELECT $1 AS "title") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_message_8aa4917b (additive)
create or replace function "fus_record_label_sys_message_8aa4917b"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['preview']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('preview', to_jsonb("preview")) AS j FROM (SELECT $1 AS "preview") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_notification_5885c30b (additive)
create or replace function "fus_record_label_sys_notification_5885c30b"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['title']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('title', to_jsonb("title")) AS j FROM (SELECT $1 AS "title") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_outbox_5ea91b46 (additive)
create or replace function "fus_record_label_sys_outbox_5ea91b46"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['key']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('key', to_jsonb("key")) AS j FROM (SELECT $1 AS "key") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_run_952d9449 (additive)
create or replace function "fus_record_label_sys_run_952d9449"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['automation']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('automation', to_jsonb("automation")) AS j FROM (SELECT $1 AS "automation") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_session_dc0a762c (additive)
create or replace function "fus_record_label_sys_session_dc0a762c"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['via']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('via', to_jsonb("via")) AS j FROM (SELECT $1 AS "via") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_sync_376bde58 (additive)
create or replace function "fus_record_label_sys_sync_376bde58"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['sync']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('sync', to_jsonb("sync")) AS j FROM (SELECT $1 AS "sync") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_sync_row_b160eaf3 (additive)
create or replace function "fus_record_label_sys_sync_row_b160eaf3"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['remote_id']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('remote_id', to_jsonb("remote_id")) AS j FROM (SELECT $1 AS "remote_id") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_team_9be4e5ac (additive)
create or replace function "fus_record_label_sys_team_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_user_9be4e5ac (additive)
create or replace function "fus_record_label_sys_user_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_sys_workspace_9be4e5ac (additive)
create or replace function "fus_record_label_sys_workspace_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_account_entries_adab4a93 (additive)
create or replace function "fus_record_label_account_entries_adab4a93"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['reference']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('reference', to_jsonb("reference")) AS j FROM (SELECT $1 AS "reference") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_brands_9be4e5ac (additive)
create or replace function "fus_record_label_brands_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_check_alerts_c1e4961e (additive)
create or replace function "fus_record_label_check_alerts_c1e4961e"(text, text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.j #> ARRAY['check']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['subject']), 'null'::jsonb) AS right_value OFFSET 0) label_1) #>> '{}') AS value FROM (SELECT jsonb_build_object('check', to_jsonb("check"), 'subject', to_jsonb("subject")) AS j FROM (SELECT $1 AS "check", $2 AS "subject") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_commercial_settings_04ac37ca (additive)
create or replace function "fus_record_label_commercial_settings_04ac37ca"() returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (to_jsonb('Commercial settings'::text) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j FROM (SELECT 1 AS unused) label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_commission_rules_a3d62cf7 (additive)
create or replace function "fus_record_label_commission_rules_a3d62cf7"(text, date, date) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb((coalesce((label_row.j #> ARRAY['currency']), 'null'::jsonb) #>> '{}')) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['effective_on']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_1) AS left_value, (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['effective_until']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['effective_until']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb(' – '::text) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['effective_until']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_2) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['effective_until']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['effective_until']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS right_value OFFSET 0) label_3) #>> '{}') AS value FROM (SELECT jsonb_build_object('currency', to_jsonb("currency"), 'effective_on', to_jsonb("effective_on"::text), 'effective_until', to_jsonb("effective_until"::text)) AS j FROM (SELECT $1 AS "currency", $2 AS "effective_on", $3 AS "effective_until") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_document_templates_5885c30b (additive)
create or replace function "fus_record_label_document_templates_5885c30b"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['title']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('title', to_jsonb("title")) AS j FROM (SELECT $1 AS "title") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_selling_limits_0dad4a15 (additive)
create or replace function "fus_record_label_selling_limits_0dad4a15"(text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "sys_team" x WHERE x."id" = label_inputs."team") AS r0 FROM (SELECT $1 AS "team") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:selling_limits.fus_record_label (additive)
create or replace function "fus_record_label_selling_limits_0dad4a15_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_selling_limits_0dad4a15"(new."team"); return new; end $store_label$;

-- step create:function:store_label_follow (additive)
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

-- step create:function:fus_record_label_commission_closings_25e8dff4 (additive)
create or replace function "fus_record_label_commission_closings_25e8dff4"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['number']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('number', to_jsonb(x."number")) FROM "commission_runs" x WHERE x."id" = label_inputs."run") AS r0 FROM (SELECT $1 AS "run") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:commission_closings.fus_record_label (additive)
create or replace function "fus_record_label_commission_closings_25e8dff4_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_commission_closings_25e8dff4"(new."run"); return new; end $store_label$;

-- step create:function:fus_record_label_commission_runs_dfa6c159 (additive)
create or replace function "fus_record_label_commission_runs_dfa6c159"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['number']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('number', to_jsonb("number")) AS j FROM (SELECT $1 AS "number") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_commission_overrides_88dc2205 (additive)
create or replace function "fus_record_label_commission_overrides_88dc2205"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['reason']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('reason', to_jsonb("reason")) AS j FROM (SELECT $1 AS "reason") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_commission_statements_c5de8eab (additive)
create or replace function "fus_record_label_commission_statements_c5de8eab"(text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "sys_user" x WHERE x."id" = label_inputs."owner") AS r0 FROM (SELECT $1 AS "owner") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:commission_statements.fus_record_label (additive)
create or replace function "fus_record_label_commission_statements_c5de8eab_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_commission_statements_c5de8eab"(new."owner"); return new; end $store_label$;

-- step create:function:fus_record_label_commission_lines_adab4a93 (additive)
create or replace function "fus_record_label_commission_lines_adab4a93"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['reference']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('reference', to_jsonb("reference")) AS j FROM (SELECT $1 AS "reference") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_credit_controls_da9bcaef (additive)
create or replace function "fus_record_label_credit_controls_da9bcaef"(text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "sys_integration" x WHERE x."id" = label_inputs."source") AS r0 FROM (SELECT $1 AS "source") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:credit_controls.fus_record_label (additive)
create or replace function "fus_record_label_credit_controls_da9bcaef_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_credit_controls_da9bcaef"(new."source"); return new; end $store_label$;

-- step create:function:fus_record_label_credit_releases_f2fa9d57 (additive)
create or replace function "fus_record_label_credit_releases_f2fa9d57"(text, uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) AS left_value, (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['bill_numbers']), 'null'::jsonb) <> to_jsonb(''::text)))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['bill_numbers']), 'null'::jsonb) <> to_jsonb(''::text))) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb(' · '::text) AS left_value, coalesce((label_row.j #> ARRAY['bill_numbers']), 'null'::jsonb) AS right_value OFFSET 0) label_0) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['bill_numbers']), 'null'::jsonb) <> to_jsonb(''::text)))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['bill_numbers']), 'null'::jsonb) <> to_jsonb(''::text))) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('bill_numbers', to_jsonb("bill_numbers")) AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "parties" x WHERE x."id" = label_inputs."party") AS r0 FROM (SELECT $1 AS "bill_numbers", $2 AS "party") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:credit_releases.fus_record_label (additive)
create or replace function "fus_record_label_credit_releases_f2fa9d57_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_credit_releases_f2fa9d57"(new."bill_numbers", new."party"); return new; end $store_label$;

-- step create:function:fus_record_label_credit_release_orders_96021ec0 (additive)
create or replace function "fus_record_label_credit_release_orders_96021ec0"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['number']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('number', to_jsonb(x."number")) FROM "orders" x WHERE x."id" = label_inputs."order") AS r0 FROM (SELECT $1 AS "order") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:credit_release_orders.fus_record_label (additive)
create or replace function "fus_record_label_credit_release_orders_96021ec0_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_credit_release_orders_96021ec0"(new."order"); return new; end $store_label$;

-- step create:function:fus_record_label_kingdee_directories_c2dba383 (additive)
create or replace function "fus_record_label_kingdee_directories_c2dba383"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['account_name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('account_name', to_jsonb("account_name")) AS j FROM (SELECT $1 AS "account_name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_logistics_carriers_9be4e5ac (additive)
create or replace function "fus_record_label_logistics_carriers_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_orders_dfa6c159 (additive)
create or replace function "fus_record_label_orders_dfa6c159"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['number']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('number', to_jsonb("number")) AS j FROM (SELECT $1 AS "number") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_activities_5885c30b (additive)
create or replace function "fus_record_label_activities_5885c30b"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['title']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('title', to_jsonb("title")) AS j FROM (SELECT $1 AS "title") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_order_amendments_667558ac (additive)
create or replace function "fus_record_label_order_amendments_667558ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['field_name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('field_name', to_jsonb("field_name")) AS j FROM (SELECT $1 AS "field_name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_order_files_5885c30b (additive)
create or replace function "fus_record_label_order_files_5885c30b"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['title']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('title', to_jsonb("title")) AS j FROM (SELECT $1 AS "title") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_order_groups_5ce41e17 (additive)
create or replace function "fus_record_label_order_groups_5ce41e17"(date, int) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb('B'::text) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['sequence']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb(' ('::text) AS right_value OFFSET 0) label_1) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['estimated_delivery_date']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_2) AS left_value, to_jsonb(')'::text) AS right_value OFFSET 0) label_3) #>> '{}') AS value FROM (SELECT jsonb_build_object('sequence', to_jsonb("sequence"), 'estimated_delivery_date', to_jsonb("estimated_delivery_date"::text)) AS j FROM (SELECT $1 AS "estimated_delivery_date", $2 AS "sequence") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_order_lines_087e507b (additive)
create or replace function "fus_record_label_order_lines_087e507b"(uuid, text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['number']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['product_name']), 'null'::jsonb) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('product_name', to_jsonb("product_name")) AS j, (SELECT jsonb_build_object('number', to_jsonb(x."number")) FROM "orders" x WHERE x."id" = label_inputs."order") AS r0 FROM (SELECT $1 AS "order", $2 AS "product_name") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:order_lines.fus_record_label (additive)
create or replace function "fus_record_label_order_lines_087e507b_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_order_lines_087e507b"(new."order", new."product_name"); return new; end $store_label$;

-- step create:function:fus_record_label_order_line_purchase_li_02ec6e44 (additive)
create or replace function "fus_record_label_order_line_purchase_li_02ec6e44"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['product_name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('product_name', to_jsonb(x."product_name")) FROM "order_lines" x WHERE x."id" = label_inputs."sales_line") AS r0 FROM (SELECT $1 AS "sales_line") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:order_line_purchase_links.fus_record_label (additive)
create or replace function "fus_record_label_order_line_purchase_li_02ec6e44_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_order_line_purchase_li_02ec6e44"(new."sales_line"); return new; end $store_label$;

-- step create:function:fus_record_label_source_payments_adab4a93 (additive)
create or replace function "fus_record_label_source_payments_adab4a93"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['reference']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('reference', to_jsonb("reference")) AS j FROM (SELECT $1 AS "reference") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_transactions_adab4a93 (additive)
create or replace function "fus_record_label_transactions_adab4a93"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['reference']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('reference', to_jsonb("reference")) AS j FROM (SELECT $1 AS "reference") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_packagings_9be4e5ac (additive)
create or replace function "fus_record_label_packagings_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_parties_9be4e5ac (additive)
create or replace function "fus_record_label_parties_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_contacts_9be4e5ac (additive)
create or replace function "fus_record_label_contacts_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_credit_snapshots_e5948cc7 (additive)
create or replace function "fus_record_label_credit_snapshots_e5948cc7"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "parties" x WHERE x."id" = label_inputs."party") AS r0 FROM (SELECT $1 AS "party") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:credit_snapshots.fus_record_label (additive)
create or replace function "fus_record_label_credit_snapshots_e5948cc7_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_credit_snapshots_e5948cc7"(new."party"); return new; end $store_label$;

-- step create:function:fus_record_label_products_9be4e5ac (additive)
create or replace function "fus_record_label_products_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_pricing_floors_32018f56 (additive)
create or replace function "fus_record_label_pricing_floors_32018f56"(date, text, uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['group_code']), 'null'::jsonb) AS right_value OFFSET 0) label_1) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_2) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['effective_on']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_3) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('group_code', to_jsonb("group_code"), 'effective_on', to_jsonb("effective_on"::text)) AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "products" x WHERE x."id" = label_inputs."product") AS r0 FROM (SELECT $1 AS "effective_on", $2 AS "group_code", $3 AS "product") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:pricing_floors.fus_record_label (additive)
create or replace function "fus_record_label_pricing_floors_32018f56_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_pricing_floors_32018f56"(new."effective_on", new."group_code", new."product"); return new; end $store_label$;

-- step create:function:fus_record_label_stock_balance_history_7dbd0bca (additive)
create or replace function "fus_record_label_stock_balance_history_7dbd0bca"(date, text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.j #> ARRAY['region_key']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['on_date']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_1) #>> '{}') AS value FROM (SELECT jsonb_build_object('region_key', to_jsonb("region_key"), 'on_date', to_jsonb("on_date"::text)) AS j FROM (SELECT $1 AS "on_date", $2 AS "region_key") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_stock_snapshots_f5d856ac (additive)
create or replace function "fus_record_label_stock_snapshots_f5d856ac"(text, uuid, uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL AND label_row.r1 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.r1 #> ARRAY['name']), 'null'::jsonb) AS right_value OFFSET 0) label_1) AS left_value, (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['lot_number']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['lot_number']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT to_jsonb(' · '::text) AS left_value, coalesce((label_row.j #> ARRAY['lot_number']), 'null'::jsonb) AS right_value OFFSET 0) label_2) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['lot_number']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['lot_number']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS right_value OFFSET 0) label_3) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('lot_number', to_jsonb("lot_number")) AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "products" x WHERE x."id" = label_inputs."product") AS r0, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "warehouses" x WHERE x."id" = label_inputs."warehouse") AS r1 FROM (SELECT $1 AS "lot_number", $2 AS "product", $3 AS "warehouse") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:stock_snapshots.fus_record_label (additive)
create or replace function "fus_record_label_stock_snapshots_f5d856ac_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_stock_snapshots_f5d856ac"(new."lot_number", new."product", new."warehouse"); return new; end $store_label$;

-- step create:function:fus_record_label_settlements_9be4e5ac (additive)
create or replace function "fus_record_label_settlements_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_source_lot_costs_da9bcaef (additive)
create or replace function "fus_record_label_source_lot_costs_da9bcaef"(text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "sys_integration" x WHERE x."id" = label_inputs."source") AS r0 FROM (SELECT $1 AS "source") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:source_lot_costs.fus_record_label (additive)
create or replace function "fus_record_label_source_lot_costs_da9bcaef_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_source_lot_costs_da9bcaef"(new."source"); return new; end $store_label$;

-- step create:function:fus_record_label_source_purchase_orders_934a2312 (additive)
create or replace function "fus_record_label_source_purchase_orders_934a2312"(text, text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['period']), 'null'::jsonb) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('period', to_jsonb("period")) AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "sys_integration" x WHERE x."id" = label_inputs."source") AS r0 FROM (SELECT $1 AS "period", $2 AS "source") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:source_purchase_orders.fus_record_label (additive)
create or replace function "fus_record_label_source_purchase_orders_934a2312_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_source_purchase_orders_934a2312"(new."period", new."source"); return new; end $store_label$;

-- step create:function:fus_record_label_source_stock_commitmen_da9bcaef (additive)
create or replace function "fus_record_label_source_stock_commitmen_da9bcaef"(text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "sys_integration" x WHERE x."id" = label_inputs."source") AS r0 FROM (SELECT $1 AS "source") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:source_stock_commitments.fus_record_label (additive)
create or replace function "fus_record_label_source_stock_commitmen_da9bcaef_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_source_stock_commitmen_da9bcaef"(new."source"); return new; end $store_label$;

-- step create:function:fus_record_label_trade_lines_adab4a93 (additive)
create or replace function "fus_record_label_trade_lines_adab4a93"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['reference']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('reference', to_jsonb("reference")) AS j FROM (SELECT $1 AS "reference") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_user_profiles_e67bcb90 (additive)
create or replace function "fus_record_label_user_profiles_e67bcb90"(text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "sys_user" x WHERE x."id" = label_inputs."user_id") AS r0 FROM (SELECT $1 AS "user_id") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:user_profiles.fus_record_label (additive)
create or replace function "fus_record_label_user_profiles_e67bcb90_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_user_profiles_e67bcb90"(new."user_id"); return new; end $store_label$;

-- step create:function:fus_record_label_brand_assignments_81c34d54 (additive)
create or replace function "fus_record_label_brand_assignments_81c34d54"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "brands" x WHERE x."id" = label_inputs."brand") AS r0 FROM (SELECT $1 AS "brand") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:brand_assignments.fus_record_label (additive)
create or replace function "fus_record_label_brand_assignments_81c34d54_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_brand_assignments_81c34d54"(new."brand"); return new; end $store_label$;

-- step create:function:fus_record_label_warehouses_9be4e5ac (additive)
create or replace function "fus_record_label_warehouses_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_minor_units (additive)
create or replace function fus_minor_units(c text) returns int language sql immutable parallel safe as $$ select case when c in ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF') then 0 when c in ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') then 3 when c in ('CLF', 'UYW') then 4 else 2 end $$;

-- step create:engine:fus_history_register (additive)
create or replace function fus_history_register(model_name text, definition jsonb)
returns uuid language plpgsql as $fus_history_schema$
declare held record; version_id uuid; lineage_id uuid; identities jsonb := '{}';
	field_name text; field_spec jsonb; old_name text; identity_id text; prior_fields jsonb;
begin
	select s.* into held from fus_history_current c join fus_history_schema s on s.id=c.schema
	where (c.model=model_name and c.active) or (c.model=fus_history_register.definition->>'was' and c.model<>model_name)
	order by (c.model=model_name) desc limit 1 for update of c;
	if held.id is not null and held.model=model_name and held.definition=fus_history_register.definition then
		version_id := held.id;
	else
		if to_regclass('fus_audit_erase') is not null then
			if exists(select 1 from fus_audit_erase where collection in (model_name,held.model)) then
				raise exception 'History schema change waits for pending erasure of %', model_name;
			end if;
		end if;
		if held.id is not null and to_regclass('fus_approvals') is not null then
			if exists(select 1 from fus_approvals a cross join lateral jsonb_array_elements(a.records) r
				where a.state in ('Pending','ChangesRequested') and r->>'collection'=held.model) then
				raise exception 'History schema change waits for open approvals of %', held.model;
			end if;
		end if;
		lineage_id := coalesce(held.lineage,gen_random_uuid());
		prior_fields := coalesce(held.definition->'fields','{}'::jsonb) || coalesce(held.definition->'computed','{}'::jsonb);
		for field_name,field_spec in select key,value from jsonb_each(
			coalesce(fus_history_register.definition->'fields','{}'::jsonb) || coalesce(fus_history_register.definition->'computed','{}'::jsonb)) loop
			old_name := case when prior_fields ? field_name then field_name else coalesce(field_spec->>'was',field_name) end;
			identity_id := case when prior_fields ? old_name then held.fields->>old_name end;
			identities := identities || jsonb_build_object(field_name,coalesce(identity_id,gen_random_uuid()::text));
		end loop;
		insert into fus_history_schema(lineage,model,definition,fields)
		values(lineage_id,model_name,fus_history_register.definition,identities) returning id into version_id;
		if held.id is not null and held.model<>model_name then
			update fus_history_current set active=false where model=held.model;
		end if;
		insert into fus_history_current(model,schema,active) values(model_name,version_id,true)
		on conflict(model) do update set schema=excluded.schema,active=true;
	end if;
	return version_id;
end $fus_history_schema$;
create or replace function fus_history_matches(history_model text, metadata jsonb, model_name text)
returns boolean language plpgsql stable as $fus_history_match$ begin
	if not exists(select 1 from fus_history_schema where id::text=metadata->>'schema' and model=history_model) then
		raise exception 'History requires a registered schema version for %', history_model;
	end if;
	return exists(
		select 1 from fus_history_schema old join fus_history_current c on c.model=model_name
		join fus_history_schema current on current.id=c.schema and current.lineage=old.lineage
		where old.id::text=metadata->>'schema' and old.model=history_model and c.active);
end $fus_history_match$;
create or replace function fus_history_purge_fields(version_id text, model_name text, columns text[])
returns text[] language plpgsql stable as $fus_history_purge$ begin
	if not exists(select 1 from fus_history_schema old join fus_history_current c on c.model=model_name and c.active
		join fus_history_schema current on current.id=c.schema and current.lineage=old.lineage where old.id::text=version_id) then
		raise exception 'History requires a registered schema version for %', model_name;
	end if;
	return array(with old as (select * from fus_history_schema where id::text=version_id),
	current as (select s.* from fus_history_current c join fus_history_schema s on s.id=c.schema where c.model=model_name),
	fields as (select o.key as name,coalesce(old.definition->'fields'->o.key,old.definition->'computed'->o.key) as kind from old,current,
		jsonb_each_text(old.fields) o,jsonb_each_text(current.fields) n
		where o.value=n.value and exists(select 1 from unnest(columns) col where col=n.key or starts_with(col,n.key||'__')))
	select name from fields where kind->>'kind'<>'ref' or case when jsonb_typeof(kind->'to')='array' then jsonb_array_length(kind->'to') else 0 end<=1
	union select name||'__'||target from fields,jsonb_array_elements_text(case when jsonb_typeof(kind->'to')='array' then kind->'to' else '[]'::jsonb end) target where kind->>'kind'='ref' and case when jsonb_typeof(kind->'to')='array' then jsonb_array_length(kind->'to') else 0 end>1
	union select col from unnest(columns) col where col in ('id','revision','created_at','created_by','updated_at','updated_by'));
end $fus_history_purge$;

-- step create:engine:fus_audit (additive)
create or replace function store_anonymise_fields(table_name text, record_id text) returns jsonb language plpgsql volatile as $fus_audit$
declare fields jsonb;
begin
	if current_setting('fuselage.write', true) is distinct from statement_timestamp()::text then return '[]'::jsonb; end if;
	fields := nullif(current_setting('fuselage.anonymise', true), '')::jsonb -> (table_name || '/' || record_id);
	if jsonb_typeof(fields) is distinct from 'array' then return '[]'::jsonb; end if;
	return fields;
end;
$fus_audit$;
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

-- step create:table:approval_request (additive)
create table "approval_request" ("id" uuid primary key,
	"model" text not null,
	"record" text not null,
	"action" text not null,
	"requester" text not null,
	"status" text not null,
	"step" int not null,
	"steps" int not null,
	"step_names" jsonb not null,
	"approver_teams" jsonb not null,
	"approver_users" jsonb not null,
	"superseder_teams" jsonb not null,
	"closed_at" timestamptz,
	"closed_by" text,
	"revision" int default '1'::int not null,
	"created_at" timestamptz not null,
	fus_search tsvector generated always as (fus_search_document(coalesce("model"::text, ''))) stored,
	constraint "approval_request__ck__fa21e76e" check ("action" in ('create', 'update', 'delete')),
	constraint "approval_request__ck__6059f86d" check ("status" in ('Pending', 'ChangesRequested', 'Approved', 'Rejected', 'Superseded', 'Withdrawn')),
	constraint "approval_request__ck__ffc1d7d4" check (("step_names" is null or store_json_valid("step_names", '{"kind":"json","shape":{"kind":"text","many":true}}'::jsonb) is true)),
	constraint "approval_request__ck__179aee2e" check (("approver_teams" is null or store_json_valid("approver_teams", '{"kind":"json","shape":{"kind":"text","many":true}}'::jsonb) is true)),
	constraint "approval_request__ck__77c4b650" check (("approver_users" is null or store_json_valid("approver_users", '{"kind":"json","shape":{"kind":"text","many":true}}'::jsonb) is true)),
	constraint "approval_request__ck__a2ce8ad4" check (("superseder_teams" is null or store_json_valid("superseder_teams", '{"kind":"json","shape":{"kind":"text","many":true}}'::jsonb) is true)),
	constraint "approval_request__ck__04466614" check (isfinite("closed_at")),
	constraint "approval_request__ck__367d8eb4" check (isfinite("created_at"))
);

-- step create:table:sys_api_key (additive)
create table "sys_api_key" ("id" text primary key,
	"name" text not null,
	"prefix" text not null,
	"hash" text not null,
	"revoked_at" timestamptz,
	"last_used_at" timestamptz,
	"revision" int default '1'::int not null,
	"created_at" timestamptz default (now()) not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_api_key_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_api_key_9be4e5ac"("name"), ''))) stored,
	"team" text,
	"created_by" text,
	constraint "sys_api_key__ck__3ec0653c" check (isfinite("revoked_at")),
	constraint "sys_api_key__ck__21d4c9ff" check (isfinite("last_used_at")),
	constraint "sys_api_key__ck__367d8eb4" check (isfinite("created_at")),
	constraint "sys_api_key__uq__410283f1" unique ("prefix")
);

-- step create:table:sys_challenge (additive)
create table "sys_challenge" ("address_mac" text primary key,
	"code_mac" text not null,
	"attempts" int default '0'::int not null,
	"expires_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_challenge_9681bbb1"("address_mac")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_challenge_9681bbb1"("address_mac"), ''))) stored,
	constraint "sys_challenge__ck__58adc270" check (isfinite("expires_at"))
);

-- step create:table:sys_config (additive)
create table "sys_config" ("key" text primary key,
	"value" text not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_config_5ea91b46"("key")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_config_5ea91b46"("key"), ''))) stored
);

-- step create:table:sys_conversation (additive)
create table "sys_conversation" ("id" text primary key,
	"created_at" timestamptz default (now()) not null,
	"title" text,
	"owner" text,
	"envoy" text,
	"thread" text,
	"kind" text,
	"participants" jsonb,
	"parent" text,
	"restart_from" text,
	"restart_at" text,
	"run" text,
	"inputs" jsonb default '[]'::jsonb not null,
	"outputs" jsonb default '[]'::jsonb not null,
	"status" text default 'idle'::text not null,
	"lease_until" timestamptz,
	"lease_turn" text,
	"archived_at" timestamptz,
	"model" text default 'default'::text not null,
	"plan" jsonb,
	"revision" int default '1'::int not null,
	"updated_at" timestamptz default (now()) not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_conversation_5885c30b"("title")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_conversation_5885c30b"("title"), ''))) stored,
	"integration" text,
	constraint "sys_conversation__ck__367d8eb4" check (isfinite("created_at")),
	constraint "sys_conversation__ck__fb93ee62" check ("kind" in ('dm', 'group', 'email', 'task')),
	constraint "sys_conversation__ck__27c26974" check (("participants" is null or store_json_valid("participants", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_conversation__ck__cc931632" check (("inputs" is null or store_json_valid("inputs", '{"default":[],"kind":"json"}'::jsonb) is true)),
	constraint "sys_conversation__ck__44b2543d" check (("outputs" is null or store_json_valid("outputs", '{"default":[],"kind":"json"}'::jsonb) is true)),
	constraint "sys_conversation__ck__7f853ba6" check ("status" in ('idle', 'running', 'stopped')),
	constraint "sys_conversation__ck__13b8fb0a" check (isfinite("lease_until")),
	constraint "sys_conversation__ck__fe05365b" check (isfinite("archived_at")),
	constraint "sys_conversation__ck__14aaee8f" check (("plan" is null or store_json_valid("plan", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_conversation__ck__bfedbfd4" check (isfinite("updated_at"))
);

-- step create:table:sys_envoy (additive)
create table "sys_envoy" ("id" uuid primary key,
	"name" text not null,
	"audience" text default 'private'::text not null,
	"task" text default ''::text not null,
	"policies" text[] default '{}'::text[] not null,
	"group_messages" text default 'mention_or_reply'::text not null,
	"delegation" text default 'disabled'::text not null,
	"triage" boolean default false not null,
	"triage_scope" text default 'all'::text not null,
	"dm" text default 'union'::text not null,
	"active" boolean default true not null,
	"created_at" timestamptz default (now()) not null,
	"revision" int default '1'::int not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_envoy_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_envoy_9be4e5ac"("name"), ''))) stored,
	constraint "sys_envoy__ck__491bd369" check ("audience" in ('private', 'public')),
	constraint "sys_envoy__ck__61930eb4" check (not jsonb_path_exists(to_jsonb("policies"), 'strict $[*] ? (@.type() != "string")')),
	constraint "sys_envoy__ck__b5b45d76" check ("group_messages" in ('disabled', 'mention_or_reply', 'all')),
	constraint "sys_envoy__ck__de16f910" check ("delegation" in ('enabled', 'disabled')),
	constraint "sys_envoy__ck__2d3276e8" check ("triage_scope" in ('dm', 'group', 'all')),
	constraint "sys_envoy__ck__62c03b05" check ("dm" in ('union', 'envoy')),
	constraint "sys_envoy__ck__367d8eb4" check (isfinite("created_at")),
	constraint "sys_envoy__ck__c813bbcb" check ((coalesce("triage" = true, false) or coalesce("triage_scope" = 'all'::text, false)))
);

-- step create:table:sys_envoy_channel (additive)
create table "sys_envoy_channel" ("id" uuid primary key,
	"scope" jsonb,
	"group_messages" text,
	"active" boolean default true not null,
	"revision" int default '1'::int not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_envoy_channel_61398706"("id")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_envoy_channel_61398706"("id"), ''))) stored,
	"envoy" uuid not null,
	"integration" text not null,
	constraint "sys_envoy_channel__ck__6d62513f" check (("scope" is null or store_json_valid("scope", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_envoy_channel__ck__b5b45d76" check ("group_messages" in ('disabled', 'mention_or_reply', 'all')),
	constraint "sys_envoy_channel__uq__9101eba5" unique nulls not distinct ("envoy", "integration")
);

-- step create:table:sys_file (additive)
create table "sys_file" ("id" text primary key,
	"name" text not null,
	"mime" text not null,
	"size" int not null,
	"key" text not null,
	"sha256" text not null,
	"field" text not null,
	"revision" int default '1'::int not null,
	"created_at" timestamptz not null,
	"created_by" text,
	"updated_at" timestamptz,
	"updated_by" text,
	"fus_record_label" text generated always as ("fus_record_label_sys_file_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_file_9be4e5ac"("name"), ''))) stored,
	constraint "sys_file__ck__367d8eb4" check (isfinite("created_at")),
	constraint "sys_file__ck__bfedbfd4" check (isfinite("updated_at"))
);

-- step create:table:sys_inbox (additive)
create table "sys_inbox" ("id" uuid primary key,
	"sync" text not null,
	"delivery" text not null,
	"received_at" timestamptz not null,
	"headers" jsonb,
	"body" jsonb,
	"consumed_at" timestamptz,
	"fus_record_label" text generated always as ("fus_record_label_sys_inbox_1723f7a5"("delivery")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_inbox_1723f7a5"("delivery"), ''))) stored,
	"instance" text not null,
	constraint "sys_inbox__ck__c5857e25" check (isfinite("received_at")),
	constraint "sys_inbox__ck__533ced4e" check (("headers" is null or store_json_valid("headers", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_inbox__ck__b2cfee0c" check (("body" is null or store_json_valid("body", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_inbox__ck__a7351f01" check (isfinite("consumed_at")),
	constraint "sys_inbox__uq__243217d1" unique nulls not distinct ("sync", "instance", "delivery")
);

-- step create:table:sys_integration (additive)
create table "sys_integration" ("id" text primary key,
	"integration" text not null,
	"name" text not null,
	"active" boolean default true not null,
	"configuration" jsonb default '{}'::jsonb not null,
	"import_start" jsonb,
	"listen" jsonb,
	"classifier" jsonb,
	"notifies" boolean default false not null,
	"status" jsonb,
	"epoch" text,
	"revision" int default '1'::int not null,
	"updated_at" timestamptz default (now()) not null,
	"state" text generated always as (((case when "active" then coalesce(("status" ->> 'state'), 'unpaired'::text) else 'paused'::text end))::text) stored,
	"fus_record_label" text generated always as ("fus_record_label_sys_integration_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_integration_9be4e5ac"("name"), ''))) stored,
	"owner" text,
	constraint "sys_integration__ck__fc03c40f" check (("configuration" is null or store_json_valid("configuration", '{"default":{},"kind":"json"}'::jsonb) is true)),
	constraint "sys_integration__ck__da5b6244" check (("import_start" is null or store_json_valid("import_start", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_integration__ck__d303bac9" check (("listen" is null or store_json_valid("listen", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_integration__ck__72687215" check (("classifier" is null or store_json_valid("classifier", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_integration__ck__67fc27ec" check (("status" is null or store_json_valid("status", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_integration__ck__bfedbfd4" check (isfinite("updated_at"))
);

-- step create:table:sys_invitation (additive)
create table "sys_invitation" ("id" text primary key,
	"email" text,
	"phone" text,
	"external" boolean default false not null,
	"party" jsonb,
	"expires_at" timestamptz not null,
	"accepted_at" timestamptz,
	"revoked_at" timestamptz,
	"revision" int default '1'::int not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_invitation_81b83692"("email")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_invitation_81b83692"("email"), ''))) stored,
	"invited_by" text,
	"team" text,
	constraint "sys_invitation__ck__cceca9d3" check (("party" is null or store_json_valid("party", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_invitation__ck__58adc270" check (isfinite("expires_at")),
	constraint "sys_invitation__ck__43a80355" check (isfinite("accepted_at")),
	constraint "sys_invitation__ck__3ec0653c" check (isfinite("revoked_at")),
	constraint "sys_invitation__ck__aea09130" check (("email" is not null or "phone" is not null)),
	constraint "sys_invitation__ck__e2d2706a" check (("accepted_at" is null or "revoked_at" is null))
);

-- step create:table:sys_memory (additive)
create table "sys_memory" ("id" uuid primary key,
	"title" text not null,
	"text" text not null,
	"created_at" timestamptz default (now()) not null,
	"updated_at" timestamptz default (now()) not null,
	"revision" int default '1'::int not null,
	"concepts" text[] default '{}'::text[] not null,
	"status" text default 'current'::text not null,
	"superseded_by" text,
	"reviewed" int,
	"fus_record_label" text generated always as ("fus_record_label_sys_memory_5885c30b"("title")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_memory_5885c30b"("title"), '') || ' ' || coalesce("text"::text, '') || ' ' || coalesce(fus_search_join("concepts"::text[]), ''))) stored,
	fus_embedding vector(1536),
	"owner" text,
	"saved_by" text,
	constraint "sys_memory__ck__10aed096" check (char_length("title") <= 120),
	constraint "sys_memory__ck__1a3dc7ce" check (char_length("text") <= 2000),
	constraint "sys_memory__ck__367d8eb4" check (isfinite("created_at")),
	constraint "sys_memory__ck__bfedbfd4" check (isfinite("updated_at")),
	constraint "sys_memory__ck__ea7e531f" check (not jsonb_path_exists(to_jsonb("concepts"), 'strict $[*] ? (@.type() != "string")')),
	constraint "sys_memory__ck__78a6e00c" check ("status" in ('current', 'superseded', 'obsolete')),
	constraint "sys_memory__uq__88d3fd73" unique nulls not distinct ("owner", "title"),
	constraint "sys_memory__ck__c68ccdbc" check (("superseded_by" is null or coalesce("status" = 'superseded'::text, false)))
);

-- step create:table:sys_message (additive)
create table "sys_message" ("id" text primary key,
	"created_at" timestamptz default (now()) not null,
	"conversation" text,
	"seq" bigint generated by default as identity,
	"role" text,
	"content" jsonb,
	"preview" text,
	"text" text,
	"state" text,
	"mode" text,
	"as" jsonb,
	"author" text,
	"meta" jsonb,
	"supersedes" text,
	"copied_from" text,
	"turn" text,
	"read_by" text,
	"delivered_turn" text,
	"about" jsonb,
	"direction" text,
	"origin" text,
	"provider_id" text,
	"version" text,
	"sender" text,
	"sender_name" text,
	"sent_at" timestamptz,
	"source_at" timestamptz,
	"invocation" text,
	"addressed" boolean,
	"refused" text,
	"email" jsonb,
	"reply_to" text,
	"deleted_at" timestamptz,
	"edited_at" timestamptz,
	"status" text,
	"attempts" int default '0'::int not null,
	"next_attempt_at" timestamptz,
	"claimed_at" timestamptz,
	"error" text,
	"message" jsonb,
	"thread" text,
	"epoch" text,
	"delivery" jsonb default '[]'::jsonb not null,
	"presume_at" timestamptz,
	"fus_record_label" text generated always as ("fus_record_label_sys_message_8aa4917b"("preview")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_message_8aa4917b"("preview"), ''))) stored,
	"integration" text,
	constraint "sys_message__ck__367d8eb4" check (isfinite("created_at")),
	constraint "sys_message__ck__b261603c" check ("role" in ('user', 'assistant', 'system', 'tool')),
	constraint "sys_message__ck__d15d4c4e" check (("content" is null or store_json_valid("content", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_message__ck__72297355" check ("state" in ('pending', 'queued', 'scheduled', 'consumed', 'cancelled', 'confirm', 'approved', 'streaming', 'running', 'job')),
	constraint "sys_message__ck__b52b9954" check ("mode" in ('agent', 'plan', 'compact')),
	constraint "sys_message__ck__5cc387c4" check (("as" is null or store_json_valid("as", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_message__ck__66a46aa1" check (("meta" is null or store_json_valid("meta", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_message__ck__f6576594" check (("about" is null or store_json_valid("about", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_message__ck__1573b699" check ("direction" in ('inbound', 'outbound')),
	constraint "sys_message__ck__d40d36b1" check ("origin" in ('live', 'sync')),
	constraint "sys_message__ck__057f376e" check (isfinite("sent_at")),
	constraint "sys_message__ck__23a77955" check (isfinite("source_at")),
	constraint "sys_message__ck__bd0c4a0e" check (("email" is null or store_json_valid("email", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_message__ck__e92641ad" check (isfinite("deleted_at")),
	constraint "sys_message__ck__57ae3894" check (isfinite("edited_at")),
	constraint "sys_message__ck__ad7a04f4" check ("status" in ('queued', 'sending', 'sent', 'uncertain', 'deferred', 'delivered', 'read', 'opened', 'replied', 'bounced', 'failed', 'complained', 'skipped')),
	constraint "sys_message__ck__f6ff471a" check (isfinite("next_attempt_at")),
	constraint "sys_message__ck__a7d38bd9" check (isfinite("claimed_at")),
	constraint "sys_message__ck__3f646fdc" check (("message" is null or store_json_valid("message", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_message__ck__4626e31a" check (("delivery" is null or store_json_valid("delivery", '{"default":[],"kind":"json"}'::jsonb) is true)),
	constraint "sys_message__ck__b99a97ab" check (isfinite("presume_at")),
	constraint "sys_message__ck__a4c99d24" check (("direction" is null or "integration" is not null)),
	constraint "sys_message__ck__da4868a3" check (("status" is null or coalesce("direction" = 'outbound'::text, false))),
	constraint "sys_message__ck__e1ef6fea" check (("origin" is null or "direction" is not null))
);

-- step create:table:sys_notification (additive)
create table "sys_notification" ("id" text primary key,
	"source" text default 'app'::text not null,
	"recipient" jsonb not null,
	"title" text not null,
	"body" text,
	"link" jsonb,
	"attachments" jsonb default '[]'::jsonb not null,
	"once" text,
	"at" timestamptz not null,
	"member" text not null,
	"read_at" timestamptz,
	"fus_record_label" text generated always as ("fus_record_label_sys_notification_5885c30b"("title")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_notification_5885c30b"("title"), ''))) stored,
	constraint "sys_notification__ck__8664bf27" check ("source" in ('app', 'workspace')),
	constraint "sys_notification__ck__8e13ac8a" check (("recipient" is null or store_json_valid("recipient", '{"kind":"json"}'::jsonb) is true)),
	constraint "sys_notification__ck__af8b3b10" check (("link" is null or store_json_valid("link", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_notification__ck__c9a52988" check (("attachments" is null or store_json_valid("attachments", '{"default":[],"kind":"json"}'::jsonb) is true)),
	constraint "sys_notification__ck__2298f760" check (isfinite("at")),
	constraint "sys_notification__ck__db820902" check (isfinite("read_at")),
	constraint "sys_notification__uq__544dc786" unique ("once")
);

-- step create:table:sys_outbox (additive)
create table "sys_outbox" ("id" uuid primary key,
	"seq" bigint generated by default as identity,
	"sync" text not null,
	"model" text not null,
	"record" text not null,
	"op" text not null,
	"delivery_op" text,
	"record_revision" int not null,
	"preserve_local" boolean default false not null,
	"image" jsonb,
	"changed" jsonb default '[]'::jsonb not null,
	"key" text not null,
	"status" text default 'queued'::text not null,
	"attempts" int default '0'::int not null,
	"next_attempt_at" timestamptz not null,
	"claimed_at" timestamptz,
	"error" jsonb,
	"epoch" text,
	"acked_at" timestamptz,
	"result" jsonb,
	"at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_outbox_5ea91b46"("key")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_outbox_5ea91b46"("key"), ''))) stored,
	"instance" text not null,
	"writer" text,
	constraint "sys_outbox__ck__4bdc0603" check ("op" in ('create', 'update', 'delete')),
	constraint "sys_outbox__ck__0e6efdd2" check ("delivery_op" in ('create', 'update', 'delete')),
	constraint "sys_outbox__ck__cb287458" check (("image" is null or store_json_valid("image", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_outbox__ck__8ad02efa" check (("changed" is null or store_json_valid("changed", '{"default":[],"kind":"json","shape":{"kind":"text","many":true}}'::jsonb) is true)),
	constraint "sys_outbox__ck__fb29df7c" check ("status" in ('queued', 'sending', 'acked', 'failed', 'dead', 'skipped')),
	constraint "sys_outbox__ck__f6ff471a" check (isfinite("next_attempt_at")),
	constraint "sys_outbox__ck__a7d38bd9" check (isfinite("claimed_at")),
	constraint "sys_outbox__ck__b77b5c87" check (("error" is null or store_json_valid("error", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_outbox__ck__c8a3b1f1" check (isfinite("acked_at")),
	constraint "sys_outbox__ck__0bde5ff1" check (("result" is null or store_json_valid("result", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_outbox__ck__2298f760" check (isfinite("at")),
	constraint "sys_outbox__uq__f1a22a1c" unique ("key")
);

-- step create:table:sys_run (additive)
create table "sys_run" ("id" text primary key,
	"automation" text not null,
	"input" jsonb not null,
	"due_at" timestamptz not null,
	"key" text,
	"cause" text not null,
	"depth" int not null,
	"state" text default 'queued'::text not null,
	"attempts" int default '0'::int not null,
	"leases" int default '0'::int not null,
	"run_key" text,
	"started_at" timestamptz,
	"finished_at" timestamptz,
	"progress" jsonb,
	"output" jsonb,
	"error" jsonb,
	"results" jsonb default '[]'::jsonb not null,
	"actor" text,
	"starter" jsonb,
	"trigger" jsonb,
	"fus_record_label" text generated always as ("fus_record_label_sys_run_952d9449"("automation")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_run_952d9449"("automation"), ''))) stored,
	constraint "sys_run__ck__fcb01943" check (("input" is null or store_json_valid("input", '{"kind":"json"}'::jsonb) is true)),
	constraint "sys_run__ck__9f882481" check (isfinite("due_at")),
	constraint "sys_run__ck__18e6b6a1" check ("cause" in ('cron', 'effect', 'write', 'time', 'schedule', 'start', 'retry', 'handoff', 'continue', 'provider', 'platform', 'manual', 'direct')),
	constraint "sys_run__ck__4dd1aaab" check ("state" in ('queued', 'running', 'succeeded', 'failed', 'stopped', 'skipped')),
	constraint "sys_run__ck__df253602" check (isfinite("started_at")),
	constraint "sys_run__ck__a6d9a98d" check (isfinite("finished_at")),
	constraint "sys_run__ck__ca03cc42" check (("progress" is null or store_json_valid("progress", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_run__ck__b291c454" check (("output" is null or store_json_valid("output", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_run__ck__b77b5c87" check (("error" is null or store_json_valid("error", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_run__ck__f38716e4" check (("results" is null or store_json_valid("results", '{"default":[],"kind":"json"}'::jsonb) is true)),
	constraint "sys_run__ck__20970459" check (("starter" is null or store_json_valid("starter", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_run__ck__6dade4e5" check (("trigger" is null or store_json_valid("trigger", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_run__uq__f1a22a1c" unique ("key")
);

-- step create:table:sys_session (additive)
create table "sys_session" ("id" text primary key,
	"token_hash" text not null,
	"via" text not null,
	"created_at" timestamptz not null,
	"expires_at" timestamptz not null,
	"refreshed_at" timestamptz not null,
	"agent" text,
	"fus_record_label" text generated always as ("fus_record_label_sys_session_dc0a762c"("via")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_session_dc0a762c"("via"), ''))) stored,
	"user" text not null,
	"impersonated_by" text,
	constraint "sys_session__ck__30a5a136" check ("via" in ('code', 'invitation', 'signup', 'host', 'anonymous')),
	constraint "sys_session__ck__367d8eb4" check (isfinite("created_at")),
	constraint "sys_session__ck__58adc270" check (isfinite("expires_at")),
	constraint "sys_session__ck__e61a07a4" check (isfinite("refreshed_at")),
	constraint "sys_session__uq__ba86567f" unique ("token_hash")
);

-- step create:table:sys_sync (additive)
create table "sys_sync" ("id" uuid primary key,
	"sync" text not null,
	"partition" text default ''::text not null,
	"cursor" jsonb,
	"cycle" int default '0'::int not null,
	"phase" text default 'read'::text not null,
	"health" jsonb,
	"digest" text not null,
	"version" int default '0'::int not null,
	"started_at" timestamptz default (now()) not null,
	"last_read_at" timestamptz,
	"last_change_at" timestamptz,
	"last_hint_at" timestamptz,
	"fus_record_label" text generated always as ("fus_record_label_sys_sync_376bde58"("sync")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_sync_376bde58"("sync"), ''))) stored,
	"instance" text not null,
	constraint "sys_sync__ck__e99263c2" check (("cursor" is null or store_json_valid("cursor", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_sync__ck__f5908383" check ("phase" in ('read', 'reconcile')),
	constraint "sys_sync__ck__98079e6a" check (("health" is null or store_json_valid("health", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_sync__ck__df253602" check (isfinite("started_at")),
	constraint "sys_sync__ck__d1313278" check (isfinite("last_read_at")),
	constraint "sys_sync__ck__232ebd77" check (isfinite("last_change_at")),
	constraint "sys_sync__ck__22245f07" check (isfinite("last_hint_at")),
	constraint "sys_sync__uq__6547545b" unique nulls not distinct ("sync", "instance", "partition")
);

-- step create:table:sys_sync_row (additive)
create table "sys_sync_row" ("id" uuid primary key,
	"sync" text not null,
	"partition" text default ''::text not null,
	"remote_id" text,
	"record" text not null,
	"remote_version" text,
	"cycle" int not null,
	"acked_revision" int,
	"fus_record_label" text generated always as ("fus_record_label_sys_sync_row_b160eaf3"("remote_id")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_sync_row_b160eaf3"("remote_id"), ''))) stored,
	"instance" text not null,
	constraint "sys_sync_row__uq__d838f8ad" unique nulls not distinct ("sync", "instance", "record")
);

-- step create:table:sys_team (additive)
create table "sys_team" ("id" text primary key,
	"name" text not null,
	"policies" text[] default '{}'::text[] not null,
	"created_at" timestamptz default (now()) not null,
	"revision" int default '1'::int not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_team_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_team_9be4e5ac"("name"), ''))) stored,
	"parent" text,
	constraint "sys_team__ck__61930eb4" check (not jsonb_path_exists(to_jsonb("policies"), 'strict $[*] ? (@.type() != "string")')),
	constraint "sys_team__ck__367d8eb4" check (isfinite("created_at"))
);

-- step create:table:sys_user (additive)
create table "sys_user" ("id" text primary key,
	"email" text,
	"name" text not null,
	"preferences" jsonb default '{}'::jsonb not null,
	"kind" text default 'staff'::text not null,
	"active" boolean default true not null,
	"admin" boolean default false not null,
	"signup" boolean default false not null,
	"party" jsonb,
	"phone" text,
	"telegram" text,
	"slack" text,
	"discord" text,
	"time_zone" text,
	"revision" int default '1'::int not null,
	"created_at" timestamptz default (now()) not null,
	"last_seen" timestamptz,
	"party_id" text generated always as ((("party" ->> 'id'))::text) stored,
	"phone_key" text generated always as ((regexp_replace("phone", '\D', '', 'g'))::text) stored,
	"fus_record_label" text generated always as ("fus_record_label_sys_user_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_user_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, '') || ' ' || coalesce("email"::text, ''))) stored,
	"team" text,
	constraint "sys_user__ck__88131100" check ("email" ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
	constraint "sys_user__ck__8405d565" check (("preferences" is null or store_json_valid("preferences", '{"default":{},"kind":"json","shape":{"fields":{"appearance":{"kind":"enum","optional":true,"values":["light","dark","system"]},"locale":{"kind":"text","max":35,"optional":true},"sounds":{"kind":"bool","optional":true}},"kind":"object"}}'::jsonb) is true)),
	constraint "sys_user__ck__73877b7a" check ("kind" in ('staff', 'external', 'anonymous')),
	constraint "sys_user__ck__cceca9d3" check (("party" is null or store_json_valid("party", '{"kind":"json","optional":true}'::jsonb) is true)),
	constraint "sys_user__ck__7c0a1d23" check ("time_zone" ~ '^[A-Za-z_]+(/[A-Za-z0-9_+\-]+)*$'),
	constraint "sys_user__ck__367d8eb4" check (isfinite("created_at")),
	constraint "sys_user__ck__9658c5b5" check (isfinite("last_seen")),
	constraint "sys_user__ck__477bc0d2" check ((coalesce("admin" = false, false) or coalesce("kind" = 'staff'::text, false)))
);

-- step create:table:sys_workspace (additive)
create table "sys_workspace" ("id" text primary key,
	"name" text,
	"revision" int default '1'::int not null,
	"fus_record_label" text generated always as ("fus_record_label_sys_workspace_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_sys_workspace_9be4e5ac"("name"), ''))) stored,
	constraint "sys_workspace__ck__a12e11bb" check (char_length("name") <= 120),
	constraint "sys_workspace__ck__4e7b428e" check ((coalesce("id" = '00000000-0000-0000-0000-000000000001'::text, false)))
);

-- step create:table:account_entries (additive)
create table "account_entries" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"direction" text not null,
	"kind" text not null,
	"reference" text not null,
	"dated_on" date not null,
	"due_on" date,
	"delivered_on" date,
	"staff_name" text,
	"currency" text not null,
	"remaining" numeric not null,
	"settled_on" date,
	"settlements" jsonb not null,
	"reverses" text,
	"offsets" jsonb,
	"standalone" boolean default false not null,
	"audited" boolean default true not null,
	"fus_record_label" text generated always as ("fus_record_label_account_entries_adab4a93"("reference")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_account_entries_adab4a93"("reference"), '') || ' ' || coalesce("reference"::text, ''))) stored,
	"source" text not null,
	"party" uuid,
	"settlement" uuid,
	"order" uuid,
	constraint "account_entries__ck__107d7293" check ("direction" in ('sales', 'purchasing')),
	constraint "account_entries__ck__9a94f479" check ("kind" in ('invoice', 'expense', 'receipt', 'payment', 'accrual')),
	constraint "account_entries__ck__0e70e78c" check (isfinite("dated_on")),
	constraint "account_entries__ck__b0edcbda" check (isfinite("due_on")),
	constraint "account_entries__ck__ca521eb8" check (isfinite("delivered_on")),
	constraint "account_entries__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "account_entries__ck__53857c1d" check ("remaining" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("remaining", fus_minor_units("currency")) = "remaining"),
	constraint "account_entries__ck__d669d8ca" check (isfinite("settled_on")),
	constraint "account_entries__ck__6d93a9a5" check (("settlements" is null or store_json_valid("settlements", '{"hidden":true,"kind":"json","shape":{"fields":{"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "account_entries__ck__17b25779" check (("offsets" is null or store_json_valid("offsets", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"against":{"kind":"text"},"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "account_entries__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:brands (additive)
create table "brands" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"source_number" text not null,
	"name" text not null,
	"active" boolean default true not null,
	"source_updated_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_brands_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_brands_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, '') || ' ' || coalesce("source_number"::text, ''))) stored,
	"source" text not null,
	constraint "brands__ck__dcfa7025" check (isfinite("source_updated_at")),
	constraint "brands__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:check_alerts (additive)
create table "check_alerts" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"check" text not null,
	"subject" text not null,
	"stage" text not null,
	"fus_record_label" text generated always as ("fus_record_label_check_alerts_c1e4961e"("check", "subject")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_check_alerts_c1e4961e"("check", "subject"), ''))) stored,
	constraint "check_alerts__ck__4dd4333e" check ("check" in ('short', 'reserved_short', 'old_stock', 'old_money', 'unprepaid')),
	constraint "check_alerts__uq__c126cd82" unique nulls not distinct ("check", "subject")
);

-- step create:table:commercial_settings (additive)
create table "commercial_settings" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"code" text default 'default'::text not null,
	"floor_rule" text default 'warn'::text not null,
	"stock_fresh_minutes" int default '30'::int not null,
	"validity_months" int default '3'::int not null,
	"remind_days" int default '14'::int not null,
	"financing_interest_rate_pct" numeric default '12.00'::numeric not null,
	"delivery_order_days" int default '3'::int not null,
	"unfulfilled_so_days" int default '3'::int not null,
	"unfulfilled_po_days" int default '3'::int not null,
	"reservation_release_days" int default '1'::int,
	"prepayment_days" int default '3'::int not null,
	"old_stock_days" jsonb default '[90,180]'::jsonb not null,
	"overdue_days" jsonb default '[0,30,60,90]'::jsonb not null,
	"product_hidden_when" text default 'months_since_last_order >= 12 && months_since_added >= 12'::text not null,
	"product_new_when" text default 'months_since_added < 1'::text not null,
	"fus_record_label" text generated always as ("fus_record_label_commercial_settings_04ac37ca"()) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_commercial_settings_04ac37ca"(), ''))) stored,
	constraint "commercial_settings__ck__f89a8caf" check ("code" in ('default')),
	constraint "commercial_settings__ck__fd8cd98a" check ("floor_rule" in ('warn', 'approve', 'refuse')),
	constraint "commercial_settings__ck__e7e8e2f1" check ("stock_fresh_minutes" >= 1),
	constraint "commercial_settings__ck__b82cea2c" check ("validity_months" >= 1 and "validity_months" <= 24),
	constraint "commercial_settings__ck__44503058" check ("remind_days" >= 2 and "remind_days" <= 60),
	constraint "commercial_settings__ck__8d5bf55d" check ("financing_interest_rate_pct" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("financing_interest_rate_pct", 2) = "financing_interest_rate_pct" and "financing_interest_rate_pct" >= 0 and "financing_interest_rate_pct" <= 100),
	constraint "commercial_settings__ck__8abd6210" check ("delivery_order_days" >= 0 and "delivery_order_days" <= 60),
	constraint "commercial_settings__ck__d406a7b8" check ("unfulfilled_so_days" >= 0 and "unfulfilled_so_days" <= 60),
	constraint "commercial_settings__ck__c536991f" check ("unfulfilled_po_days" >= 0 and "unfulfilled_po_days" <= 60),
	constraint "commercial_settings__ck__69dbe297" check ("reservation_release_days" >= 0 and "reservation_release_days" <= 30),
	constraint "commercial_settings__ck__c74f3468" check ("prepayment_days" >= 0 and "prepayment_days" <= 60),
	constraint "commercial_settings__ck__4514626b" check (("old_stock_days" is null or store_json_valid("old_stock_days", '{"default":[90,180],"kind":"int","many":true}'::jsonb) is true)),
	constraint "commercial_settings__ck__04a99e84" check (("overdue_days" is null or store_json_valid("overdue_days", '{"default":[0,30,60,90],"kind":"int","many":true}'::jsonb) is true)),
	constraint "commercial_settings__uq__8afde2d7" unique ("code")
);

-- step create:table:commission_rules (additive)
create table "commission_rules" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"eligibility_expression" text default 'true'::text not null,
	"amount_expression" text default 'basis_quantity * (rule.fixed_rate + max(spread, 0) * rule.spread_pct / 100)'::text not null,
	"parameters" jsonb,
	"code" text default 'default'::text not null,
	"currency" text not null,
	"effective_on" date not null,
	"effective_until" date,
	"basis_unit" text,
	"fixed_rate" numeric default '0'::numeric not null,
	"spread_pct" numeric default '0'::numeric not null,
	"paid_by" text default 'payment_terms'::text not null,
	"active" boolean default true not null,
	"fus_record_label" text generated always as ("fus_record_label_commission_rules_a3d62cf7"("currency", "effective_on", "effective_until")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_commission_rules_a3d62cf7"("currency", "effective_on", "effective_until"), '') || ' ' || coalesce("basis_unit"::text, ''))) stored,
	constraint "commission_rules__ck__f7d3811c" check (("parameters" is null or store_json_valid("parameters", '{"kind":"json","optional":true,"shape":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "commission_rules__ck__f89a8caf" check ("code" in ('default')),
	constraint "commission_rules__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "commission_rules__ck__5f0daead" check (isfinite("effective_on")),
	constraint "commission_rules__ck__daddfbc4" check (isfinite("effective_until")),
	constraint "commission_rules__ck__57ceb996" check ("fixed_rate" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("fixed_rate", 4) = "fixed_rate"),
	constraint "commission_rules__ck__218f52a4" check ("spread_pct" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("spread_pct", 2) = "spread_pct" and "spread_pct" >= 0 and "spread_pct" <= 100),
	constraint "commission_rules__ck__2a011220" check ("paid_by" in ('payment_terms', 'thirty_days')),
	constraint "commission_rules__uq__ac073220" unique nulls not distinct ("code", "currency", "effective_on"),
	constraint "commission_rules__ck__9730fb53" check ((coalesce("fixed_rate" >= '0'::numeric, false)))
);

-- step create:table:document_templates (additive)
create table "document_templates" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"kind" text not null,
	"locale" text not null,
	"version" text not null,
	"title" text not null,
	"body" text default '{agreement}'::text not null,
	"print_layout" jsonb,
	"letterhead" jsonb,
	"contract_stamp" jsonb,
	"status" text default 'draft' not null,
	"fus_record_label" text generated always as ("fus_record_label_document_templates_5885c30b"("title")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_document_templates_5885c30b"("title"), '') || ' ' || coalesce("title"::text, ''))) stored,
	constraint "document_templates__ck__b092a0a3" check ("kind" in ('quotation', 'sales_contract', 'purchase_contract')),
	constraint "document_templates__ck__d73591a4" check ("locale" in ('en', 'zh')),
	constraint "document_templates__ck__2d6b54cc" check (("print_layout" is null or store_json_valid("print_layout", '{"accept":["text/html"],"kind":"file","max":"3MiB","optional":true}'::jsonb) is true)),
	constraint "document_templates__ck__24a3cb04" check (("letterhead" is null or store_json_valid("letterhead", '{"accept":["image/png"],"kind":"file","max":"512KiB","optional":true}'::jsonb) is true)),
	constraint "document_templates__ck__46490f34" check (("contract_stamp" is null or store_json_valid("contract_stamp", '{"accept":["image/png"],"kind":"file","max":"512KiB","optional":true}'::jsonb) is true)),
	constraint "document_templates__ck__b8d6a024" check ("status" in ('draft', 'published'))
);

-- step create:table:selling_limits (additive)
create table "selling_limits" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"daily_quantity" numeric not null,
	"team" text not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	constraint "selling_limits__ck__25219c12" check ("daily_quantity" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("daily_quantity", 3) = "daily_quantity" and "daily_quantity" >= 0),
	constraint "selling_limits__uq__fb43d451" unique ("team") deferrable initially immediate
);

-- step create:table:commission_closings (additive)
create table "commission_closings" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"run" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	constraint "commission_closings__uq__06828073" unique ("run") deferrable initially immediate
);

-- step create:table:commission_runs (additive)
create table "commission_runs" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"number" text not null,
	"kind" text default 'monthly'::text not null,
	"period" date not null,
	"status" text default 'preparing' not null,
	"prepared_at" timestamptz not null,
	"note" text,
	"fus_record_label" text generated always as ("fus_record_label_commission_runs_dfa6c159"("number")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_commission_runs_dfa6c159"("number"), ''))) stored,
	"prepared_by" text,
	constraint "commission_runs__uq__268a00e8" unique nulls not distinct ("number") deferrable initially immediate,
	constraint "commission_runs__ck__4c60f824" check ("kind" in ('monthly', 'off_cycle')),
	constraint "commission_runs__ck__8a3a9260" check (isfinite("period")),
	constraint "commission_runs__ck__d3f71c53" check ("status" in ('closed', 'draft', 'preparing')),
	constraint "commission_runs__ck__66972462" check (isfinite("prepared_at")),
	constraint "commission_runs__ex__c0f5847b" exclude using btree ("period" with =) where (coalesce("kind" = 'monthly'::text, false)) deferrable initially immediate
);

-- step create:table:commission_overrides (additive)
create table "commission_overrides" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"period" date not null,
	"currency" text not null,
	"amount" numeric not null,
	"reason" text not null,
	"fus_record_label" text generated always as ("fus_record_label_commission_overrides_88dc2205"("reason")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_commission_overrides_88dc2205"("reason"), ''))) stored,
	"owner" text not null,
	"order" uuid,
	constraint "commission_overrides__ck__8a3a9260" check (isfinite("period")),
	constraint "commission_overrides__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "commission_overrides__ck__b5e772de" check ("amount" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("amount", fus_minor_units("currency")) = "amount"),
	constraint "commission_overrides__ck__8d1ccc53" check (("amount" is distinct from '0'::numeric))
);

-- step create:table:commission_statements (additive)
create table "commission_statements" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"currency" text not null,
	"invoices" int default '0'::int not null,
	"earned" numeric default '0'::numeric not null,
	"adjustments" numeric default '0'::numeric not null,
	"carried_in" numeric default '0'::numeric not null,
	"amount" numeric default '0'::numeric not null,
	"carried_out" numeric default '0'::numeric not null,
	"to_recover" numeric default '0'::numeric not null,
	"unresolved" int default '0'::int not null,
	"owner" text not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	"run" uuid not null,
	constraint "commission_statements__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "commission_statements__ck__728f89b9" check ("invoices" >= 0),
	constraint "commission_statements__ck__13714bca" check ("earned" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("earned", fus_minor_units("currency")) = "earned"),
	constraint "commission_statements__ck__849337e4" check ("adjustments" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("adjustments", fus_minor_units("currency")) = "adjustments"),
	constraint "commission_statements__ck__bac2739c" check ("carried_in" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("carried_in", fus_minor_units("currency")) = "carried_in"),
	constraint "commission_statements__ck__b5e772de" check ("amount" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("amount", fus_minor_units("currency")) = "amount"),
	constraint "commission_statements__ck__02fa31ff" check ("carried_out" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("carried_out", fus_minor_units("currency")) = "carried_out"),
	constraint "commission_statements__ck__9d1c483b" check ("to_recover" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("to_recover", fus_minor_units("currency")) = "to_recover"),
	constraint "commission_statements__ck__31b2c1fb" check ("unresolved" >= 0),
	constraint "commission_statements__uq__df1de81f" unique nulls not distinct ("run", "owner", "currency") deferrable initially immediate,
	constraint "commission_statements__ck__f6b40cfa" check ((coalesce("amount" >= '0'::numeric, false) and coalesce("carried_out" <= '0'::numeric, false)))
);

-- step create:table:commission_lines (additive)
create table "commission_lines" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"status" text not null,
	"period" date not null,
	"subject" text not null,
	"reason" text,
	"reference" text not null,
	"invoiced_on" date,
	"product" text,
	"quantity" numeric,
	"unit" text,
	"currency" text not null,
	"floor_net" numeric,
	"spread" numeric,
	"basis_unit" text,
	"receipt" text,
	"due_on" date,
	"received_on" date,
	"days_to_pay" int,
	"received" numeric,
	"paid_before" numeric,
	"amount" numeric,
	"fus_record_label" text generated always as ("fus_record_label_commission_lines_adab4a93"("reference")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_commission_lines_adab4a93"("reference"), ''))) stored,
	"statement" uuid not null,
	"order" uuid,
	constraint "commission_lines__ck__6f420a0d" check ("status" in ('earned', 'ineligible', 'unresolved', 'adjustment')),
	constraint "commission_lines__ck__8a3a9260" check (isfinite("period")),
	constraint "commission_lines__ck__1189ad76" check ("reason" in ('paid_late', 'no_rule_gap', 'not_eligible', 'owner_unverified', 'rule_missing', 'floor_missing', 'unit_mismatch', 'expression_error', 'due_missing', 'receipt_unmatched')),
	constraint "commission_lines__ck__515d6c19" check (isfinite("invoiced_on")),
	constraint "commission_lines__ck__fd9e3d00" check ("quantity" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("quantity", 3) = "quantity"),
	constraint "commission_lines__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "commission_lines__ck__0136f038" check ("floor_net" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("floor_net", 8) = "floor_net"),
	constraint "commission_lines__ck__4d157826" check ("spread" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("spread", 8) = "spread"),
	constraint "commission_lines__ck__b0edcbda" check (isfinite("due_on")),
	constraint "commission_lines__ck__c88b8d10" check (isfinite("received_on")),
	constraint "commission_lines__ck__4427423f" check ("received" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("received", fus_minor_units("currency")) = "received"),
	constraint "commission_lines__ck__959327f4" check ("paid_before" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("paid_before", fus_minor_units("currency")) = "paid_before"),
	constraint "commission_lines__ck__b5e772de" check ("amount" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("amount", fus_minor_units("currency")) = "amount"),
	constraint "commission_lines__ck__4b735d5c" check ((("amount" is null and coalesce("status" = 'unresolved'::text, false)) or ("amount" is not null and "status" is distinct from 'unresolved'::text)))
);

-- step create:table:credit_controls (additive)
create table "credit_controls" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"enforcement" text default 'disabled'::text not null,
	"control_scope" text default 'none'::text not null,
	"customer_targeted" boolean default false not null,
	"observed_at" timestamptz not null,
	"source" text not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	constraint "credit_controls__ck__0da3043f" check ("enforcement" in ('disabled', 'off', 'warn', 'password', 'block')),
	constraint "credit_controls__ck__a07c6d20" check ("control_scope" in ('none', 'amount', 'term', 'both')),
	constraint "credit_controls__ck__50d89d25" check (isfinite("observed_at")),
	constraint "credit_controls__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:credit_releases (additive)
create table "credit_releases" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"currency" text not null,
	"source_status" text default 'blocked'::text not null,
	"approval_status" text default 'none'::text not null,
	"deliveries" jsonb default '[]'::jsonb not null,
	"delivery_amounts" jsonb default '[]'::jsonb not null,
	"delivery_count" int default '0'::int not null,
	"bill_numbers" text default ''::text not null,
	"total_amount" numeric,
	"block_reasons" text[],
	"route" text,
	"raise_from" numeric,
	"raise_to" numeric,
	"approved_fids" text[],
	"approved_hashes" jsonb,
	"audit_asked_at" timestamptz,
	"reason" text,
	"released_by" text,
	"released_at" timestamptz,
	"observed_at" timestamptz not null,
	"status" text generated always as (((case when (("source_status" = 'blocked'::text) and ("approval_status" = 'approved'::text)) then 'approved'::text else "source_status" end))::text) stored,
	"party" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("bill_numbers"::text, '') || ' ' || coalesce("released_by"::text, ''))) stored,
	"source" text not null,
	constraint "credit_releases__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "credit_releases__ck__c031b818" check ("source_status" in ('blocked', 'released', 'cleared', 'withdrawn', 'bypassed')),
	constraint "credit_releases__ck__f16d1ffd" check ("approval_status" in ('none', 'approved')),
	constraint "credit_releases__ck__20a8b592" check (("deliveries" is null or store_json_valid("deliveries", '{"default":[],"kind":"json","shape":{"fields":{"bill_number":{"kind":"text"},"bill_on":{"kind":"text","optional":true},"block_reasons":{"kind":"enum","many":true,"values":["over_limit","overdue"]},"content_hash":{"kind":"text"},"delivery":{"kind":"text","optional":true},"fid":{"kind":"text"},"order":{"kind":"text","optional":true},"order_number":{"kind":"text","optional":true},"released_at":{"kind":"text","optional":true},"released_by":{"kind":"text","optional":true},"status":{"kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "credit_releases__ck__5e776099" check (("delivery_amounts" is null or store_json_valid("delivery_amounts", '{"default":[],"kind":"json","shape":{"fields":{"amount":{"kind":"text"},"fid":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "credit_releases__ck__b383822b" check ("total_amount" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("total_amount", fus_minor_units("currency")) = "total_amount"),
	constraint "credit_releases__ck__d02fd2a2" check (not jsonb_path_exists(to_jsonb("block_reasons"), 'strict $[*] ? (@.type() != "string")') and "block_reasons" <@ array['over_limit', 'overdue']::text[]),
	constraint "credit_releases__ck__9dccc31a" check ("route" in ('one_time', 'permanent')),
	constraint "credit_releases__ck__2477b79d" check ("raise_from" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("raise_from", fus_minor_units("currency")) = "raise_from"),
	constraint "credit_releases__ck__9862dc34" check ("raise_to" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("raise_to", fus_minor_units("currency")) = "raise_to"),
	constraint "credit_releases__ck__0e653ddd" check (not jsonb_path_exists(to_jsonb("approved_fids"), 'strict $[*] ? (@.type() != "string")')),
	constraint "credit_releases__ck__e725ad15" check (("approved_hashes" is null or store_json_valid("approved_hashes", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"fid":{"kind":"text"},"hash":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "credit_releases__ck__a4f6331f" check (isfinite("audit_asked_at")),
	constraint "credit_releases__ck__bf86cc5c" check (isfinite("released_at")),
	constraint "credit_releases__ck__50d89d25" check (isfinite("observed_at")),
	constraint "credit_releases__uq__9a96c6fb" unique nulls not distinct ("source", "external_code"),
	constraint "credit_releases__ex__c284f6f8" exclude using btree ("source" with =, "party" with =) where (coalesce("source_status" = 'blocked'::text, false)) deferrable initially immediate
);

-- step create:table:credit_release_orders (additive)
create table "credit_release_orders" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"order" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	"release" uuid not null,
	constraint "credit_release_orders__uq__2057ee00" unique nulls not distinct ("release", "order") deferrable initially immediate
);

-- step create:table:kingdee_directories (additive)
create table "kingdee_directories" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"account_id" text not null,
	"account_name" text not null,
	"users" jsonb not null,
	"employees" jsonb not null,
	"terms" jsonb not null,
	"currencies" jsonb not null,
	"observed_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_kingdee_directories_c2dba383"("account_name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_kingdee_directories_c2dba383"("account_name"), ''))) stored,
	"source" text not null,
	constraint "kingdee_directories__ck__b29a2acf" check (("users" is null or store_json_valid("users", '{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "kingdee_directories__ck__c19663dd" check (("employees" is null or store_json_valid("employees", '{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "kingdee_directories__ck__21f76d77" check (("terms" is null or store_json_valid("terms", '{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "kingdee_directories__ck__de697358" check (("currencies" is null or store_json_valid("currencies", '{"kind":"json","shape":{"fields":{"code":{"kind":"text"},"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "kingdee_directories__ck__50d89d25" check (isfinite("observed_at")),
	constraint "kingdee_directories__uq__39d526be" unique ("source") deferrable initially immediate
);

-- step create:table:logistics_carriers (additive)
create table "logistics_carriers" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"name" text not null,
	"active" boolean default true not null,
	"notes" text,
	"fus_record_label" text generated always as ("fus_record_label_logistics_carriers_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_logistics_carriers_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, ''))) stored,
	constraint "logistics_carriers__uq__7b9c2684" unique ("name")
);

-- step create:table:orders (additive)
create table "orders" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"number" text not null,
	"direction" text not null,
	"source_order_key" text not null,
	"archived" boolean default false not null,
	"linked" boolean default false not null,
	"ordered_on" date default ((now()) at time zone 'Asia/Singapore')::date not null,
	"estimated_delivery_date" date,
	"currency" text not null,
	"tax_inclusive" boolean default false not null,
	"payment_method" text,
	"order_source" text,
	"customer_po_files" jsonb,
	"payment_time" date,
	"trade" jsonb default '{"kind":"domestic"}'::jsonb not null,
	"party_order_no" text,
	"delivery_address" text,
	"contract_remarks" text,
	"internal_memo" text,
	"logistics_fee" numeric,
	"other_freight" numeric,
	"acceptance_discount_fee" numeric,
	"estimated_fx_rate" numeric,
	"party_name" text,
	"owner_name" text,
	"net" numeric default 0 not null,
	"tax" numeric default 0 not null,
	"total" numeric default 0 not null,
	"open_line_count" int default 0 not null,
	"unreported_line_count" int default 0 not null,
	"line_count" int default 0 not null,
	"write_target" jsonb,
	"kingdee" jsonb,
	"kingdee_action" text,
	"active" boolean generated always as ((((not "archived") and (coalesce(("kingdee" ->> 'status'), ''::text) <> 'void'::text) and (coalesce(("kingdee" ->> 'closed'), 'false'::text) <> 'true'::text)))::boolean) stored,
	"voided" boolean generated always as ((("archived" or (coalesce(("kingdee" ->> 'status'), ''::text) = 'void'::text)))::boolean) stored,
	"unaudited" boolean generated always as (((coalesce(("kingdee" ->> 'status'), ''::text) = 'draft'::text))::boolean) stored,
	"kingdee_fid" text generated always as ((("kingdee" ->> 'fid'))::text) stored,
	"fus_record_label" text generated always as ("fus_record_label_orders_dfa6c159"("number")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_orders_dfa6c159"("number"), '') || ' ' || coalesce("number"::text, '') || ' ' || coalesce("party_name"::text, ''))) stored,
	"party" uuid not null,
	"owner" text not null,
	"warehouse" uuid,
	"ledger" text not null,
	"payment_terms" uuid,
	"contact" uuid,
	"logistics_handler" text,
	"logistics_carrier" uuid,
	constraint "orders__uq__268a00e8" unique nulls not distinct ("number") deferrable initially immediate,
	constraint "orders__ck__107d7293" check ("direction" in ('sales', 'purchasing')),
	constraint "orders__ck__a36ebd3c" check (isfinite("ordered_on")),
	constraint "orders__ck__fd41d461" check (isfinite("estimated_delivery_date")),
	constraint "orders__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "orders__ck__93d9031e" check ("payment_method" in ('wire_transfer', 'acceptance', 'wire_and_acceptance', 'wire_or_acceptance')),
	constraint "orders__ck__6ec72a2b" check ("order_source" in ('sales_contract', 'customer_po')),
	constraint "orders__ck__2871a3ec" check (("customer_po_files" is null or store_json_valid("customer_po_files", '{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","many":true,"max":"20MiB","optional":true}'::jsonb) is true)),
	constraint "orders__ck__3785db2e" check (isfinite("payment_time")),
	constraint "orders__ck__801aee41" check (("trade" is null or store_json_valid("trade", '{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}}'::jsonb) is true)),
	constraint "orders__ck__b691644f" check (char_length("party_order_no") <= 100),
	constraint "orders__ck__fe226572" check ("logistics_fee" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("logistics_fee", 2) = "logistics_fee" and "logistics_fee" >= 0),
	constraint "orders__ck__7ae9780b" check ("other_freight" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("other_freight", 2) = "other_freight" and "other_freight" >= 0),
	constraint "orders__ck__3cb51a3d" check ("acceptance_discount_fee" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("acceptance_discount_fee", 2) = "acceptance_discount_fee" and "acceptance_discount_fee" >= 0),
	constraint "orders__ck__6c31cb51" check ("estimated_fx_rate" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("estimated_fx_rate", 6) = "estimated_fx_rate" and "estimated_fx_rate" >= 0),
	constraint "orders__ck__d519ebfe" check (("write_target" is null or store_json_valid("write_target", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}'::jsonb) is true)),
	constraint "orders__ck__baecc092" check (("kingdee" is null or store_json_valid("kingdee", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}}'::jsonb) is true)),
	constraint "orders__ck__8ade3ccb" check ("kingdee_action" in ('void', 'close')),
	constraint "orders__uq__291789c4" unique ("source_order_key")
);

-- step create:table:activities (additive)
create table "activities" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"title" text not null,
	"kind" text default 'task'::text not null,
	"due_on" date default ((now()) at time zone 'Asia/Singapore')::date not null,
	"done" boolean default false not null,
	"notes" text,
	"fus_record_label" text generated always as ("fus_record_label_activities_5885c30b"("title")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_activities_5885c30b"("title"), '') || ' ' || coalesce("title"::text, '') || ' ' || coalesce("kind"::text, ''))) stored,
	"order" uuid not null,
	"owner" text not null,
	constraint "activities__ck__7d4ad170" check ("kind" in ('task', 'call', 'meeting', 'note')),
	constraint "activities__ck__b0edcbda" check (isfinite("due_on"))
);

-- step create:table:order_amendments (additive)
create table "order_amendments" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"version" text not null,
	"changed_on" date not null,
	"changed_by" text,
	"change_type" text not null,
	"scope" text not null,
	"field_name" text not null,
	"line_no" text,
	"before_value" text,
	"after_value" text,
	"reason" text,
	"commercial" boolean default false not null,
	"source_updated_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_order_amendments_667558ac"("field_name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_order_amendments_667558ac"("field_name"), ''))) stored,
	"product" uuid,
	"source" text not null,
	"order" uuid not null,
	constraint "order_amendments__ck__474998d2" check (isfinite("changed_on")),
	constraint "order_amendments__ck__c234725f" check ("change_type" in ('add', 'edit', 'delete')),
	constraint "order_amendments__ck__3f83ff13" check ("scope" in ('header', 'line')),
	constraint "order_amendments__ck__dcfa7025" check (isfinite("source_updated_at")),
	constraint "order_amendments__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:order_files (additive)
create table "order_files" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"title" text not null,
	"file" jsonb not null,
	"fus_record_label" text generated always as ("fus_record_label_order_files_5885c30b"("title")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_order_files_5885c30b"("title"), ''))) stored,
	"order" uuid not null,
	constraint "order_files__ck__b449187a" check (("file" is null or store_json_valid("file", '{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","max":"20MiB"}'::jsonb) is true))
);

-- step create:table:order_groups (additive)
create table "order_groups" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"sequence" int default '1'::int not null,
	"estimated_delivery_date" date not null,
	"arrived_on" date,
	"source_key" text,
	"fus_record_label" text generated always as ("fus_record_label_order_groups_5ce41e17"("estimated_delivery_date", "sequence")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_order_groups_5ce41e17"("estimated_delivery_date", "sequence"), ''))) stored,
	"order" uuid not null,
	constraint "order_groups__ck__16704c99" check ("sequence" >= 1),
	constraint "order_groups__ck__fd41d461" check (isfinite("estimated_delivery_date")),
	constraint "order_groups__ck__7ecf28e6" check (isfinite("arrived_on")),
	constraint "order_groups__uq__a52c492a" unique nulls not distinct ("order", "estimated_delivery_date")
);

-- step create:table:order_lines (additive)
create table "order_lines" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"batch_sequence" int,
	"line_key" text not null,
	"source_entry_id" text,
	"product_code" text not null,
	"product_name" text not null,
	"product_spec" text,
	"unit" text not null,
	"currency" text not null,
	"quantity" numeric not null,
	"shipped_quantity" numeric,
	"line_closed" boolean,
	"reserved" numeric default '0'::numeric not null,
	"unit_price" numeric not null,
	"discount_pct" numeric default '0'::numeric not null,
	"tax_rate" numeric not null,
	"purchase_order_no" text,
	"net" numeric not null,
	"tax" numeric not null,
	"total" numeric not null,
	"floor_net" numeric,
	"floor_on" date,
	"remaining_quantity" numeric generated always as (((case when (coalesce("line_closed", false) or ("quantity" <= "shipped_quantity")) then ((0))::numeric else ((("quantity")::numeric - ("shipped_quantity")::numeric))::numeric end))::numeric) stored,
	"open_qty" numeric generated always as (((case when (coalesce("line_closed", false) or ("quantity" <= coalesce(("shipped_quantity")::numeric, ((0))::numeric))) then ((0))::numeric else ((("quantity")::numeric - (coalesce(("shipped_quantity")::numeric, ((0))::numeric))::numeric))::numeric end))::numeric) stored,
	"order" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("product_code"::text, ''))) stored,
	"group" uuid,
	"product" uuid not null,
	"packaging" uuid,
	"purchase_order" uuid,
	"purchase_order_line" uuid,
	constraint "order_lines__ck__c21f5f4a" check ("batch_sequence" >= 1),
	constraint "order_lines__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "order_lines__ck__c25ace36" check ("quantity" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("quantity", 3) = "quantity" and "quantity" >= 0),
	constraint "order_lines__ck__ac49c6e6" check ("shipped_quantity" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("shipped_quantity", 3) = "shipped_quantity"),
	constraint "order_lines__ck__f1fa53e3" check ("reserved" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("reserved", 3) = "reserved" and "reserved" >= 0),
	constraint "order_lines__ck__b6b6665c" check ("unit_price" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("unit_price", 4) = "unit_price"),
	constraint "order_lines__ck__e8e53c03" check ("discount_pct" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("discount_pct", 2) = "discount_pct" and "discount_pct" >= 0 and "discount_pct" <= 100),
	constraint "order_lines__ck__b8c60a9e" check ("tax_rate" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("tax_rate", 2) = "tax_rate" and "tax_rate" >= 0 and "tax_rate" <= 100),
	constraint "order_lines__ck__4555d747" check ("net" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("net", fus_minor_units("currency")) = "net"),
	constraint "order_lines__ck__dacd0b8f" check ("tax" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("tax", fus_minor_units("currency")) = "tax"),
	constraint "order_lines__ck__80cfa0a0" check ("total" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("total", fus_minor_units("currency")) = "total"),
	constraint "order_lines__ck__0136f038" check ("floor_net" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("floor_net", 8) = "floor_net"),
	constraint "order_lines__ck__c8b5efab" check (isfinite("floor_on")),
	constraint "order_lines__uq__5ba6d2a1" unique nulls not distinct ("order", "line_key"),
	constraint "order_lines__ck__62a5b740" check ((coalesce("unit_price" >= '0'::numeric, false)))
);

-- step create:table:order_line_purchase_links (additive)
create table "order_line_purchase_links" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_po_no" text,
	"allocated_qty" numeric,
	"sales_line" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	"purchase_order" uuid,
	"purchase_order_line" uuid,
	constraint "order_line_purchase_links__ck__ceae5f42" check ("allocated_qty" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("allocated_qty", 3) = "allocated_qty" and "allocated_qty" >= 0)
);

-- step create:table:source_payments (additive)
create table "source_payments" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"kind" text not null,
	"reference" text not null,
	"offset_against" text,
	"settled_on" date not null,
	"received_on" date,
	"currency" text not null,
	"amount" numeric not null,
	"allocations" jsonb,
	"active" boolean default true not null,
	"fus_record_label" text generated always as ("fus_record_label_source_payments_adab4a93"("reference")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_source_payments_adab4a93"("reference"), ''))) stored,
	"source" text not null,
	"invoice" uuid,
	"order" uuid not null,
	constraint "source_payments__ck__a276d314" check ("kind" in ('receipt', 'payment', 'refund', 'offset')),
	constraint "source_payments__ck__d669d8ca" check (isfinite("settled_on")),
	constraint "source_payments__ck__c88b8d10" check (isfinite("received_on")),
	constraint "source_payments__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "source_payments__ck__b5e772de" check ("amount" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("amount", fus_minor_units("currency")) = "amount"),
	constraint "source_payments__ck__a025e704" check (("allocations" is null or store_json_valid("allocations", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount":{"kind":"decimal","scale":8},"gross":{"kind":"decimal","scale":8},"line":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "source_payments__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:transactions (additive)
create table "transactions" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"erp_id" text not null,
	"kind" text not null,
	"reference" text not null,
	"currency" text not null,
	"status" text default 'issued'::text not null,
	"items" jsonb,
	"issued_on" date,
	"due_on" date,
	"total" numeric,
	"credit_note" boolean default false not null,
	"debit_note" boolean default false not null,
	"original_invoice" text,
	"employee" text,
	"fus_record_label" text generated always as ("fus_record_label_transactions_adab4a93"("reference")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_transactions_adab4a93"("reference"), '') || ' ' || coalesce("reference"::text, '') || ' ' || coalesce("kind"::text, ''))) stored,
	"source" text not null,
	"order" uuid not null,
	constraint "transactions__ck__c0940d25" check ("kind" in ('invoice', 'delivery')),
	constraint "transactions__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "transactions__ck__838d5561" check ("status" in ('draft', 'issued', 'void')),
	constraint "transactions__ck__ac227eb5" check (("items" is null or store_json_valid("items", '{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "transactions__ck__3d0f32d0" check (isfinite("issued_on")),
	constraint "transactions__ck__b0edcbda" check (isfinite("due_on")),
	constraint "transactions__ck__80cfa0a0" check ("total" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("total", fus_minor_units("currency")) = "total"),
	constraint "transactions__uq__92ec0b7a" unique nulls not distinct ("source", "erp_id")
);

-- step create:table:packagings (additive)
create table "packagings" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"name" text not null,
	"active" boolean default true not null,
	"source_updated_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_packagings_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_packagings_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, ''))) stored,
	"source" text not null,
	constraint "packagings__ck__dcfa7025" check (isfinite("source_updated_at")),
	constraint "packagings__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:parties (additive)
create table "parties" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"source_number" text,
	"name" text not null,
	"kind" text not null,
	"currency" text not null,
	"active" boolean default true not null,
	"related_party" boolean default false not null,
	"address" text,
	"phone" text,
	"source_updated_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_parties_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_parties_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, '') || ' ' || coalesce("external_code"::text, '') || ' ' || coalesce("source_number"::text, ''))) stored,
	"source" text not null,
	constraint "parties__ck__fda80c6d" check ("kind" in ('customer', 'supplier', 'both')),
	constraint "parties__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "parties__ck__43907b08" check ("phone" ~ '^\+?[0-9][0-9 ()\-.]{2,}$'),
	constraint "parties__ck__dcfa7025" check (isfinite("source_updated_at")),
	constraint "parties__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:contacts (additive)
create table "contacts" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"name" text not null,
	"email" text,
	"phone" text,
	"primary" boolean default false not null,
	"fus_record_label" text generated always as ("fus_record_label_contacts_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_contacts_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, '') || ' ' || coalesce("email"::text, '') || ' ' || coalesce("phone"::text, ''))) stored,
	"party" uuid not null,
	constraint "contacts__ck__88131100" check ("email" ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
	constraint "contacts__ck__43907b08" check ("phone" ~ '^\+?[0-9][0-9 ()\-.]{2,}$')
);

-- step create:table:credit_snapshots (additive)
create table "credit_snapshots" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"currency" text not null,
	"credit_limit" numeric,
	"credit_days" int,
	"credit_used" numeric,
	"credit_hold" boolean default false not null,
	"credit_managed" boolean default true not null,
	"credit_object_present" boolean default false not null,
	"day_control" boolean default false not null,
	"control_mode" text default 'block'::text not null,
	"control_scope" text default 'amount'::text not null,
	"as_of" timestamptz not null,
	"credit_available" numeric generated always as (((("credit_limit")::numeric - ("credit_used")::numeric))::numeric) stored,
	"party" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("external_code"::text, ''))) stored,
	"source" text not null,
	constraint "credit_snapshots__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "credit_snapshots__ck__7490b6c3" check ("credit_limit" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("credit_limit", fus_minor_units("currency")) = "credit_limit"),
	constraint "credit_snapshots__ck__bbbdf384" check ("credit_used" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("credit_used", fus_minor_units("currency")) = "credit_used"),
	constraint "credit_snapshots__ck__b3385d6f" check ("control_mode" in ('disabled', 'off', 'warn', 'password', 'block')),
	constraint "credit_snapshots__ck__a07c6d20" check ("control_scope" in ('none', 'amount', 'term', 'both')),
	constraint "credit_snapshots__ck__225a8ac0" check (isfinite("as_of")),
	constraint "credit_snapshots__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:products (additive)
create table "products" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"source_number" text,
	"name" text not null,
	"spec" text,
	"category" text,
	"producing_area" text,
	"brand_en" text,
	"unit" text,
	"tax_rate" numeric,
	"active" boolean default true not null,
	"source_updated_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_products_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_products_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, '') || ' ' || coalesce("external_code"::text, '') || ' ' || coalesce("source_number"::text, ''))) stored,
	"brand" uuid,
	"source" text not null,
	constraint "products__ck__b8c60a9e" check ("tax_rate" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("tax_rate", 2) = "tax_rate" and "tax_rate" >= 0 and "tax_rate" <= 100),
	constraint "products__ck__dcfa7025" check (isfinite("source_updated_at")),
	constraint "products__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:pricing_floors (additive)
create table "pricing_floors" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"import_revision" int,
	"currency" text not null,
	"group_code" text not null,
	"effective_on" date not null,
	"unit" text not null,
	"floor_price" numeric not null,
	"tax_inclusive" boolean not null,
	"tax_rate" numeric default '0'::numeric not null,
	"floor_net" numeric generated always as ((round(((case when "tax_inclusive" then ((("floor_price")::numeric / nullif(((((1))::numeric + ((("tax_rate")::numeric / nullif(((100))::numeric, 0)))::numeric))::numeric, 0)))::numeric else ("floor_price")::numeric end))::numeric, 8))::numeric) stored,
	"product" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("group_code"::text, '') || ' ' || coalesce("unit"::text, ''))) stored,
	constraint "pricing_floors__ck__739b5b3b" check ("import_revision" >= 0),
	constraint "pricing_floors__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "pricing_floors__ck__5f0daead" check (isfinite("effective_on")),
	constraint "pricing_floors__ck__59fccdc8" check ("floor_price" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("floor_price", 4) = "floor_price"),
	constraint "pricing_floors__ck__b8c60a9e" check ("tax_rate" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("tax_rate", 2) = "tax_rate" and "tax_rate" >= 0 and "tax_rate" <= 100),
	constraint "pricing_floors__uq__efb042c6" unique nulls not distinct ("product", "group_code", "currency", "effective_on"),
	constraint "pricing_floors__ck__a0893beb" check (("import_revision" is null)),
	constraint "pricing_floors__ck__e741ec35" check ((coalesce("floor_price" >= '0'::numeric, false)))
);

-- step create:table:stock_balance_history (additive)
create table "stock_balance_history" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"region_key" text not null,
	"on_date" date not null,
	"closing_on_hand" numeric not null,
	"unit" text,
	"fus_record_label" text generated always as ("fus_record_label_stock_balance_history_7dbd0bca"("on_date", "region_key")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_stock_balance_history_7dbd0bca"("on_date", "region_key"), ''))) stored,
	"source" text not null,
	"product" uuid not null,
	constraint "stock_balance_history__ck__57a86a05" check (isfinite("on_date")),
	constraint "stock_balance_history__ck__ee7c4a78" check ("closing_on_hand" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("closing_on_hand", 3) = "closing_on_hand"),
	constraint "stock_balance_history__uq__bb3e8e1d" unique nulls not distinct ("source", "product", "region_key", "on_date")
);

-- step create:table:stock_snapshots (additive)
create table "stock_snapshots" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"lot_number" text,
	"external_code" text not null,
	"unit" text,
	"on_hand" numeric not null,
	"as_of" timestamptz not null,
	"received_on" date,
	"arrived_on" date,
	"shipped_on" date,
	"product" uuid not null,
	"warehouse" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("lot_number"::text, '') || ' ' || coalesce("external_code"::text, ''))) stored,
	"source" text not null,
	constraint "stock_snapshots__ck__2deaea50" check ("on_hand" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("on_hand", 3) = "on_hand"),
	constraint "stock_snapshots__ck__225a8ac0" check (isfinite("as_of")),
	constraint "stock_snapshots__ck__c88b8d10" check (isfinite("received_on")),
	constraint "stock_snapshots__ck__7ecf28e6" check (isfinite("arrived_on")),
	constraint "stock_snapshots__ck__1de04721" check (isfinite("shipped_on")),
	constraint "stock_snapshots__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:settlements (additive)
create table "settlements" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"code" text not null,
	"name" text not null,
	"active" boolean default true not null,
	"archived" boolean default false not null,
	"source_updated_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_settlements_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_settlements_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, '') || ' ' || coalesce("code"::text, ''))) stored,
	"source" text not null,
	constraint "settlements__ck__dcfa7025" check (isfinite("source_updated_at")),
	constraint "settlements__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:source_lot_costs (additive)
create table "source_lot_costs" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"observed_at" timestamptz not null,
	"currency" text not null,
	"entries" jsonb not null,
	"source" text not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	constraint "source_lot_costs__ck__50d89d25" check (isfinite("observed_at")),
	constraint "source_lot_costs__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "source_lot_costs__ck__30de9b00" check (("entries" is null or store_json_valid("entries", '{"kind":"json","shape":{"fields":{"lot_number":{"kind":"text"},"product_code":{"kind":"text"},"received_on":{"kind":"date"},"received_qty":{"kind":"text"},"unit":{"kind":"text"},"unit_cost":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "source_lot_costs__uq__9de6968c" unique ("source")
);

-- step create:table:source_purchase_orders (additive)
create table "source_purchase_orders" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"period" text not null,
	"currency" text not null,
	"observed_at" timestamptz not null,
	"entries" jsonb not null,
	"expense_notice" jsonb,
	"source" text not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	constraint "source_purchase_orders__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "source_purchase_orders__ck__50d89d25" check (isfinite("observed_at")),
	constraint "source_purchase_orders__ck__f270ef0b" check (("entries" is null or store_json_valid("entries", '{"kind":"json","shape":{"fields":{"amount":{"kind":"text","optional":true},"amount_base":{"kind":"text","optional":true},"currency":{"kind":"text","optional":true},"due_on":{"kind":"date","optional":true},"duty":{"kind":"text","optional":true},"entry_id":{"kind":"text"},"exchange_rate":{"kind":"text","optional":true},"invoice_amount":{"kind":"text","optional":true},"invoice_numbers":{"kind":"text","optional":true},"invoiced_on":{"kind":"date","optional":true},"invoiced_qty":{"kind":"text","optional":true},"last_received_on":{"kind":"date","optional":true},"net_amount":{"kind":"text","optional":true},"note":{"kind":"text","optional":true},"order_id":{"kind":"text"},"order_number":{"kind":"text"},"ordered_on":{"kind":"date"},"paid_amount":{"kind":"text","optional":true},"paid_on":{"kind":"date","optional":true},"payment_status":{"kind":"enum","optional":true,"values":["uninvoiced","unpaid","partial","paid"]},"product_category":{"kind":"text","optional":true},"product_spec":{"kind":"text","optional":true},"quantity":{"kind":"text"},"received_qty":{"kind":"text"},"settlement":{"kind":"text","optional":true},"supplier_id":{"kind":"text","optional":true},"supplier_name":{"kind":"text","optional":true},"tax_paid_on":{"kind":"date","optional":true},"unit":{"kind":"text","optional":true},"unit_price":{"kind":"text","optional":true},"vat_amount":{"kind":"text","optional":true}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "source_purchase_orders__ck__b44a1c53" check (("expense_notice" is null or store_json_valid("expense_notice", '{"kind":"json","optional":true,"shape":{"fields":{"before_start_amount":{"kind":"text"},"before_start_rows":{"kind":"int"},"unattached_amount":{"kind":"text"},"unattached_rows":{"kind":"int"}},"kind":"object"}}'::jsonb) is true)),
	constraint "source_purchase_orders__uq__a15eca0b" unique nulls not distinct ("source", "period")
);

-- step create:table:source_stock_commitments (additive)
create table "source_stock_commitments" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"observed_at" timestamptz not null,
	"entries" jsonb not null,
	"summary_entries" jsonb,
	"source" text not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	constraint "source_stock_commitments__ck__50d89d25" check (isfinite("observed_at")),
	constraint "source_stock_commitments__ck__b8756178" check (("entries" is null or store_json_valid("entries", '{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"delivery_on":{"kind":"date","optional":true},"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "source_stock_commitments__ck__813606f5" check (("summary_entries" is null or store_json_valid("summary_entries", '{"kind":"json","optional":true,"shape":{"fields":{"delivery_on":{"kind":"date","optional":true},"direction":{"kind":"enum","values":["out","in"]},"order_count":{"kind":"int"},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "source_stock_commitments__uq__9de6968c" unique ("source")
);

-- step create:table:trade_lines (additive)
create table "trade_lines" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"direction" text not null,
	"kind" text not null,
	"reference" text not null,
	"dated_on" date not null,
	"order_line" text,
	"lot_number" text,
	"unit" text not null,
	"quantity" numeric not null,
	"currency" text not null,
	"net" numeric,
	"tax" numeric,
	"cost_currency" text,
	"cost" numeric,
	"margin" numeric,
	"fus_record_label" text generated always as ("fus_record_label_trade_lines_adab4a93"("reference")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_trade_lines_adab4a93"("reference"), '') || ' ' || coalesce("reference"::text, '') || ' ' || coalesce("lot_number"::text, ''))) stored,
	"source" text not null,
	"order" uuid,
	"party" uuid,
	"product" uuid,
	constraint "trade_lines__ck__107d7293" check ("direction" in ('sales', 'purchasing')),
	constraint "trade_lines__ck__adc62177" check ("kind" in ('delivery', 'invoice')),
	constraint "trade_lines__ck__0e70e78c" check (isfinite("dated_on")),
	constraint "trade_lines__ck__fd9e3d00" check ("quantity" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("quantity", 3) = "quantity"),
	constraint "trade_lines__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "trade_lines__ck__4555d747" check ("net" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("net", fus_minor_units("currency")) = "net"),
	constraint "trade_lines__ck__dacd0b8f" check ("tax" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("tax", fus_minor_units("currency")) = "tax"),
	constraint "trade_lines__ck__3f70d4c1" check ("cost_currency" ~ '^[A-Z]{3}$'),
	constraint "trade_lines__ck__37b6476b" check ("cost" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("cost", fus_minor_units("cost_currency")) = "cost"),
	constraint "trade_lines__ck__06cb2e2d" check ("margin" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("margin", fus_minor_units("cost_currency")) = "margin"),
	constraint "trade_lines__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:user_profiles (additive)
create table "user_profiles" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"kingdee_employee_id" text,
	"kingdee_department_id" text,
	"kingdee_biller_id" text,
	"notes" text,
	"user_id" text not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", '') || ' ' || coalesce("kingdee_employee_id"::text, ''))) stored,
	constraint "user_profiles__uq__87831656" unique ("user_id") deferrable initially immediate
);

-- step create:table:brand_assignments (additive)
create table "brand_assignments" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"brand" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	"profile" uuid not null,
	constraint "brand_assignments__uq__1d25fcc3" unique nulls not distinct ("profile", "brand") deferrable initially immediate
);

-- step create:table:warehouses (additive)
create table "warehouses" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"source_number" text,
	"name" text not null,
	"address" text,
	"address_override" text,
	"group_code" text,
	"group_name" text,
	"active" boolean default true not null,
	"source_updated_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_warehouses_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_warehouses_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, '') || ' ' || coalesce("external_code"::text, '') || ' ' || coalesce("group_code"::text, '') || ' ' || coalesce("group_name"::text, ''))) stored,
	"source" text not null,
	constraint "warehouses__ck__dcfa7025" check (isfinite("source_updated_at")),
	constraint "warehouses__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:engine:fus_history (additive)
create table if not exists fus_history (collection text not null, record uuid not null, revision int not null, at timestamptz not null default now(), actor text, op text not null check (op in ('create', 'update', 'delete')), cause text not null check (cause in ('direct', 'cascade', 'derived', 'seed', 'erased', 'restored')), changes jsonb not null default '{}', restored_from int check ((cause = 'restored') = (restored_from is not null)), request uuid, operation text, meta jsonb not null default '{}'::jsonb);
create index if not exists fus_history__operation on fus_history(operation) where operation is not null;
create index if not exists fus_history__record on fus_history (collection, record, revision);

-- step create:engine:fus_history_schemas (additive)
create table if not exists fus_history_schema (
		id uuid primary key default gen_random_uuid(), lineage uuid not null,
		model text not null, definition jsonb not null, fields jsonb not null,
		created_at timestamptz not null default clock_timestamp()
	);
create index if not exists fus_history_schema__lineage on fus_history_schema(lineage);
create table if not exists fus_history_current (
		model text primary key, schema uuid not null references fus_history_schema(id), active boolean not null default true
	);
create index if not exists fus_history__schema_record on fus_history(record,revision);

-- step create:engine:fus_approvals (additive)
create table if not exists fus_approvals (id uuid primary key, state text not null check (state in ('Pending', 'ChangesRequested', 'Approved', 'Rejected', 'Superseded', 'Withdrawn')), step int not null, collection text not null, record text not null, action text not null, requestor text not null, requestor_user text, route jsonb not null, records jsonb not null, log jsonb not null default '[]', at timestamptz not null, closed_at timestamptz, seq bigint generated always as identity);
create index if not exists fus_approvals__open on fus_approvals (state) where state in ('Pending', 'ChangesRequested');
create table if not exists fus_approval_effect (
			request uuid not null references fus_approvals(id) on delete cascade,
			operation text not null, automation text not null, input jsonb not null,
			due_at timestamptz not null, actor text not null, starter jsonb not null, depth int not null,
			state text not null check (state in ('queued','failed')), error jsonb, finished_at timestamptz,
			primary key (request, operation, automation));

-- step create:history:schema:approval_request (additive)
select fus_history_register('approval_request','{"fields":{"action":{"kind":"enum","values":["create","update","delete"]},"approver_teams":{"kind":"json","shape":{"kind":"text","many":true}},"approver_users":{"kind":"json","shape":{"kind":"text","many":true}},"closed_at":{"kind":"instant","optional":true},"closed_by":{"kind":"text","optional":true},"created_at":{"kind":"instant"},"model":{"kind":"text","was":"collection_name"},"record":{"kind":"text","was":"record_id"},"requester":{"kind":"text"},"revision":{"default":1,"kind":"int"},"status":{"kind":"enum","values":["Pending","ChangesRequested","Approved","Rejected","Superseded","Withdrawn"]},"step":{"kind":"int"},"step_names":{"kind":"json","shape":{"kind":"text","many":true}},"steps":{"kind":"int"},"superseder_teams":{"kind":"json","shape":{"kind":"text","many":true}}},"key":"uuid","search":{"text":["model"]},"unique":[{"fields":["model","record"],"name":"one_pending_request","where":{"status":{"eq":"Pending"}}}]}'::jsonb);

-- step create:history:schema:sys_api_key (additive)
select fus_history_register('sys_api_key','{"fields":{"created_at":{"default":{"var":"now"},"kind":"instant"},"created_by":{"kind":"ref","optional":true,"to":"sys_user"},"hash":{"kind":"text"},"last_used_at":{"kind":"instant","optional":true},"name":{"kind":"text"},"prefix":{"kind":"text"},"revision":{"default":1,"kind":"int"},"revoked_at":{"kind":"instant","optional":true},"team":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_team"}},"key":"text","record_label":"record.name","unique":[{"fields":["prefix"],"name":"prefix"}]}'::jsonb);

-- step create:history:schema:sys_conversation (additive)
select fus_history_register('sys_conversation','{"fields":{"archived_at":{"kind":"instant","optional":true},"created_at":{"default":{"var":"now"},"kind":"instant"},"envoy":{"kind":"text","optional":true},"inputs":{"default":[],"kind":"json"},"integration":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_integration"},"kind":{"kind":"enum","optional":true,"values":["dm","group","email","task"]},"lease_turn":{"kind":"text","optional":true},"lease_until":{"kind":"instant","optional":true},"model":{"default":"default","kind":"text"},"outputs":{"default":[],"kind":"json"},"owner":{"kind":"text","optional":true},"parent":{"kind":"text","optional":true},"participants":{"kind":"json","optional":true},"plan":{"kind":"json","optional":true},"restart_at":{"kind":"text","optional":true},"restart_from":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"run":{"kind":"text","optional":true},"status":{"default":"idle","kind":"enum","values":["idle","running","stopped"]},"thread":{"kind":"text","optional":true},"title":{"kind":"text","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"indexes":[{"on":["owner","updated_at","id"],"where":{"archived_at":{"is_null":true},"envoy":{"is_null":true},"integration":{"is_null":true},"parent":{"is_null":true},"run":{"is_null":true}}},{"on":["parent"],"where":{"status":{"eq":"running"}}}],"key":"text","record_label":"record.title"}'::jsonb);

-- step create:history:schema:sys_envoy (additive)
select fus_history_register('sys_envoy','{"check":{"triage_coherence":{"or":[{"triage":{"eq":true}},{"triage_scope":{"eq":"all"}}]}},"fields":{"active":{"default":true,"kind":"bool"},"audience":{"default":"private","kind":"enum","values":["private","public"]},"created_at":{"default":{"var":"now"},"kind":"instant"},"delegation":{"default":"disabled","kind":"enum","values":["enabled","disabled"]},"dm":{"default":"union","kind":"enum","values":["union","envoy"]},"group_messages":{"default":"mention_or_reply","kind":"enum","values":["disabled","mention_or_reply","all"]},"name":{"kind":"text"},"policies":{"default":[],"format":"policy","kind":"text","many":true},"revision":{"default":1,"kind":"int"},"task":{"default":"","format":"markdown","kind":"text"},"triage":{"default":false,"kind":"bool"},"triage_scope":{"default":"all","hidden":true,"kind":"enum","values":["dm","group","all"]}},"key":"uuid","record_label":"record.name"}'::jsonb);

-- step create:history:schema:sys_envoy_channel (additive)
select fus_history_register('sys_envoy_channel','{"fields":{"active":{"default":true,"kind":"bool"},"envoy":{"kind":"ref","on_delete":"cascade","to":"sys_envoy"},"group_messages":{"kind":"enum","optional":true,"values":["disabled","mention_or_reply","all"]},"integration":{"kind":"ref","on_delete":"cascade","to":"sys_integration"},"revision":{"default":1,"kind":"int"},"scope":{"kind":"json","optional":true}},"key":"uuid","record_label":"record.id","unique":[{"fields":["envoy","integration"],"name":"one_per_envoy_channel"}]}'::jsonb);

-- step create:history:schema:sys_file (additive)
select fus_history_register('sys_file','{"fields":{"created_at":{"kind":"instant"},"created_by":{"kind":"text","optional":true},"field":{"kind":"text"},"key":{"kind":"text"},"mime":{"kind":"text"},"name":{"kind":"text"},"revision":{"default":1,"kind":"int"},"sha256":{"kind":"text"},"size":{"kind":"int"},"updated_at":{"kind":"instant","optional":true},"updated_by":{"kind":"text","optional":true}},"key":"text","record_label":"record.name"}'::jsonb);

-- step create:history:schema:sys_integration (additive)
select fus_history_register('sys_integration','{"computed":{"state":{"expr":{"when":[{"field":"active"},{"coalesce":[{"json_text":[{"field":"status"},"state"]},"unpaired"]},"paused"]},"kind":"enum","values":["connected","error","unpaired","paused"]}},"fields":{"active":{"default":true,"kind":"bool"},"classifier":{"kind":"json","optional":true},"configuration":{"default":{},"kind":"json"},"epoch":{"kind":"text","optional":true},"import_start":{"kind":"json","optional":true},"integration":{"kind":"text"},"listen":{"kind":"json","optional":true},"name":{"kind":"text"},"notifies":{"default":false,"kind":"bool"},"owner":{"kind":"ref","optional":true,"to":"sys_user"},"revision":{"default":1,"kind":"int"},"status":{"kind":"json","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"key":"text","record_label":"record.name","unique":[{"fields":["owner","integration"],"name":"one_per_member","where":{"integration":{"ne":"personal_mcp"},"owner":{"is_null":false}}}]}'::jsonb);

-- step create:history:schema:sys_invitation (additive)
select fus_history_register('sys_invitation','{"check":{"addressed":{"or":[{"email":{"is_null":false}},{"phone":{"is_null":false}}]},"exclusive_outcome":{"or":[{"accepted_at":{"is_null":true}},{"revoked_at":{"is_null":true}}]}},"fields":{"accepted_at":{"kind":"instant","optional":true},"email":{"kind":"text","optional":true},"expires_at":{"kind":"instant"},"external":{"default":false,"kind":"bool"},"invited_by":{"kind":"ref","optional":true,"to":"sys_user"},"party":{"kind":"json","optional":true},"phone":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"revoked_at":{"kind":"instant","optional":true},"team":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_team"}},"indexes":[{"on":[{"lower":"email"}]},{"on":["phone"]}],"key":"text","record_label":"record.email"}'::jsonb);

-- step create:history:schema:sys_memory (additive)
select fus_history_register('sys_memory','{"check":{"replaced":{"or":[{"superseded_by":{"is_null":true}},{"status":{"eq":"superseded"}}]}},"fields":{"concepts":{"default":[],"kind":"text","many":true},"created_at":{"default":{"var":"now"},"kind":"instant"},"owner":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_user"},"reviewed":{"kind":"int","optional":true},"revision":{"default":1,"kind":"int"},"saved_by":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_user"},"status":{"default":"current","kind":"enum","values":["current","superseded","obsolete"]},"superseded_by":{"kind":"text","optional":true},"text":{"kind":"text","max":2000},"title":{"kind":"text","max":120},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"indexes":[{"on":["owner","updated_at"]},{"on":["owner","created_at"]}],"key":"uuid","record_label":"record.title","search":{"semantic":{"dim":1536,"fields":["title","text"],"model":"default"},"text":["text","concepts"]},"unique":[{"fields":["owner","title"],"name":"title"}]}'::jsonb);

-- step create:history:schema:sys_team (additive)
select fus_history_register('sys_team','{"fields":{"created_at":{"default":{"var":"now"},"kind":"instant"},"name":{"kind":"text"},"parent":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_team"},"policies":{"default":[],"format":"policy","kind":"text","many":true},"revision":{"default":1,"kind":"int"}},"key":"text","record_label":"record.name"}'::jsonb);

-- step create:history:schema:sys_user (additive)
select fus_history_register('sys_user','{"check":{"admin_staff":{"or":[{"admin":{"eq":false}},{"kind":{"eq":"staff"}}]}},"computed":{"party_id":{"expr":{"json_text":[{"field":"party"},"id"]},"kind":"text"},"phone_key":{"expr":{"regex_replace":[{"field":"phone"},"\\D",""]},"kind":"text"}},"fields":{"active":{"default":true,"kind":"bool"},"admin":{"default":false,"kind":"bool"},"created_at":{"default":{"var":"now"},"kind":"instant"},"discord":{"kind":"text","optional":true},"email":{"format":"email","kind":"text","optional":true},"kind":{"default":"staff","kind":"enum","values":["staff","external","anonymous"]},"last_seen":{"kind":"instant","optional":true},"name":{"kind":"text"},"party":{"kind":"json","optional":true},"phone":{"kind":"text","optional":true},"preferences":{"default":{},"kind":"json","shape":{"fields":{"appearance":{"kind":"enum","optional":true,"values":["light","dark","system"]},"locale":{"kind":"text","max":35,"optional":true},"sounds":{"kind":"bool","optional":true}},"kind":"object"}},"revision":{"default":1,"kind":"int"},"signup":{"default":false,"kind":"bool"},"slack":{"kind":"text","optional":true},"team":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_team"},"telegram":{"kind":"text","optional":true},"time_zone":{"format":"zone","kind":"text","optional":true}},"indexes":[{"on":[{"lower":"email"}],"unique":true},{"on":["phone_key"],"unique":true}],"key":"text","record_label":"record.name","search":{"text":["name","email"]}}'::jsonb);

-- step create:history:schema:sys_workspace (additive)
select fus_history_register('sys_workspace','{"check":{"singleton":{"id":{"eq":"00000000-0000-0000-0000-000000000001"}}},"fields":{"name":{"kind":"text","max":120,"optional":true},"revision":{"default":1,"kind":"int"}},"key":"text","record_label":"record.name"}'::jsonb);

-- step create:history:schema:account_entries (additive)
select fus_history_register('account_entries','{"audit":true,"fields":{"audited":{"default":true,"kind":"bool"},"currency":{"kind":"currency"},"dated_on":{"kind":"date"},"delivered_on":{"kind":"date","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"due_on":{"kind":"date","optional":true},"external_code":{"hidden":true,"kind":"text"},"kind":{"kind":"enum","values":["invoice","expense","receipt","payment","accrual"]},"offsets":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"against":{"kind":"text"},"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"party":{"kind":"ref","optional":true,"to":"parties"},"reference":{"kind":"text"},"remaining":{"currency":"currency","kind":"money"},"reverses":{"hidden":true,"kind":"text","optional":true},"settled_on":{"kind":"date","optional":true},"settlement":{"kind":"ref","optional":true,"to":"settlements"},"settlements":{"hidden":true,"kind":"json","shape":{"fields":{"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"staff_name":{"kind":"text","optional":true},"standalone":{"default":false,"hidden":true,"kind":"bool"}},"indexes":[{"on":["direction","remaining"]},{"on":["direction","settled_on"]},{"on":["party"]},{"on":["order"]}],"record_label":"record.reference","search":{"text":["reference"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:brands (additive)
select fus_history_register('brands','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"external_code":{"kind":"text"},"name":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text"},"source_updated_at":{"kind":"instant"}},"record_label":"record.name","search":{"text":["name","source_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"source_code"}]}'::jsonb);

-- step create:history:schema:check_alerts (additive)
select fus_history_register('check_alerts','{"audit":true,"fields":{"check":{"kind":"enum","values":["short","reserved_short","old_stock","old_money","unprepaid"]},"stage":{"kind":"text"},"subject":{"kind":"text"}},"record_label":"record.check + '' · '' + record.subject","unique":[{"fields":["check","subject"],"import_key":true,"name":"one_per_subject"}]}'::jsonb);

-- step create:history:schema:commercial_settings (additive)
select fus_history_register('commercial_settings','{"audit":true,"fields":{"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"delivery_order_days":{"default":3,"kind":"int","max":60,"min":0},"financing_interest_rate_pct":{"default":"12.00","kind":"decimal","max":100,"min":0,"scale":2},"floor_rule":{"default":"warn","kind":"enum","values":["warn","approve","refuse"]},"old_stock_days":{"default":[90,180],"kind":"int","many":true},"overdue_days":{"default":[0,30,60,90],"kind":"int","many":true},"prepayment_days":{"default":3,"kind":"int","max":60,"min":0},"product_hidden_when":{"default":"months_since_last_order >= 12 && months_since_added >= 12","kind":"text"},"product_new_when":{"default":"months_since_added < 1","kind":"text"},"remind_days":{"default":14,"kind":"int","max":60,"min":2},"reservation_release_days":{"default":1,"kind":"int","max":30,"min":0,"optional":true},"stock_fresh_minutes":{"default":30,"kind":"int","min":1},"unfulfilled_po_days":{"default":3,"kind":"int","max":60,"min":0},"unfulfilled_so_days":{"default":3,"kind":"int","max":60,"min":0},"validity_months":{"default":3,"kind":"int","max":24,"min":1}},"record_label":"''Commercial settings''","unique":[{"fields":["code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:commission_rules (additive)
select fus_history_register('commission_rules','{"audit":true,"check":{"fixed_rate_nonnegative":{"fixed_rate":{"gte":"0"}}},"fields":{"active":{"default":true,"kind":"bool"},"amount_expression":{"default":"basis_quantity * (rule.fixed_rate + max(spread, 0) * rule.spread_pct / 100)","format":"cel","kind":"text"},"basis_unit":{"kind":"text","optional":true},"code":{"default":"default","hidden":true,"kind":"enum","values":["default"]},"currency":{"kind":"currency"},"effective_on":{"kind":"date"},"effective_until":{"kind":"date","optional":true},"eligibility_expression":{"default":"true","format":"cel","kind":"text"},"fixed_rate":{"currency":"currency","default":"0","kind":"money","scale":4},"paid_by":{"default":"payment_terms","kind":"enum","values":["payment_terms","thirty_days"]},"parameters":{"kind":"json","optional":true,"shape":{"fields":{"name":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true}},"spread_pct":{"default":"0","kind":"decimal","max":100,"min":0,"scale":2}},"record_label":"string(record.currency) + '' · '' + string(record.effective_on) + (record.effective_until != null ? '' – '' + string(record.effective_until) : '''')","search":{"text":["basis_unit"]},"unique":[{"fields":["code","currency","effective_on"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:document_templates (additive)
select fus_history_register('document_templates','{"audit":true,"fields":{"body":{"default":"{agreement}","kind":"text"},"contract_stamp":{"accept":["image/png"],"kind":"file","max":"512KiB","optional":true},"kind":{"kind":"enum","values":["quotation","sales_contract","purchase_contract"]},"letterhead":{"accept":["image/png"],"kind":"file","max":"512KiB","optional":true},"locale":{"kind":"enum","values":["en","zh"]},"print_layout":{"accept":["text/html"],"kind":"file","max":"3MiB","optional":true},"status":{"initial":"draft","kind":"state","states":{"draft":{"to":["published"]},"published":{}}},"title":{"kind":"text"},"version":{"kind":"text"}},"locks":{"published":{"where":{"status":{"eq":"published"}}}},"record_label":"record.title","search":{"text":["title"]}}'::jsonb);

-- step create:history:schema:selling_limits (additive)
select fus_history_register('selling_limits','{"audit":true,"fields":{"daily_quantity":{"kind":"decimal","min":0,"scale":3},"team":{"kind":"ref","on_delete":"cascade","to":"sys_team"}},"record_label":"record.team.name","unique":[{"fields":["team"],"name":"one_a_team"}]}'::jsonb);

-- step create:history:schema:commission_closings (additive)
select fus_history_register('commission_closings','{"audit":true,"fields":{"run":{"inverse":"closings","kind":"ref","to":"commission_runs"}},"record_label":"record.run.number","unique":[{"fields":["run"],"name":"closed_once"}]}'::jsonb);

-- step create:history:schema:commission_runs (additive)
select fus_history_register('commission_runs','{"audit":true,"fields":{"kind":{"default":"monthly","kind":"enum","values":["monthly","off_cycle"]},"note":{"kind":"text","optional":true},"number":{"kind":"seq","pattern":"CR-{yyyy}-{0000}"},"period":{"kind":"date","precision":"month"},"prepared_at":{"kind":"instant"},"prepared_by":{"kind":"ref","optional":true,"to":"sys_user"},"status":{"initial":"preparing","kind":"state","states":{"closed":{"to":[]},"draft":{"to":["preparing","closed"]},"preparing":{"to":["draft"]}}}},"locks":{"closed_run":{"where":{"status":{"eq":"closed"}}}},"record_label":"record.number","unique":[{"fields":["period"],"name":"one_run_a_month","where":{"kind":{"eq":"monthly"}}}]}'::jsonb);

-- step create:history:schema:commission_overrides (additive)
select fus_history_register('commission_overrides','{"audit":true,"check":{"an_amount":{"amount":{"ne":"0"}}},"fields":{"amount":{"currency":"currency","kind":"money"},"currency":{"kind":"currency"},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"owner":{"kind":"ref","to":"sys_user"},"period":{"kind":"date","precision":"month"},"reason":{"kind":"text"}},"indexes":[{"on":["period"]}],"record_label":"record.reason"}'::jsonb);

-- step create:history:schema:commission_statements (additive)
select fus_history_register('commission_statements','{"audit":true,"check":{"pays_or_carries":{"amount":{"gte":"0"},"carried_out":{"lte":"0"}}},"fields":{"adjustments":{"currency":"currency","default":"0","kind":"money"},"amount":{"currency":"currency","default":"0","kind":"money"},"carried_in":{"currency":"currency","default":"0","kind":"money"},"carried_out":{"currency":"currency","default":"0","kind":"money"},"currency":{"kind":"currency"},"earned":{"currency":"currency","default":"0","kind":"money"},"invoices":{"default":0,"kind":"int","min":0},"owner":{"kind":"ref","to":"sys_user"},"run":{"inverse":"statements","kind":"ref","owned":true,"to":"commission_runs"},"to_recover":{"currency":"currency","default":"0","kind":"money"},"unresolved":{"default":0,"kind":"int","min":0}},"indexes":[{"on":["owner","currency"]}],"record_label":"record.owner.name","unique":[{"fields":["run","owner","currency"],"name":"one_statement_a_run"}]}'::jsonb);

-- step create:history:schema:commission_lines (additive)
select fus_history_register('commission_lines','{"audit":true,"check":{"unresolved_has_no_amount":{"or":[{"amount":{"is_null":true},"status":{"eq":"unresolved"}},{"amount":{"is_null":false},"status":{"ne":"unresolved"}}]}},"fields":{"amount":{"currency":"currency","kind":"money","optional":true},"basis_unit":{"kind":"text","optional":true},"currency":{"kind":"currency"},"days_to_pay":{"kind":"int","optional":true},"due_on":{"kind":"date","optional":true},"floor_net":{"kind":"decimal","optional":true,"scale":8},"invoiced_on":{"kind":"date","optional":true},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"paid_before":{"currency":"currency","kind":"money","optional":true},"period":{"kind":"date","precision":"month"},"product":{"kind":"text","optional":true},"quantity":{"kind":"decimal","optional":true,"scale":3},"reason":{"kind":"enum","optional":true,"values":["paid_late","no_rule_gap","not_eligible","owner_unverified","rule_missing","floor_missing","unit_mismatch","expression_error","due_missing","receipt_unmatched"]},"receipt":{"kind":"text","optional":true},"received":{"currency":"currency","kind":"money","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"spread":{"kind":"decimal","optional":true,"scale":8},"statement":{"inverse":"lines","kind":"ref","owned":true,"to":"commission_statements"},"status":{"kind":"enum","values":["earned","ineligible","unresolved","adjustment"]},"subject":{"hidden":true,"kind":"text"},"unit":{"kind":"text","optional":true}},"indexes":[{"on":["period","subject"]}],"record_label":"record.reference"}'::jsonb);

-- step create:history:schema:credit_controls (additive)
select fus_history_register('credit_controls','{"audit":true,"fields":{"control_scope":{"default":"none","kind":"enum","values":["none","amount","term","both"]},"customer_targeted":{"default":false,"kind":"bool"},"enforcement":{"default":"disabled","kind":"enum","values":["disabled","off","warn","password","block"]},"external_code":{"hidden":true,"kind":"text"},"observed_at":{"kind":"instant"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:credit_releases (additive)
select fus_history_register('credit_releases','{"audit":true,"computed":{"status":{"expr":{"when":[{"and":[{"eq":[{"field":"source_status"},"blocked"]},{"eq":[{"field":"approval_status"},"approved"]}]},"approved",{"field":"source_status"}]},"kind":"text"}},"fields":{"approval_status":{"default":"none","kind":"enum","values":["none","approved"]},"approved_fids":{"kind":"text","many":true,"optional":true},"approved_hashes":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"fid":{"kind":"text"},"hash":{"kind":"text"}},"kind":"object","many":true}},"audit_asked_at":{"kind":"instant","optional":true},"bill_numbers":{"default":"","kind":"text"},"block_reasons":{"kind":"enum","many":true,"optional":true,"values":["over_limit","overdue"]},"currency":{"kind":"currency"},"deliveries":{"default":[],"kind":"json","shape":{"fields":{"bill_number":{"kind":"text"},"bill_on":{"kind":"text","optional":true},"block_reasons":{"kind":"enum","many":true,"values":["over_limit","overdue"]},"content_hash":{"kind":"text"},"delivery":{"kind":"text","optional":true},"fid":{"kind":"text"},"order":{"kind":"text","optional":true},"order_number":{"kind":"text","optional":true},"released_at":{"kind":"text","optional":true},"released_by":{"kind":"text","optional":true},"status":{"kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]}},"kind":"object","many":true}},"delivery_amounts":{"default":[],"kind":"json","shape":{"fields":{"amount":{"kind":"text"},"fid":{"kind":"text"}},"kind":"object","many":true}},"delivery_count":{"default":0,"kind":"int"},"external_code":{"hidden":true,"kind":"text"},"observed_at":{"kind":"instant"},"party":{"kind":"ref","to":"parties"},"raise_from":{"currency":"currency","kind":"money","optional":true},"raise_to":{"currency":"currency","kind":"money","optional":true},"reason":{"kind":"text","optional":true},"released_at":{"kind":"instant","optional":true},"released_by":{"kind":"text","optional":true},"route":{"kind":"enum","optional":true,"values":["one_time","permanent"]},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_status":{"default":"blocked","kind":"enum","values":["blocked","released","cleared","withdrawn","bypassed"]},"total_amount":{"currency":"currency","kind":"money","optional":true}},"locks":{"applied_release":{"where":{"source_status":{"in":["released","bypassed"]}}}},"record_label":"record.party.name + (record.bill_numbers != '''' ? '' · '' + record.bill_numbers : '''')","search":{"text":["bill_numbers","released_by","party"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"},{"fields":["source","party"],"name":"one_open_per_party","where":{"source_status":{"eq":"blocked"}}}]}'::jsonb);

-- step create:history:schema:credit_release_orders (additive)
select fus_history_register('credit_release_orders','{"audit":true,"fields":{"order":{"inverse":"credit_release_links","kind":"ref","on_delete":"cascade","to":"orders"},"release":{"inverse":"order_links","kind":"ref","on_delete":"cascade","to":"credit_releases"}},"record_label":"record.order.number","unique":[{"fields":["release","order"],"name":"release_order_unique"}]}'::jsonb);

-- step create:history:schema:kingdee_directories (additive)
select fus_history_register('kingdee_directories','{"audit":true,"fields":{"account_id":{"kind":"text"},"account_name":{"kind":"text"},"currencies":{"kind":"json","shape":{"fields":{"code":{"kind":"text"},"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}},"employees":{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"source":{"kind":"ref","on_delete":"cascade","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"terms":{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}},"users":{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}}},"record_label":"record.account_name","unique":[{"fields":["source"],"name":"per_source"}]}'::jsonb);

-- step create:history:schema:logistics_carriers (additive)
select fus_history_register('logistics_carriers','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"name":{"kind":"text"},"notes":{"kind":"text","optional":true}},"record_label":"record.name","search":{"text":["name"]},"unique":[{"fields":["name"],"import_key":true,"name":"unique_name"}]}'::jsonb);

-- step create:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"},"unaudited":{"expr":{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"draft"]},"kind":"bool"},"voided":{"expr":{"or":[{"field":"archived"},{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]}]},"kind":"bool"}},"fields":{"acceptance_discount_fee":{"kind":"decimal","min":0,"optional":true,"scale":2},"archived":{"default":false,"kind":"bool"},"contact":{"kind":"ref","optional":true,"to":"contacts"},"contract_remarks":{"kind":"text","optional":true},"currency":{"kind":"currency"},"customer_po_files":{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","many":true,"max":"20MiB","optional":true},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"estimated_delivery_date":{"kind":"date","optional":true},"estimated_fx_rate":{"kind":"decimal","min":0,"optional":true,"scale":6},"internal_memo":{"kind":"text","optional":true},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"kingdee_action":{"hidden":true,"kind":"enum","optional":true,"values":["void","close"]},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_carrier":{"kind":"ref","optional":true,"to":"logistics_carriers","where":{"active":{"eq":true}}},"logistics_fee":{"kind":"decimal","min":0,"optional":true,"scale":2},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"order_source":{"kind":"enum","optional":true,"values":["sales_contract","customer_po"]},"ordered_on":{"default":{"var":"today"},"kind":"date"},"other_freight":{"kind":"decimal","min":0,"optional":true,"scale":2},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"owner_name":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"party_order_no":{"kind":"text","max":100,"optional":true},"payment_method":{"kind":"enum","optional":true,"values":["wire_transfer","acceptance","wire_and_acceptance","wire_or_acceptance"]},"payment_terms":{"kind":"ref","optional":true,"to":"settlements"},"payment_time":{"kind":"date","optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["direction","active","ordered_on","number"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:activities (additive)
select fus_history_register('activities','{"audit":true,"fields":{"done":{"default":false,"kind":"bool"},"due_on":{"default":{"var":"today"},"kind":"date"},"kind":{"default":"task","kind":"enum","values":["task","call","meeting","note"]},"notes":{"kind":"text","optional":true},"order":{"inverse":"activities","kind":"ref","to":"orders"},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"title":{"kind":"text"}},"record_label":"record.title","search":{"text":["title","kind"]}}'::jsonb);

-- step create:history:schema:order_amendments (additive)
select fus_history_register('order_amendments','{"audit":true,"fields":{"after_value":{"kind":"text","optional":true},"before_value":{"kind":"text","optional":true},"change_type":{"kind":"enum","values":["add","edit","delete"]},"changed_by":{"kind":"text","optional":true},"changed_on":{"kind":"date"},"commercial":{"default":false,"kind":"bool"},"external_code":{"hidden":true,"kind":"text"},"field_name":{"kind":"text"},"line_no":{"kind":"text","optional":true},"order":{"inverse":"amendments","kind":"ref","to":"orders"},"product":{"kind":"ref","optional":true,"to":"products"},"reason":{"kind":"text","optional":true},"scope":{"kind":"enum","values":["header","line"]},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"},"version":{"kind":"text"}},"indexes":[{"on":["order","changed_on"]}],"record_label":"record.field_name","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:order_files (additive)
select fus_history_register('order_files','{"audit":true,"fields":{"file":{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","max":"20MiB"},"order":{"inverse":"filed_documents","kind":"ref","to":"orders"},"title":{"kind":"text"}},"record_label":"record.title"}'::jsonb);

-- step create:history:schema:order_groups (additive)
select fus_history_register('order_groups','{"audit":true,"fields":{"arrived_on":{"kind":"date","optional":true},"estimated_delivery_date":{"kind":"date"},"order":{"inverse":"groups","kind":"ref","owned":true,"to":"orders"},"sequence":{"default":1,"kind":"int","min":1},"source_key":{"hidden":true,"kind":"text","optional":true}},"indexes":[{"on":["order","estimated_delivery_date"]},{"on":["estimated_delivery_date"]}],"record_label":"''B'' + string(record.sequence) + '' ('' + string(record.estimated_delivery_date) + '')''","unique":[{"fields":["order","estimated_delivery_date"],"import_key":true,"name":"one_batch_per_date"}]}'::jsonb);

-- step create:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"computed":{"open_qty":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},0,{"minus":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},"kind":"decimal","scale":3},"remaining_quantity":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},0,{"minus":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},"kind":"decimal","scale":3}},"fields":{"batch_sequence":{"hidden":true,"kind":"int","min":1,"optional":true},"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"group":{"inverse":"lines","kind":"ref","on_delete":"restrict","optional":true,"to":"order_groups"},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"packaging":{"kind":"ref","optional":true,"to":"packagings","where":{"active":{"eq":true}}},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"purchase_order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders","where":{"direction":{"eq":"purchasing"}}},"purchase_order_line":{"kind":"ref","on_delete":"set_null","optional":true,"to":"order_lines"},"purchase_order_no":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"reserved":{"default":0,"kind":"decimal","min":0,"scale":3},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"indexes":[{"on":["product"]},{"on":["remaining_quantity","order"]}],"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:order_line_purchase_links (additive)
select fus_history_register('order_line_purchase_links','{"audit":true,"fields":{"allocated_qty":{"kind":"decimal","min":0,"optional":true,"scale":3},"external_po_no":{"kind":"text","optional":true},"purchase_order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders","where":{"direction":{"eq":"purchasing"}}},"purchase_order_line":{"kind":"ref","on_delete":"set_null","optional":true,"to":"order_lines"},"sales_line":{"inverse":"purchase_links","kind":"ref","owned":true,"to":"order_lines"}},"indexes":[{"on":["sales_line"]},{"on":["purchase_order"]}],"record_label":"record.sales_line.product_name"}'::jsonb);

-- step create:history:schema:source_payments (additive)
select fus_history_register('source_payments','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"allocations":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount":{"kind":"decimal","scale":8},"gross":{"kind":"decimal","scale":8},"line":{"kind":"text"}},"kind":"object","many":true}},"amount":{"currency":"currency","kind":"money"},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"invoice":{"kind":"ref","optional":true,"to":"transactions"},"kind":{"kind":"enum","values":["receipt","payment","refund","offset"]},"offset_against":{"kind":"text","optional":true},"order":{"inverse":"source_payments","kind":"ref","to":"orders"},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"settled_on":{"kind":"date"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"indexes":[{"on":["order","active"]},{"on":["invoice","active"]},{"on":["active","settled_on"]}],"record_label":"record.reference","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:transactions (additive)
select fus_history_register('transactions','{"audit":true,"fields":{"credit_note":{"default":false,"kind":"bool"},"currency":{"kind":"currency"},"debit_note":{"default":false,"kind":"bool"},"due_on":{"kind":"date","optional":true},"employee":{"hidden":true,"kind":"text","optional":true},"erp_id":{"hidden":true,"kind":"text"},"issued_on":{"kind":"date","optional":true},"items":{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"}},"kind":"object","many":true}},"kind":{"kind":"enum","values":["invoice","delivery"]},"order":{"inverse":"transactions","kind":"ref","to":"orders"},"original_invoice":{"kind":"text","optional":true},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"status":{"default":"issued","kind":"enum","values":["draft","issued","void"]},"total":{"currency":"currency","kind":"money","optional":true}},"indexes":[{"on":["order","kind","status"]},{"on":["kind","status","issued_on"]},{"on":["kind","issued_on","reference"]},{"on":["source","reference"]}],"record_label":"record.reference","search":{"text":["reference","kind"]},"unique":[{"fields":["source","erp_id"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:packagings (additive)
select fus_history_register('packagings','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"external_code":{"kind":"text"},"name":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"}},"record_label":"record.name","search":{"text":["name"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"source_code"}]}'::jsonb);

-- step create:history:schema:parties (additive)
select fus_history_register('parties','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"address":{"kind":"text","optional":true},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"kind":{"kind":"enum","values":["customer","supplier","both"]},"name":{"kind":"text"},"phone":{"format":"phone","kind":"text","optional":true},"related_party":{"default":false,"kind":"bool"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"}},"record_label":"record.name","search":{"text":["name","external_code","source_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:contacts (additive)
select fus_history_register('contacts','{"audit":true,"fields":{"email":{"format":"email","kind":"text","optional":true},"name":{"kind":"text"},"party":{"inverse":"contacts","kind":"ref","to":"parties"},"phone":{"format":"phone","kind":"text","optional":true},"primary":{"default":false,"kind":"bool"}},"record_label":"record.name","search":{"text":["name","email","phone"]}}'::jsonb);

-- step create:history:schema:credit_snapshots (additive)
select fus_history_register('credit_snapshots','{"audit":true,"computed":{"credit_available":{"expr":{"minus":[{"field":"credit_limit"},{"field":"credit_used"}]},"kind":"decimal","scale":2}},"fields":{"as_of":{"kind":"instant"},"control_mode":{"default":"block","kind":"enum","values":["disabled","off","warn","password","block"]},"control_scope":{"default":"amount","kind":"enum","values":["none","amount","term","both"]},"credit_days":{"kind":"int","optional":true},"credit_hold":{"default":false,"kind":"bool"},"credit_limit":{"currency":"currency","kind":"money","optional":true},"credit_managed":{"default":true,"kind":"bool"},"credit_object_present":{"default":false,"kind":"bool"},"credit_used":{"currency":"currency","kind":"money","optional":true},"currency":{"kind":"currency"},"day_control":{"default":false,"kind":"bool"},"external_code":{"kind":"text"},"party":{"kind":"ref","to":"parties"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"indexes":[{"on":["party"]}],"record_label":"record.party.name","search":{"text":["party","external_code"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:products (additive)
select fus_history_register('products','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"brand":{"inverse":"products","kind":"ref","optional":true,"to":"brands"},"brand_en":{"kind":"text","optional":true},"category":{"kind":"text","optional":true},"external_code":{"kind":"text"},"name":{"kind":"text"},"producing_area":{"kind":"text","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"},"spec":{"kind":"text","optional":true},"tax_rate":{"kind":"decimal","max":100,"min":0,"optional":true,"scale":2},"unit":{"kind":"text","optional":true}},"record_label":"record.name","search":{"text":["name","external_code","source_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:pricing_floors (additive)
select fus_history_register('pricing_floors','{"audit":true,"check":{"floor_price_nonnegative":{"floor_price":{"gte":"0"}},"import_revision_ephemeral":{"import_revision":{"is_null":true}}},"computed":{"floor_net":{"expr":{"round":[{"when":[{"field":"tax_inclusive"},{"div":[{"field":"floor_price"},{"plus":[1,{"div":[{"field":"tax_rate"},100]}]}]},{"field":"floor_price"}]},8]},"kind":"decimal","scale":8}},"fields":{"currency":{"kind":"currency"},"effective_on":{"kind":"date"},"floor_price":{"currency":"currency","kind":"money","scale":4},"group_code":{"kind":"text"},"import_revision":{"hidden":true,"kind":"int","min":0,"optional":true},"product":{"inverse":"pricing_floors","kind":"ref","to":"products"},"tax_inclusive":{"kind":"bool"},"tax_rate":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"unit":{"kind":"text"}},"indexes":[{"on":["group_code","currency","effective_on"]}],"record_label":"record.product.name + '' · '' + record.group_code + '' · '' + string(record.effective_on)","search":{"text":["product","group_code","unit"]},"unique":[{"fields":["product","group_code","currency","effective_on"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:stock_balance_history (additive)
select fus_history_register('stock_balance_history','{"audit":true,"fields":{"closing_on_hand":{"kind":"decimal","scale":3},"on_date":{"kind":"date"},"product":{"kind":"ref","to":"products"},"region_key":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true}},"indexes":[{"on":["on_date"]}],"record_label":"record.region_key + '' · '' + string(record.on_date)","unique":[{"fields":["source","product","region_key","on_date"],"import_key":true,"name":"one_per_pool_day"}]}'::jsonb);

-- step create:history:schema:stock_snapshots (additive)
select fus_history_register('stock_snapshots','{"audit":true,"fields":{"arrived_on":{"kind":"date","optional":true},"as_of":{"kind":"instant"},"external_code":{"kind":"text"},"lot_number":{"kind":"text","optional":true},"on_hand":{"kind":"decimal","scale":3},"product":{"kind":"ref","to":"products"},"received_on":{"kind":"date","optional":true},"shipped_on":{"kind":"date","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"ref","to":"warehouses"}},"indexes":[{"on":["product","warehouse"]}],"record_label":"record.product.name + '' · '' + record.warehouse.name + (record.lot_number != null ? '' · '' + record.lot_number : '''')","search":{"text":["product","warehouse","lot_number","external_code"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:settlements (additive)
select fus_history_register('settlements','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"archived":{"default":false,"kind":"bool"},"code":{"kind":"text"},"external_code":{"kind":"text"},"name":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"}},"record_label":"record.name","search":{"text":["name","code"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"source_code"}]}'::jsonb);

-- step create:history:schema:source_lot_costs (additive)
select fus_history_register('source_lot_costs','{"audit":true,"fields":{"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"fields":{"lot_number":{"kind":"text"},"product_code":{"kind":"text"},"received_on":{"kind":"date"},"received_qty":{"kind":"text"},"unit":{"kind":"text"},"unit_cost":{"kind":"text"}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name","unique":[{"fields":["source"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step create:history:schema:source_purchase_orders (additive)
select fus_history_register('source_purchase_orders','{"audit":true,"fields":{"currency":{"kind":"currency"},"entries":{"kind":"json","shape":{"fields":{"amount":{"kind":"text","optional":true},"amount_base":{"kind":"text","optional":true},"currency":{"kind":"text","optional":true},"due_on":{"kind":"date","optional":true},"duty":{"kind":"text","optional":true},"entry_id":{"kind":"text"},"exchange_rate":{"kind":"text","optional":true},"invoice_amount":{"kind":"text","optional":true},"invoice_numbers":{"kind":"text","optional":true},"invoiced_on":{"kind":"date","optional":true},"invoiced_qty":{"kind":"text","optional":true},"last_received_on":{"kind":"date","optional":true},"net_amount":{"kind":"text","optional":true},"note":{"kind":"text","optional":true},"order_id":{"kind":"text"},"order_number":{"kind":"text"},"ordered_on":{"kind":"date"},"paid_amount":{"kind":"text","optional":true},"paid_on":{"kind":"date","optional":true},"payment_status":{"kind":"enum","optional":true,"values":["uninvoiced","unpaid","partial","paid"]},"product_category":{"kind":"text","optional":true},"product_spec":{"kind":"text","optional":true},"quantity":{"kind":"text"},"received_qty":{"kind":"text"},"settlement":{"kind":"text","optional":true},"supplier_id":{"kind":"text","optional":true},"supplier_name":{"kind":"text","optional":true},"tax_paid_on":{"kind":"date","optional":true},"unit":{"kind":"text","optional":true},"unit_price":{"kind":"text","optional":true},"vat_amount":{"kind":"text","optional":true}},"kind":"object","many":true}},"expense_notice":{"kind":"json","optional":true,"shape":{"fields":{"before_start_amount":{"kind":"text"},"before_start_rows":{"kind":"int"},"unattached_amount":{"kind":"text"},"unattached_rows":{"kind":"int"}},"kind":"object"}},"observed_at":{"kind":"instant"},"period":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"record_label":"record.source.name + '' · '' + record.period","unique":[{"fields":["source","period"],"import_key":true,"name":"one_per_period"}]}'::jsonb);

-- step create:history:schema:source_stock_commitments (additive)
select fus_history_register('source_stock_commitments','{"audit":true,"fields":{"entries":{"kind":"json","shape":{"fields":{"direction":{"kind":"enum","values":["out","in"]},"orders":{"fields":{"delivery_on":{"kind":"date","optional":true},"order_id":{"kind":"text","optional":true},"quantity":{"kind":"text"},"reference":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"summary_entries":{"kind":"json","optional":true,"shape":{"fields":{"delivery_on":{"kind":"date","optional":true},"direction":{"kind":"enum","values":["out","in"]},"order_count":{"kind":"int"},"product_code":{"kind":"text"},"quantity":{"kind":"text"},"unit":{"kind":"text","optional":true},"warehouse":{"kind":"text","optional":true}},"kind":"object","many":true}}},"record_label":"record.source.name","unique":[{"fields":["source"],"import_key":true,"name":"one_per_source"}]}'::jsonb);

-- step create:history:schema:trade_lines (additive)
select fus_history_register('trade_lines','{"audit":true,"fields":{"cost":{"currency":"cost_currency","kind":"money","optional":true},"cost_currency":{"kind":"currency","optional":true},"currency":{"kind":"currency"},"dated_on":{"kind":"date"},"direction":{"kind":"enum","values":["sales","purchasing"]},"external_code":{"hidden":true,"kind":"text"},"kind":{"kind":"enum","values":["delivery","invoice"]},"lot_number":{"kind":"text","optional":true},"margin":{"currency":"cost_currency","kind":"money","optional":true},"net":{"currency":"currency","kind":"money","optional":true},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"order_line":{"hidden":true,"kind":"text","optional":true},"party":{"kind":"ref","optional":true,"to":"parties"},"product":{"kind":"ref","optional":true,"to":"products"},"quantity":{"kind":"decimal","scale":3},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"tax":{"currency":"currency","kind":"money","optional":true},"unit":{"kind":"text"}},"indexes":[{"on":["direction","kind","dated_on"]},{"on":["order"]}],"record_label":"record.reference","search":{"text":["reference","lot_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:user_profiles (additive)
select fus_history_register('user_profiles','{"audit":true,"fields":{"kingdee_biller_id":{"kind":"text","optional":true},"kingdee_department_id":{"kind":"text","optional":true},"kingdee_employee_id":{"kind":"text","optional":true},"notes":{"kind":"text","optional":true},"user_id":{"kind":"ref","to":"sys_user"}},"record_label":"record.user_id.name","search":{"text":["kingdee_employee_id"]},"unique":[{"fields":["user_id"],"name":"user"}]}'::jsonb);

-- step create:history:schema:brand_assignments (additive)
select fus_history_register('brand_assignments','{"audit":true,"fields":{"brand":{"inverse":"people","kind":"ref","to":"brands"},"profile":{"inverse":"brands","kind":"ref","owned":true,"to":"user_profiles"}},"record_label":"record.brand.name","unique":[{"fields":["profile","brand"],"name":"once"}]}'::jsonb);

-- step create:history:schema:warehouses (additive)
select fus_history_register('warehouses','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"address":{"kind":"text","optional":true},"address_override":{"kind":"text","optional":true},"external_code":{"kind":"text"},"group_code":{"kind":"text","optional":true},"group_name":{"kind":"text","optional":true},"name":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"}},"record_label":"record.name","search":{"text":["name","external_code","group_code","group_name"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"source_code"}]}'::jsonb);

-- step create:fk:sys_api_key.sys_api_key__fk__8f9d1fed (additive)
alter table "sys_api_key" add constraint "sys_api_key__fk__8f9d1fed" foreign key ("team") references "sys_team" ("id") on delete restrict on update restrict;

-- step create:fk:sys_api_key.sys_api_key__fk__39b6eca5 (additive)
alter table "sys_api_key" add constraint "sys_api_key__fk__39b6eca5" foreign key ("created_by") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:sys_conversation.sys_conversation__fk__c30bef48 (additive)
alter table "sys_conversation" add constraint "sys_conversation__fk__c30bef48" foreign key ("integration") references "sys_integration" ("id") on delete cascade on update restrict;

-- step create:fk:sys_envoy_channel.sys_envoy_channel__fk__7f8ef809 (additive)
alter table "sys_envoy_channel" add constraint "sys_envoy_channel__fk__7f8ef809" foreign key ("envoy") references "sys_envoy" ("id") on delete cascade on update restrict;

-- step create:fk:sys_envoy_channel.sys_envoy_channel__fk__c30bef48 (additive)
alter table "sys_envoy_channel" add constraint "sys_envoy_channel__fk__c30bef48" foreign key ("integration") references "sys_integration" ("id") on delete cascade on update restrict;

-- step create:fk:sys_inbox.sys_inbox__fk__328a1493 (additive)
alter table "sys_inbox" add constraint "sys_inbox__fk__328a1493" foreign key ("instance") references "sys_integration" ("id") on delete cascade on update restrict;

-- step create:fk:sys_integration.sys_integration__fk__6b4b5400 (additive)
alter table "sys_integration" add constraint "sys_integration__fk__6b4b5400" foreign key ("owner") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:sys_invitation.sys_invitation__fk__1777d672 (additive)
alter table "sys_invitation" add constraint "sys_invitation__fk__1777d672" foreign key ("invited_by") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:sys_invitation.sys_invitation__fk__8f9d1fed (additive)
alter table "sys_invitation" add constraint "sys_invitation__fk__8f9d1fed" foreign key ("team") references "sys_team" ("id") on delete restrict on update restrict;

-- step create:fk:sys_memory.sys_memory__fk__60a35da7 (additive)
alter table "sys_memory" add constraint "sys_memory__fk__60a35da7" foreign key ("owner") references "sys_user" ("id") on delete cascade on update restrict;

-- step create:fk:sys_memory.sys_memory__fk__45d605e7 (additive)
alter table "sys_memory" add constraint "sys_memory__fk__45d605e7" foreign key ("saved_by") references "sys_user" ("id") on delete set null on update restrict;

-- step create:fk:sys_message.sys_message__fk__c30bef48 (additive)
alter table "sys_message" add constraint "sys_message__fk__c30bef48" foreign key ("integration") references "sys_integration" ("id") on delete cascade on update restrict;

-- step create:fk:sys_outbox.sys_outbox__fk__328a1493 (additive)
alter table "sys_outbox" add constraint "sys_outbox__fk__328a1493" foreign key ("instance") references "sys_integration" ("id") on delete cascade on update restrict;

-- step create:fk:sys_outbox.sys_outbox__fk__8ce85697 (additive)
alter table "sys_outbox" add constraint "sys_outbox__fk__8ce85697" foreign key ("writer") references "sys_user" ("id") on delete set null on update restrict;

-- step create:fk:sys_session.sys_session__fk__91b4d50c (additive)
alter table "sys_session" add constraint "sys_session__fk__91b4d50c" foreign key ("user") references "sys_user" ("id") on delete cascade on update restrict;

-- step create:fk:sys_session.sys_session__fk__515456ab (additive)
alter table "sys_session" add constraint "sys_session__fk__515456ab" foreign key ("impersonated_by") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:sys_sync.sys_sync__fk__328a1493 (additive)
alter table "sys_sync" add constraint "sys_sync__fk__328a1493" foreign key ("instance") references "sys_integration" ("id") on delete cascade on update restrict;

-- step create:fk:sys_sync_row.sys_sync_row__fk__328a1493 (additive)
alter table "sys_sync_row" add constraint "sys_sync_row__fk__328a1493" foreign key ("instance") references "sys_integration" ("id") on delete cascade on update restrict;

-- step create:fk:sys_team.sys_team__fk__cdea38cf (additive)
alter table "sys_team" add constraint "sys_team__fk__cdea38cf" foreign key ("parent") references "sys_team" ("id") on delete restrict on update restrict;

-- step create:fk:sys_user.sys_user__fk__8f9d1fed (additive)
alter table "sys_user" add constraint "sys_user__fk__8f9d1fed" foreign key ("team") references "sys_team" ("id") on delete restrict on update restrict;

-- step create:fk:account_entries.account_entries__fk__5ddafbd8 (additive)
alter table "account_entries" add constraint "account_entries__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:account_entries.account_entries__fk__33fd37de (additive)
alter table "account_entries" add constraint "account_entries__fk__33fd37de" foreign key ("party") references "parties" ("id") on delete restrict on update restrict;

-- step create:fk:account_entries.account_entries__fk__49972749 (additive)
alter table "account_entries" add constraint "account_entries__fk__49972749" foreign key ("settlement") references "settlements" ("id") on delete restrict on update restrict;

-- step create:fk:account_entries.account_entries__fk__c7ead3b4 (additive)
alter table "account_entries" add constraint "account_entries__fk__c7ead3b4" foreign key ("order") references "orders" ("id") on delete set null on update restrict;

-- step create:fk:brands.brands__fk__5ddafbd8 (additive)
alter table "brands" add constraint "brands__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:selling_limits.selling_limits__fk__033ab2d9 (additive)
alter table "selling_limits" add constraint "selling_limits__fk__033ab2d9" foreign key ("team") references "sys_team" ("id") on delete cascade on update restrict;

-- step create:fk:commission_closings.commission_closings__fk__d4d90bc8 (additive)
alter table "commission_closings" add constraint "commission_closings__fk__d4d90bc8" foreign key ("run") references "commission_runs" ("id") on delete restrict on update restrict;

-- step create:fk:commission_runs.commission_runs__fk__e5ca590b (additive)
alter table "commission_runs" add constraint "commission_runs__fk__e5ca590b" foreign key ("prepared_by") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:commission_overrides.commission_overrides__fk__6b4b5400 (additive)
alter table "commission_overrides" add constraint "commission_overrides__fk__6b4b5400" foreign key ("owner") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:commission_overrides.commission_overrides__fk__c7ead3b4 (additive)
alter table "commission_overrides" add constraint "commission_overrides__fk__c7ead3b4" foreign key ("order") references "orders" ("id") on delete set null on update restrict;

-- step create:fk:commission_statements.commission_statements__fk__30fa02e3 (additive)
alter table "commission_statements" add constraint "commission_statements__fk__30fa02e3" foreign key ("run") references "commission_runs" ("id") on delete cascade on update restrict;

-- step create:fk:commission_statements.commission_statements__fk__6b4b5400 (additive)
alter table "commission_statements" add constraint "commission_statements__fk__6b4b5400" foreign key ("owner") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:commission_lines.commission_lines__fk__2662fe3f (additive)
alter table "commission_lines" add constraint "commission_lines__fk__2662fe3f" foreign key ("statement") references "commission_statements" ("id") on delete cascade on update restrict;

-- step create:fk:commission_lines.commission_lines__fk__c7ead3b4 (additive)
alter table "commission_lines" add constraint "commission_lines__fk__c7ead3b4" foreign key ("order") references "orders" ("id") on delete set null on update restrict;

-- step create:fk:credit_controls.credit_controls__fk__5ddafbd8 (additive)
alter table "credit_controls" add constraint "credit_controls__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:credit_releases.credit_releases__fk__5ddafbd8 (additive)
alter table "credit_releases" add constraint "credit_releases__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:credit_releases.credit_releases__fk__33fd37de (additive)
alter table "credit_releases" add constraint "credit_releases__fk__33fd37de" foreign key ("party") references "parties" ("id") on delete restrict on update restrict;

-- step create:fk:credit_release_orders.credit_release_orders__fk__09e9c581 (additive)
alter table "credit_release_orders" add constraint "credit_release_orders__fk__09e9c581" foreign key ("release") references "credit_releases" ("id") on delete cascade on update restrict;

-- step create:fk:credit_release_orders.credit_release_orders__fk__0a48e572 (additive)
alter table "credit_release_orders" add constraint "credit_release_orders__fk__0a48e572" foreign key ("order") references "orders" ("id") on delete cascade on update restrict;

-- step create:fk:kingdee_directories.kingdee_directories__fk__1a858809 (additive)
alter table "kingdee_directories" add constraint "kingdee_directories__fk__1a858809" foreign key ("source") references "sys_integration" ("id") on delete cascade on update restrict;

-- step create:fk:orders.orders__fk__33fd37de (additive)
alter table "orders" add constraint "orders__fk__33fd37de" foreign key ("party") references "parties" ("id") on delete restrict on update restrict;

-- step create:fk:orders.orders__fk__6b4b5400 (additive)
alter table "orders" add constraint "orders__fk__6b4b5400" foreign key ("owner") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:orders.orders__fk__2ea5506e (additive)
alter table "orders" add constraint "orders__fk__2ea5506e" foreign key ("warehouse") references "warehouses" ("id") on delete restrict on update restrict;

-- step create:fk:orders.orders__fk__d1eff49b (additive)
alter table "orders" add constraint "orders__fk__d1eff49b" foreign key ("ledger") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:orders.orders__fk__4686f5b3 (additive)
alter table "orders" add constraint "orders__fk__4686f5b3" foreign key ("payment_terms") references "settlements" ("id") on delete restrict on update restrict;

-- step create:fk:orders.orders__fk__cdc5887b (additive)
alter table "orders" add constraint "orders__fk__cdc5887b" foreign key ("contact") references "contacts" ("id") on delete restrict on update restrict;

-- step create:fk:orders.orders__fk__20de0683 (additive)
alter table "orders" add constraint "orders__fk__20de0683" foreign key ("logistics_handler") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:orders.orders__fk__49878000 (additive)
alter table "orders" add constraint "orders__fk__49878000" foreign key ("logistics_carrier") references "logistics_carriers" ("id") on delete restrict on update restrict;

-- step create:fk:activities.activities__fk__b4f64f88 (additive)
alter table "activities" add constraint "activities__fk__b4f64f88" foreign key ("order") references "orders" ("id") on delete restrict on update restrict;

-- step create:fk:activities.activities__fk__6b4b5400 (additive)
alter table "activities" add constraint "activities__fk__6b4b5400" foreign key ("owner") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:order_amendments.order_amendments__fk__add6e10f (additive)
alter table "order_amendments" add constraint "order_amendments__fk__add6e10f" foreign key ("product") references "products" ("id") on delete restrict on update restrict;

-- step create:fk:order_amendments.order_amendments__fk__5ddafbd8 (additive)
alter table "order_amendments" add constraint "order_amendments__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:order_amendments.order_amendments__fk__b4f64f88 (additive)
alter table "order_amendments" add constraint "order_amendments__fk__b4f64f88" foreign key ("order") references "orders" ("id") on delete restrict on update restrict;

-- step create:fk:order_files.order_files__fk__b4f64f88 (additive)
alter table "order_files" add constraint "order_files__fk__b4f64f88" foreign key ("order") references "orders" ("id") on delete restrict on update restrict;

-- step create:fk:order_groups.order_groups__fk__0a48e572 (additive)
alter table "order_groups" add constraint "order_groups__fk__0a48e572" foreign key ("order") references "orders" ("id") on delete cascade on update restrict;

-- step create:fk:order_lines.order_lines__fk__0a48e572 (additive)
alter table "order_lines" add constraint "order_lines__fk__0a48e572" foreign key ("order") references "orders" ("id") on delete cascade on update restrict;

-- step create:fk:order_lines.order_lines__fk__76db0d50 (additive)
alter table "order_lines" add constraint "order_lines__fk__76db0d50" foreign key ("group") references "order_groups" ("id") on delete restrict on update restrict;

-- step create:fk:order_lines.order_lines__fk__add6e10f (additive)
alter table "order_lines" add constraint "order_lines__fk__add6e10f" foreign key ("product") references "products" ("id") on delete restrict on update restrict;

-- step create:fk:order_lines.order_lines__fk__7f76d202 (additive)
alter table "order_lines" add constraint "order_lines__fk__7f76d202" foreign key ("packaging") references "packagings" ("id") on delete restrict on update restrict;

-- step create:fk:order_lines.order_lines__fk__d6a90f1b (additive)
alter table "order_lines" add constraint "order_lines__fk__d6a90f1b" foreign key ("purchase_order") references "orders" ("id") on delete set null on update restrict;

-- step create:fk:order_lines.order_lines__fk__bc453443 (additive)
alter table "order_lines" add constraint "order_lines__fk__bc453443" foreign key ("purchase_order_line") references "order_lines" ("id") on delete set null on update restrict;

-- step create:fk:order_line_purchase_links.order_line_purchase_links__fk__bdc53200 (additive)
alter table "order_line_purchase_links" add constraint "order_line_purchase_links__fk__bdc53200" foreign key ("sales_line") references "order_lines" ("id") on delete cascade on update restrict;

-- step create:fk:order_line_purchase_links.order_line_purchase_links__fk__d6a90f1b (additive)
alter table "order_line_purchase_links" add constraint "order_line_purchase_links__fk__d6a90f1b" foreign key ("purchase_order") references "orders" ("id") on delete set null on update restrict;

-- step create:fk:order_line_purchase_links.order_line_purchase_links__fk__bc453443 (additive)
alter table "order_line_purchase_links" add constraint "order_line_purchase_links__fk__bc453443" foreign key ("purchase_order_line") references "order_lines" ("id") on delete set null on update restrict;

-- step create:fk:source_payments.source_payments__fk__5ddafbd8 (additive)
alter table "source_payments" add constraint "source_payments__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:source_payments.source_payments__fk__570b29a6 (additive)
alter table "source_payments" add constraint "source_payments__fk__570b29a6" foreign key ("invoice") references "transactions" ("id") on delete restrict on update restrict;

-- step create:fk:source_payments.source_payments__fk__b4f64f88 (additive)
alter table "source_payments" add constraint "source_payments__fk__b4f64f88" foreign key ("order") references "orders" ("id") on delete restrict on update restrict;

-- step create:fk:transactions.transactions__fk__5ddafbd8 (additive)
alter table "transactions" add constraint "transactions__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:transactions.transactions__fk__b4f64f88 (additive)
alter table "transactions" add constraint "transactions__fk__b4f64f88" foreign key ("order") references "orders" ("id") on delete restrict on update restrict;

-- step create:fk:packagings.packagings__fk__5ddafbd8 (additive)
alter table "packagings" add constraint "packagings__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:parties.parties__fk__5ddafbd8 (additive)
alter table "parties" add constraint "parties__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:contacts.contacts__fk__33fd37de (additive)
alter table "contacts" add constraint "contacts__fk__33fd37de" foreign key ("party") references "parties" ("id") on delete restrict on update restrict;

-- step create:fk:credit_snapshots.credit_snapshots__fk__5ddafbd8 (additive)
alter table "credit_snapshots" add constraint "credit_snapshots__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:credit_snapshots.credit_snapshots__fk__33fd37de (additive)
alter table "credit_snapshots" add constraint "credit_snapshots__fk__33fd37de" foreign key ("party") references "parties" ("id") on delete restrict on update restrict;

-- step create:fk:products.products__fk__ab86e010 (additive)
alter table "products" add constraint "products__fk__ab86e010" foreign key ("brand") references "brands" ("id") on delete restrict on update restrict;

-- step create:fk:products.products__fk__5ddafbd8 (additive)
alter table "products" add constraint "products__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:pricing_floors.pricing_floors__fk__add6e10f (additive)
alter table "pricing_floors" add constraint "pricing_floors__fk__add6e10f" foreign key ("product") references "products" ("id") on delete restrict on update restrict;

-- step create:fk:stock_balance_history.stock_balance_history__fk__5ddafbd8 (additive)
alter table "stock_balance_history" add constraint "stock_balance_history__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:stock_balance_history.stock_balance_history__fk__add6e10f (additive)
alter table "stock_balance_history" add constraint "stock_balance_history__fk__add6e10f" foreign key ("product") references "products" ("id") on delete restrict on update restrict;

-- step create:fk:stock_snapshots.stock_snapshots__fk__5ddafbd8 (additive)
alter table "stock_snapshots" add constraint "stock_snapshots__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:stock_snapshots.stock_snapshots__fk__add6e10f (additive)
alter table "stock_snapshots" add constraint "stock_snapshots__fk__add6e10f" foreign key ("product") references "products" ("id") on delete restrict on update restrict;

-- step create:fk:stock_snapshots.stock_snapshots__fk__2ea5506e (additive)
alter table "stock_snapshots" add constraint "stock_snapshots__fk__2ea5506e" foreign key ("warehouse") references "warehouses" ("id") on delete restrict on update restrict;

-- step create:fk:settlements.settlements__fk__5ddafbd8 (additive)
alter table "settlements" add constraint "settlements__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:source_lot_costs.source_lot_costs__fk__5ddafbd8 (additive)
alter table "source_lot_costs" add constraint "source_lot_costs__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:source_purchase_orders.source_purchase_orders__fk__5ddafbd8 (additive)
alter table "source_purchase_orders" add constraint "source_purchase_orders__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:source_stock_commitments.source_stock_commitments__fk__5ddafbd8 (additive)
alter table "source_stock_commitments" add constraint "source_stock_commitments__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:trade_lines.trade_lines__fk__5ddafbd8 (additive)
alter table "trade_lines" add constraint "trade_lines__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:trade_lines.trade_lines__fk__c7ead3b4 (additive)
alter table "trade_lines" add constraint "trade_lines__fk__c7ead3b4" foreign key ("order") references "orders" ("id") on delete set null on update restrict;

-- step create:fk:trade_lines.trade_lines__fk__33fd37de (additive)
alter table "trade_lines" add constraint "trade_lines__fk__33fd37de" foreign key ("party") references "parties" ("id") on delete restrict on update restrict;

-- step create:fk:trade_lines.trade_lines__fk__add6e10f (additive)
alter table "trade_lines" add constraint "trade_lines__fk__add6e10f" foreign key ("product") references "products" ("id") on delete restrict on update restrict;

-- step create:fk:user_profiles.user_profiles__fk__f0e56d54 (additive)
alter table "user_profiles" add constraint "user_profiles__fk__f0e56d54" foreign key ("user_id") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:brand_assignments.brand_assignments__fk__1199c9b0 (additive)
alter table "brand_assignments" add constraint "brand_assignments__fk__1199c9b0" foreign key ("profile") references "user_profiles" ("id") on delete cascade on update restrict;

-- step create:fk:brand_assignments.brand_assignments__fk__ab86e010 (additive)
alter table "brand_assignments" add constraint "brand_assignments__fk__ab86e010" foreign key ("brand") references "brands" ("id") on delete restrict on update restrict;

-- step create:fk:warehouses.warehouses__fk__5ddafbd8 (additive)
alter table "warehouses" add constraint "warehouses__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:trigger:approval_request.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "approval_request" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:approval_request.approval_request__gin__242392e1 (additive)
create index "approval_request__gin__242392e1" on "approval_request" using gin (fus_search);

-- step create:index:approval_request.approval_request__ux__fad33ea9 (additive)
create unique index "approval_request__ux__fad33ea9" on "approval_request" ("model", "record") where ("status" = 'Pending'::text);

-- step create:trigger:sys_api_key.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_api_key" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_api_key.sys_api_key__gin__242392e1 (additive)
create index "sys_api_key__gin__242392e1" on "sys_api_key" using gin (fus_search);

-- step create:trigger:sys_challenge.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_challenge" for each row execute function store_row_rules('{"audit":false,"key":["address_mac"],"states":{}}');

-- step create:index:sys_challenge.sys_challenge__gin__242392e1 (additive)
create index "sys_challenge__gin__242392e1" on "sys_challenge" using gin (fus_search);

-- step create:trigger:sys_config.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_config" for each row execute function store_row_rules('{"audit":false,"key":["key"],"states":{}}');

-- step create:index:sys_config.sys_config__gin__242392e1 (additive)
create index "sys_config__gin__242392e1" on "sys_config" using gin (fus_search);

-- step create:trigger:sys_conversation.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_conversation" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_conversation.sys_conversation__gin__242392e1 (additive)
create index "sys_conversation__gin__242392e1" on "sys_conversation" using gin (fus_search);

-- step create:index:sys_conversation.sys_conversation__ix__1c82aeaf (additive)
create index "sys_conversation__ix__1c82aeaf" on "sys_conversation" ("owner", "updated_at", "id") where ("archived_at" is null and "envoy" is null and "integration" is null and "parent" is null and "run" is null);

-- step create:index:sys_conversation.sys_conversation__ix__01cfec49 (additive)
create index "sys_conversation__ix__01cfec49" on "sys_conversation" ("parent") where ("status" = 'running'::text);

-- step create:trigger:sys_envoy.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_envoy" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_envoy.sys_envoy__gin__0061abf6 (additive)
create index "sys_envoy__gin__0061abf6" on "sys_envoy" using gin ("policies");

-- step create:index:sys_envoy.sys_envoy__gin__242392e1 (additive)
create index "sys_envoy__gin__242392e1" on "sys_envoy" using gin (fus_search);

-- step create:trigger:sys_envoy_channel.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_envoy_channel" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_envoy_channel.sys_envoy_channel__gin__242392e1 (additive)
create index "sys_envoy_channel__gin__242392e1" on "sys_envoy_channel" using gin (fus_search);

-- step create:trigger:sys_file.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_file" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_file.sys_file__gin__242392e1 (additive)
create index "sys_file__gin__242392e1" on "sys_file" using gin (fus_search);

-- step create:trigger:sys_inbox.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_inbox" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_inbox.sys_inbox__gin__242392e1 (additive)
create index "sys_inbox__gin__242392e1" on "sys_inbox" using gin (fus_search);

-- step create:index:sys_inbox.sys_inbox__ix__e6ba37d2 (additive)
create index "sys_inbox__ix__e6ba37d2" on "sys_inbox" ("sync", "instance", "received_at") where ("consumed_at" is null);

-- step create:trigger:sys_integration.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_integration" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_integration.sys_integration__gin__242392e1 (additive)
create index "sys_integration__gin__242392e1" on "sys_integration" using gin (fus_search);

-- step create:index:sys_integration.sys_integration__ux__63ab4a13 (additive)
create unique index "sys_integration__ux__63ab4a13" on "sys_integration" ("owner", "integration") where ("integration" is distinct from 'personal_mcp'::text and "owner" is not null);

-- step create:trigger:sys_invitation.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_invitation" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_invitation.sys_invitation__gin__242392e1 (additive)
create index "sys_invitation__gin__242392e1" on "sys_invitation" using gin (fus_search);

-- step create:index:sys_invitation.sys_invitation__ix__08e69363 (additive)
create index "sys_invitation__ix__08e69363" on "sys_invitation" (lower("email"));

-- step create:index:sys_invitation.sys_invitation__ix__55565b71 (additive)
create index "sys_invitation__ix__55565b71" on "sys_invitation" ("phone");

-- step create:trigger:sys_memory.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_memory" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_memory.sys_memory__gin__debefa95 (additive)
create index "sys_memory__gin__debefa95" on "sys_memory" using gin ("concepts");

-- step create:index:sys_memory.sys_memory__gin__242392e1 (additive)
create index "sys_memory__gin__242392e1" on "sys_memory" using gin (fus_search);

-- step create:index:sys_memory.sys_memory__hnsw__6b8a17de (additive)
create index "sys_memory__hnsw__6b8a17de" on "sys_memory" using hnsw (fus_embedding vector_cosine_ops);

-- step create:index:sys_memory.sys_memory__ix__d5a86513 (additive)
create index "sys_memory__ix__d5a86513" on "sys_memory" ("owner", "updated_at");

-- step create:index:sys_memory.sys_memory__ix__e01434ed (additive)
create index "sys_memory__ix__e01434ed" on "sys_memory" ("owner", "created_at");

-- step create:trigger:sys_message.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_message" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_message.sys_message__gin__242392e1 (additive)
create index "sys_message__gin__242392e1" on "sys_message" using gin (fus_search);

-- step create:index:sys_message.sys_message__ix__dcdc4a31 (additive)
create index "sys_message__ix__dcdc4a31" on "sys_message" ("created_at") where ("meta" @> '{"learned":{},"tag":"reply"}'::jsonb and "role" = 'assistant'::text);

-- step create:index:sys_message.sys_message__ix__a95ef2c9 (additive)
create index "sys_message__ix__a95ef2c9" on "sys_message" ("conversation", "seq");

-- step create:index:sys_message.sys_message__ix__49e2e89c (additive)
create index "sys_message__ix__49e2e89c" on "sys_message" ("integration", "provider_id");

-- step create:index:sys_message.sys_message__ix__6a5d3d55 (additive)
create index "sys_message__ix__6a5d3d55" on "sys_message" ("conversation") where ("state" = 'queued'::text);

-- step create:index:sys_message.sys_message__ix__ddeff634 (additive)
create index "sys_message__ix__ddeff634" on "sys_message" ("conversation") where ("state" = 'pending'::text);

-- step create:index:sys_message.sys_message__ix__5c3f70a3 (additive)
create index "sys_message__ix__5c3f70a3" on "sys_message" ("seq") where ("status" in ('queued'::text, 'sending'::text));

-- step create:trigger:sys_notification.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_notification" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_notification.sys_notification__gin__242392e1 (additive)
create index "sys_notification__gin__242392e1" on "sys_notification" using gin (fus_search);

-- step create:index:sys_notification.sys_notification__ix__38b34476 (additive)
create index "sys_notification__ix__38b34476" on "sys_notification" ("member", "at");

-- step create:trigger:sys_outbox.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_outbox" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_outbox.sys_outbox__gin__242392e1 (additive)
create index "sys_outbox__gin__242392e1" on "sys_outbox" using gin (fus_search);

-- step create:index:sys_outbox.sys_outbox__ux__fb7eed3b (additive)
create unique index "sys_outbox__ux__fb7eed3b" on "sys_outbox" ("sync", "instance", "record") where ("attempts" = '0'::int and "status" = 'queued'::text);

-- step create:index:sys_outbox.sys_outbox__ix__3f170955 (additive)
create index "sys_outbox__ix__3f170955" on "sys_outbox" ("next_attempt_at") where ("status" = 'queued'::text);

-- step create:index:sys_outbox.sys_outbox__ix__565ce04f (additive)
create index "sys_outbox__ix__565ce04f" on "sys_outbox" ("sync", "record", "seq") where ("status" in ('queued'::text, 'sending'::text));

-- step create:index:sys_outbox.sys_outbox__ix__564640ab (additive)
create index "sys_outbox__ix__564640ab" on "sys_outbox" ("sync") where ("status" = 'dead'::text);

-- step create:index:sys_outbox.sys_outbox__ix__d8ba1362 (additive)
create index "sys_outbox__ix__d8ba1362" on "sys_outbox" ("sync", "record") where ("status" in ('failed'::text, 'dead'::text, 'skipped'::text));

-- step create:index:sys_outbox.sys_outbox__ix__276b72a8 (additive)
create index "sys_outbox__ix__276b72a8" on "sys_outbox" ("sync", "instance", "record", "record_revision");

-- step create:trigger:sys_run.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_run" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_run.sys_run__gin__242392e1 (additive)
create index "sys_run__gin__242392e1" on "sys_run" using gin (fus_search);

-- step create:index:sys_run.sys_run__ix__1ee5eb39 (additive)
create index "sys_run__ix__1ee5eb39" on "sys_run" ("due_at") where ("state" = 'queued'::text);

-- step create:index:sys_run.sys_run__ix__f2739d46 (additive)
create index "sys_run__ix__f2739d46" on "sys_run" ("automation", "state");

-- step create:index:sys_run.sys_run__ix__205304aa (additive)
create index "sys_run__ix__205304aa" on "sys_run" ("automation") where ("state" = 'running'::text);

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");

-- step create:trigger:sys_session.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_session" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_session.sys_session__gin__242392e1 (additive)
create index "sys_session__gin__242392e1" on "sys_session" using gin (fus_search);

-- step create:trigger:sys_sync.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_sync" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_sync.sys_sync__gin__242392e1 (additive)
create index "sys_sync__gin__242392e1" on "sys_sync" using gin (fus_search);

-- step create:trigger:sys_sync_row.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_sync_row" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_sync_row.sys_sync_row__gin__242392e1 (additive)
create index "sys_sync_row__gin__242392e1" on "sys_sync_row" using gin (fus_search);

-- step create:index:sys_sync_row.sys_sync_row__ux__b176bf1e (additive)
create unique index "sys_sync_row__ux__b176bf1e" on "sys_sync_row" ("sync", "instance", "remote_id") where ("remote_id" is not null);

-- step create:index:sys_sync_row.sys_sync_row__ix__c5cc52ee (additive)
create index "sys_sync_row__ix__c5cc52ee" on "sys_sync_row" ("sync", "instance", "partition", "cycle");

-- step create:trigger:sys_team.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_team" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_team.sys_team__gin__0061abf6 (additive)
create index "sys_team__gin__0061abf6" on "sys_team" using gin ("policies");

-- step create:index:sys_team.sys_team__gin__242392e1 (additive)
create index "sys_team__gin__242392e1" on "sys_team" using gin (fus_search);

-- step create:trigger:sys_user.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_user" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_user.sys_user__gin__242392e1 (additive)
create index "sys_user__gin__242392e1" on "sys_user" using gin (fus_search);

-- step create:index:sys_user.sys_user__ux__08e69363 (additive)
create unique index "sys_user__ux__08e69363" on "sys_user" (lower("email"));

-- step create:index:sys_user.sys_user__ux__1c9f4db2 (additive)
create unique index "sys_user__ux__1c9f4db2" on "sys_user" ("phone_key");

-- step create:trigger:sys_workspace.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "sys_workspace" for each row execute function store_row_rules('{"audit":false,"key":["id"],"states":{}}');

-- step create:index:sys_workspace.sys_workspace__gin__242392e1 (additive)
create index "sys_workspace__gin__242392e1" on "sys_workspace" using gin (fus_search);

-- step create:trigger:account_entries.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "account_entries" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:account_entries.account_entries__gin__242392e1 (additive)
create index "account_entries__gin__242392e1" on "account_entries" using gin (fus_search);

-- step create:index:account_entries.account_entries__ix__cd2ced31 (additive)
create index "account_entries__ix__cd2ced31" on "account_entries" ("direction", "remaining");

-- step create:index:account_entries.account_entries__ix__c732fb85 (additive)
create index "account_entries__ix__c732fb85" on "account_entries" ("direction", "settled_on");

-- step create:index:account_entries.account_entries__ix__0152d43f (additive)
create index "account_entries__ix__0152d43f" on "account_entries" ("party");

-- step create:index:account_entries.account_entries__ix__4d0bb674 (additive)
create index "account_entries__ix__4d0bb674" on "account_entries" ("order");

-- step create:trigger:brands.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "brands" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:brands.brands__gin__242392e1 (additive)
create index "brands__gin__242392e1" on "brands" using gin (fus_search);

-- step create:trigger:check_alerts.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "check_alerts" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:check_alerts.check_alerts__gin__242392e1 (additive)
create index "check_alerts__gin__242392e1" on "check_alerts" using gin (fus_search);

-- step create:trigger:commercial_settings.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commercial_settings" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:commercial_settings.commercial_settings__gin__242392e1 (additive)
create index "commercial_settings__gin__242392e1" on "commercial_settings" using gin (fus_search);

-- step create:trigger:commission_rules.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_rules" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:commission_rules.commission_rules__gin__242392e1 (additive)
create index "commission_rules__gin__242392e1" on "commission_rules" using gin (fus_search);

-- step create:trigger:document_templates.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "document_templates" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"status":{"initial":"draft","states":{"draft":{"to":["published"]},"published":{}}}}}');

-- step create:trigger:document_templates.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "document_templates" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"body":["body"],"contract_stamp":["contract_stamp"],"kind":["kind"],"letterhead":["letterhead"],"locale":["locale"],"print_layout":["print_layout"],"status":["status"],"title":["title"],"version":["version"]},"key":["id"],"locks":[{"constraint":"document_templates__lock__b04e5ea2","except":[],"name":"published","sql":"(coalesce(t.\"status\" = ''published''::text, false))"}],"parents":[],"states":{"status":{"initial":"draft","states":{"draft":{"to":["published"]},"published":{}}}}}');

-- step create:trigger:document_templates.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "document_templates" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"body":["body"],"contract_stamp":["contract_stamp"],"kind":["kind"],"letterhead":["letterhead"],"locale":["locale"],"print_layout":["print_layout"],"status":["status"],"title":["title"],"version":["version"]},"key":["id"],"locks":[{"constraint":"document_templates__lock__b04e5ea2","except":[],"name":"published","sql":"(coalesce(t.\"status\" = ''published''::text, false))"}],"parents":[],"states":{"status":{"initial":"draft","states":{"draft":{"to":["published"]},"published":{}}}}}');

-- step create:index:document_templates.document_templates__gin__242392e1 (additive)
create index "document_templates__gin__242392e1" on "document_templates" using gin (fus_search);

-- step create:trigger:selling_limits.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "selling_limits" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:selling_limits.store_search (additive)
create trigger store_search before insert or update of "team" on "selling_limits" for each row execute function "fus_record_label_selling_limits_0dad4a15_row"();

-- step create:trigger:sys_team.fus_label_cbc47295_insert (additive)
create trigger fus_label_cbc47295_insert after insert on "sys_team" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"team","key":"id","set":"\"fus_record_label_selling_limits_0dad4a15\"(m.\"team\")","table":"selling_limits"}');

-- step create:trigger:sys_team.fus_label_cbc47295_update (additive)
create trigger fus_label_cbc47295_update after update of "name" on "sys_team" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"team","key":"id","set":"\"fus_record_label_selling_limits_0dad4a15\"(m.\"team\")","table":"selling_limits"}');

-- step create:index:selling_limits.selling_limits__gin__242392e1 (additive)
create index "selling_limits__gin__242392e1" on "selling_limits" using gin (fus_search);

-- step create:trigger:commission_closings.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_closings" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:commission_closings.store_search (additive)
create trigger store_search before insert or update of "run" on "commission_closings" for each row execute function "fus_record_label_commission_closings_25e8dff4_row"();

-- step create:trigger:commission_runs.fus_label_395086be_insert (additive)
create trigger fus_label_395086be_insert after insert on "commission_runs" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"run","key":"id","set":"\"fus_record_label_commission_closings_25e8dff4\"(m.\"run\")","table":"commission_closings"}');

-- step create:trigger:commission_runs.fus_label_395086be_update (additive)
create trigger fus_label_395086be_update after update of "number" on "commission_runs" for each row when (old."number" is distinct from new."number") execute function store_label_follow('{"fk":"run","key":"id","set":"\"fus_record_label_commission_closings_25e8dff4\"(m.\"run\")","table":"commission_closings"}');

-- step create:index:commission_closings.commission_closings__gin__242392e1 (additive)
create index "commission_closings__gin__242392e1" on "commission_closings" using gin (fus_search);

-- step create:trigger:commission_runs.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_runs" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"status":{"initial":"preparing","states":{"closed":{"to":[]},"draft":{"to":["preparing","closed"]},"preparing":{"to":["draft"]}}}}}');

-- step create:trigger:commission_runs.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "commission_runs" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"kind":["kind"],"note":["note"],"period":["period"],"prepared_at":["prepared_at"],"prepared_by":["prepared_by"],"status":["status"]},"key":["id"],"locks":[{"constraint":"commission_runs__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"status\" = ''closed''::text, false))"}],"parents":[],"states":{"status":{"initial":"preparing","states":{"closed":{"to":[]},"draft":{"to":["preparing","closed"]},"preparing":{"to":["draft"]}}}}}');

-- step create:trigger:commission_runs.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "commission_runs" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"kind":["kind"],"note":["note"],"period":["period"],"prepared_at":["prepared_at"],"prepared_by":["prepared_by"],"status":["status"]},"key":["id"],"locks":[{"constraint":"commission_runs__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"status\" = ''closed''::text, false))"}],"parents":[],"states":{"status":{"initial":"preparing","states":{"closed":{"to":[]},"draft":{"to":["preparing","closed"]},"preparing":{"to":["draft"]}}}}}');

-- step create:index:commission_runs.commission_runs__gin__242392e1 (additive)
create index "commission_runs__gin__242392e1" on "commission_runs" using gin (fus_search);

-- step create:trigger:commission_overrides.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_overrides" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:commission_overrides.commission_overrides__gin__242392e1 (additive)
create index "commission_overrides__gin__242392e1" on "commission_overrides" using gin (fus_search);

-- step create:index:commission_overrides.commission_overrides__ix__86756a06 (additive)
create index "commission_overrides__ix__86756a06" on "commission_overrides" ("period");

-- step create:trigger:commission_statements.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_statements" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:commission_statements.store_statement_rules_insert (additive)
create trigger store_statement_rules_insert after insert on "commission_statements" referencing new table as store_new for each statement execute function store_statement_rules('{"fields":{"adjustments":["adjustments"],"amount":["amount"],"carried_in":["carried_in"],"carried_out":["carried_out"],"currency":["currency"],"earned":["earned"],"invoices":["invoices"],"owner":["owner"],"run":["run"],"to_recover":["to_recover"],"unresolved":["unresolved"]},"key":["id"],"locks":[],"parents":[{"column":"run","key":"id","locks":[{"constraint":"commission_runs__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"status\" = ''closed''::text, false))"}],"relation":"statements","table":"commission_runs","type":"uuid"}],"states":{}}');

-- step create:trigger:commission_statements.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "commission_statements" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"adjustments":["adjustments"],"amount":["amount"],"carried_in":["carried_in"],"carried_out":["carried_out"],"currency":["currency"],"earned":["earned"],"invoices":["invoices"],"owner":["owner"],"run":["run"],"to_recover":["to_recover"],"unresolved":["unresolved"]},"key":["id"],"locks":[],"parents":[{"column":"run","key":"id","locks":[{"constraint":"commission_runs__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"status\" = ''closed''::text, false))"}],"relation":"statements","table":"commission_runs","type":"uuid"}],"states":{}}');

-- step create:trigger:commission_statements.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "commission_statements" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"adjustments":["adjustments"],"amount":["amount"],"carried_in":["carried_in"],"carried_out":["carried_out"],"currency":["currency"],"earned":["earned"],"invoices":["invoices"],"owner":["owner"],"run":["run"],"to_recover":["to_recover"],"unresolved":["unresolved"]},"key":["id"],"locks":[],"parents":[{"column":"run","key":"id","locks":[{"constraint":"commission_runs__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"status\" = ''closed''::text, false))"}],"relation":"statements","table":"commission_runs","type":"uuid"}],"states":{}}');

-- step create:trigger:commission_statements.store_search (additive)
create trigger store_search before insert or update of "owner" on "commission_statements" for each row execute function "fus_record_label_commission_statements_c5de8eab_row"();

-- step create:trigger:sys_user.fus_label_63099bdf_insert (additive)
create trigger fus_label_63099bdf_insert after insert on "sys_user" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"owner","key":"id","set":"\"fus_record_label_commission_statements_c5de8eab\"(m.\"owner\")","table":"commission_statements"}');

-- step create:trigger:sys_user.fus_label_63099bdf_update (additive)
create trigger fus_label_63099bdf_update after update of "name" on "sys_user" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"owner","key":"id","set":"\"fus_record_label_commission_statements_c5de8eab\"(m.\"owner\")","table":"commission_statements"}');

-- step create:index:commission_statements.commission_statements__gin__242392e1 (additive)
create index "commission_statements__gin__242392e1" on "commission_statements" using gin (fus_search);

-- step create:index:commission_statements.commission_statements__ix__08205a4e (additive)
create index "commission_statements__ix__08205a4e" on "commission_statements" ("owner", "currency");

-- step create:trigger:commission_lines.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_lines" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:commission_lines.commission_lines__gin__242392e1 (additive)
create index "commission_lines__gin__242392e1" on "commission_lines" using gin (fus_search);

-- step create:index:commission_lines.commission_lines__ix__972e250e (additive)
create index "commission_lines__ix__972e250e" on "commission_lines" ("period", "subject");

-- step create:trigger:credit_controls.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "credit_controls" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:credit_controls.store_search (additive)
create trigger store_search before insert or update of "source" on "credit_controls" for each row execute function "fus_record_label_credit_controls_da9bcaef_row"();

-- step create:trigger:sys_integration.fus_label_a63f9b7e_insert (additive)
create trigger fus_label_a63f9b7e_insert after insert on "sys_integration" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_credit_controls_da9bcaef\"(m.\"source\")","table":"credit_controls"}');

-- step create:trigger:sys_integration.fus_label_a63f9b7e_update (additive)
create trigger fus_label_a63f9b7e_update after update of "name" on "sys_integration" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_credit_controls_da9bcaef\"(m.\"source\")","table":"credit_controls"}');

-- step create:index:credit_controls.credit_controls__gin__242392e1 (additive)
create index "credit_controls__gin__242392e1" on "credit_controls" using gin (fus_search);

-- step create:trigger:credit_releases.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "credit_releases" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:credit_releases.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "credit_releases" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"approval_status":["approval_status"],"approved_fids":["approved_fids"],"approved_hashes":["approved_hashes"],"audit_asked_at":["audit_asked_at"],"bill_numbers":["bill_numbers"],"block_reasons":["block_reasons"],"currency":["currency"],"deliveries":["deliveries"],"delivery_amounts":["delivery_amounts"],"delivery_count":["delivery_count"],"external_code":["external_code"],"observed_at":["observed_at"],"party":["party"],"raise_from":["raise_from"],"raise_to":["raise_to"],"reason":["reason"],"released_at":["released_at"],"released_by":["released_by"],"route":["route"],"source":["source"],"source_status":["source_status"],"total_amount":["total_amount"]},"key":["id"],"locks":[{"constraint":"credit_releases__lock__a5d92722","except":[],"name":"applied_release","sql":"(coalesce(t.\"source_status\" = any(array[''released''::text, ''bypassed''::text]::text[]), false))"}],"parents":[],"states":{}}');

-- step create:trigger:credit_releases.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "credit_releases" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"approval_status":["approval_status"],"approved_fids":["approved_fids"],"approved_hashes":["approved_hashes"],"audit_asked_at":["audit_asked_at"],"bill_numbers":["bill_numbers"],"block_reasons":["block_reasons"],"currency":["currency"],"deliveries":["deliveries"],"delivery_amounts":["delivery_amounts"],"delivery_count":["delivery_count"],"external_code":["external_code"],"observed_at":["observed_at"],"party":["party"],"raise_from":["raise_from"],"raise_to":["raise_to"],"reason":["reason"],"released_at":["released_at"],"released_by":["released_by"],"route":["route"],"source":["source"],"source_status":["source_status"],"total_amount":["total_amount"]},"key":["id"],"locks":[{"constraint":"credit_releases__lock__a5d92722","except":[],"name":"applied_release","sql":"(coalesce(t.\"source_status\" = any(array[''released''::text, ''bypassed''::text]::text[]), false))"}],"parents":[],"states":{}}');

-- step create:index:credit_releases.credit_releases__gin__03ecf4ce (additive)
create index "credit_releases__gin__03ecf4ce" on "credit_releases" using gin ("block_reasons");

-- step create:index:credit_releases.credit_releases__gin__3fa506cf (additive)
create index "credit_releases__gin__3fa506cf" on "credit_releases" using gin ("approved_fids");

-- step create:trigger:credit_releases.store_search (additive)
create trigger store_search before insert or update of "bill_numbers", "party" on "credit_releases" for each row execute function "fus_record_label_credit_releases_f2fa9d57_row"();

-- step create:trigger:parties.fus_label_7cca55ae_insert (additive)
create trigger fus_label_7cca55ae_insert after insert on "parties" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"party","key":"id","set":"\"fus_record_label_credit_releases_f2fa9d57\"(m.\"bill_numbers\", m.\"party\")","table":"credit_releases"}');

-- step create:trigger:parties.fus_label_7cca55ae_update (additive)
create trigger fus_label_7cca55ae_update after update of "name" on "parties" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"party","key":"id","set":"\"fus_record_label_credit_releases_f2fa9d57\"(m.\"bill_numbers\", m.\"party\")","table":"credit_releases"}');

-- step create:index:credit_releases.credit_releases__gin__242392e1 (additive)
create index "credit_releases__gin__242392e1" on "credit_releases" using gin (fus_search);

-- step create:trigger:credit_release_orders.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "credit_release_orders" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:credit_release_orders.store_search (additive)
create trigger store_search before insert or update of "order" on "credit_release_orders" for each row execute function "fus_record_label_credit_release_orders_96021ec0_row"();

-- step create:trigger:orders.fus_label_f914447e_insert (additive)
create trigger fus_label_f914447e_insert after insert on "orders" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"order","key":"id","set":"\"fus_record_label_credit_release_orders_96021ec0\"(m.\"order\")","table":"credit_release_orders"}');

-- step create:trigger:orders.fus_label_f914447e_update (additive)
create trigger fus_label_f914447e_update after update of "number" on "orders" for each row when (old."number" is distinct from new."number") execute function store_label_follow('{"fk":"order","key":"id","set":"\"fus_record_label_credit_release_orders_96021ec0\"(m.\"order\")","table":"credit_release_orders"}');

-- step create:index:credit_release_orders.credit_release_orders__gin__242392e1 (additive)
create index "credit_release_orders__gin__242392e1" on "credit_release_orders" using gin (fus_search);

-- step create:trigger:kingdee_directories.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "kingdee_directories" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:kingdee_directories.kingdee_directories__gin__242392e1 (additive)
create index "kingdee_directories__gin__242392e1" on "kingdee_directories" using gin (fus_search);

-- step create:trigger:logistics_carriers.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "logistics_carriers" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:logistics_carriers.logistics_carriers__gin__242392e1 (additive)
create index "logistics_carriers__gin__242392e1" on "logistics_carriers" using gin (fus_search);

-- step create:trigger:orders.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "orders" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:orders.orders__gin__242392e1 (additive)
create index "orders__gin__242392e1" on "orders" using gin (fus_search);

-- step create:index:orders.orders__ix__cf002ad1 (additive)
create index "orders__ix__cf002ad1" on "orders" ("direction", "linked", "ordered_on");

-- step create:index:orders.orders__ix__4c0188a4 (additive)
create index "orders__ix__4c0188a4" on "orders" ("direction", "active", "ordered_on", "number");

-- step create:index:orders.orders__ix__0152d43f (additive)
create index "orders__ix__0152d43f" on "orders" ("party");

-- step create:index:orders.orders__ix__eb10cfe3 (additive)
create index "orders__ix__eb10cfe3" on "orders" ("owner");

-- step create:index:orders.orders__ix__b94d62d6 (additive)
create index "orders__ix__b94d62d6" on "orders" ("direction", "active", "linked");

-- step create:index:orders.orders__ix__ee8a2966 (additive)
create index "orders__ix__ee8a2966" on "orders" ("ledger", "kingdee_fid");

-- step create:trigger:activities.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "activities" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:activities.activities__gin__242392e1 (additive)
create index "activities__gin__242392e1" on "activities" using gin (fus_search);

-- step create:trigger:order_amendments.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "order_amendments" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:order_amendments.order_amendments__gin__242392e1 (additive)
create index "order_amendments__gin__242392e1" on "order_amendments" using gin (fus_search);

-- step create:index:order_amendments.order_amendments__ix__e16e6856 (additive)
create index "order_amendments__ix__e16e6856" on "order_amendments" ("order", "changed_on");

-- step create:trigger:order_files.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "order_files" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:order_files.order_files__gin__242392e1 (additive)
create index "order_files__gin__242392e1" on "order_files" using gin (fus_search);

-- step create:trigger:order_groups.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "order_groups" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:order_groups.order_groups__gin__242392e1 (additive)
create index "order_groups__gin__242392e1" on "order_groups" using gin (fus_search);

-- step create:index:order_groups.order_groups__ix__1ec17c20 (additive)
create index "order_groups__ix__1ec17c20" on "order_groups" ("order", "estimated_delivery_date");

-- step create:index:order_groups.order_groups__ix__c03cc21b (additive)
create index "order_groups__ix__c03cc21b" on "order_groups" ("estimated_delivery_date");

-- step create:trigger:order_lines.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "order_lines" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:order_lines.store_search (additive)
create trigger store_search before insert or update of "order", "product_name" on "order_lines" for each row execute function "fus_record_label_order_lines_087e507b_row"();

-- step create:trigger:orders.fus_label_bb23a954_insert (additive)
create trigger fus_label_bb23a954_insert after insert on "orders" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"order","key":"id","set":"\"fus_record_label_order_lines_087e507b\"(m.\"order\", m.\"product_name\")","table":"order_lines"}');

-- step create:trigger:orders.fus_label_bb23a954_update (additive)
create trigger fus_label_bb23a954_update after update of "number" on "orders" for each row when (old."number" is distinct from new."number") execute function store_label_follow('{"fk":"order","key":"id","set":"\"fus_record_label_order_lines_087e507b\"(m.\"order\", m.\"product_name\")","table":"order_lines"}');

-- step create:index:order_lines.order_lines__gin__242392e1 (additive)
create index "order_lines__gin__242392e1" on "order_lines" using gin (fus_search);

-- step create:index:order_lines.order_lines__ix__5eccff31 (additive)
create index "order_lines__ix__5eccff31" on "order_lines" ("product");

-- step create:index:order_lines.order_lines__ix__85c2a610 (additive)
create index "order_lines__ix__85c2a610" on "order_lines" ("remaining_quantity", "order");

-- step create:trigger:order_line_purchase_links.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "order_line_purchase_links" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:order_line_purchase_links.store_search (additive)
create trigger store_search before insert or update of "sales_line" on "order_line_purchase_links" for each row execute function "fus_record_label_order_line_purchase_li_02ec6e44_row"();

-- step create:trigger:order_lines.fus_label_76d8dd36_insert (additive)
create trigger fus_label_76d8dd36_insert after insert on "order_lines" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"sales_line","key":"id","set":"\"fus_record_label_order_line_purchase_li_02ec6e44\"(m.\"sales_line\")","table":"order_line_purchase_links"}');

-- step create:trigger:order_lines.fus_label_76d8dd36_update (additive)
create trigger fus_label_76d8dd36_update after update of "product_name" on "order_lines" for each row when (old."product_name" is distinct from new."product_name") execute function store_label_follow('{"fk":"sales_line","key":"id","set":"\"fus_record_label_order_line_purchase_li_02ec6e44\"(m.\"sales_line\")","table":"order_line_purchase_links"}');

-- step create:index:order_line_purchase_links.order_line_purchase_links__gin__242392e1 (additive)
create index "order_line_purchase_links__gin__242392e1" on "order_line_purchase_links" using gin (fus_search);

-- step create:index:order_line_purchase_links.order_line_purchase_links__ix__e4ed8d07 (additive)
create index "order_line_purchase_links__ix__e4ed8d07" on "order_line_purchase_links" ("sales_line");

-- step create:index:order_line_purchase_links.order_line_purchase_links__ix__c323e145 (additive)
create index "order_line_purchase_links__ix__c323e145" on "order_line_purchase_links" ("purchase_order");

-- step create:trigger:source_payments.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "source_payments" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:source_payments.source_payments__gin__242392e1 (additive)
create index "source_payments__gin__242392e1" on "source_payments" using gin (fus_search);

-- step create:index:source_payments.source_payments__ix__e47c665e (additive)
create index "source_payments__ix__e47c665e" on "source_payments" ("order", "active");

-- step create:index:source_payments.source_payments__ix__fa2c8615 (additive)
create index "source_payments__ix__fa2c8615" on "source_payments" ("invoice", "active");

-- step create:index:source_payments.source_payments__ix__e467c14d (additive)
create index "source_payments__ix__e467c14d" on "source_payments" ("active", "settled_on");

-- step create:trigger:transactions.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "transactions" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:transactions.transactions__gin__242392e1 (additive)
create index "transactions__gin__242392e1" on "transactions" using gin (fus_search);

-- step create:index:transactions.transactions__ix__5f6ee1ac (additive)
create index "transactions__ix__5f6ee1ac" on "transactions" ("order", "kind", "status");

-- step create:index:transactions.transactions__ix__dc86c79a (additive)
create index "transactions__ix__dc86c79a" on "transactions" ("kind", "status", "issued_on");

-- step create:index:transactions.transactions__ix__23b1880e (additive)
create index "transactions__ix__23b1880e" on "transactions" ("kind", "issued_on", "reference");

-- step create:index:transactions.transactions__ix__d9c4928e (additive)
create index "transactions__ix__d9c4928e" on "transactions" ("source", "reference");

-- step create:trigger:packagings.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "packagings" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:packagings.packagings__gin__242392e1 (additive)
create index "packagings__gin__242392e1" on "packagings" using gin (fus_search);

-- step create:trigger:parties.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "parties" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:parties.parties__gin__242392e1 (additive)
create index "parties__gin__242392e1" on "parties" using gin (fus_search);

-- step create:trigger:contacts.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "contacts" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:contacts.contacts__gin__242392e1 (additive)
create index "contacts__gin__242392e1" on "contacts" using gin (fus_search);

-- step create:trigger:credit_snapshots.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "credit_snapshots" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:credit_snapshots.store_search (additive)
create trigger store_search before insert or update of "party" on "credit_snapshots" for each row execute function "fus_record_label_credit_snapshots_e5948cc7_row"();

-- step create:trigger:parties.fus_label_3fc6bc35_insert (additive)
create trigger fus_label_3fc6bc35_insert after insert on "parties" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"party","key":"id","set":"\"fus_record_label_credit_snapshots_e5948cc7\"(m.\"party\")","table":"credit_snapshots"}');

-- step create:trigger:parties.fus_label_3fc6bc35_update (additive)
create trigger fus_label_3fc6bc35_update after update of "name" on "parties" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"party","key":"id","set":"\"fus_record_label_credit_snapshots_e5948cc7\"(m.\"party\")","table":"credit_snapshots"}');

-- step create:index:credit_snapshots.credit_snapshots__gin__242392e1 (additive)
create index "credit_snapshots__gin__242392e1" on "credit_snapshots" using gin (fus_search);

-- step create:index:credit_snapshots.credit_snapshots__ix__0152d43f (additive)
create index "credit_snapshots__ix__0152d43f" on "credit_snapshots" ("party");

-- step create:trigger:products.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "products" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:products.products__gin__242392e1 (additive)
create index "products__gin__242392e1" on "products" using gin (fus_search);

-- step create:trigger:pricing_floors.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "pricing_floors" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:pricing_floors.store_search (additive)
create trigger store_search before insert or update of "effective_on", "group_code", "product" on "pricing_floors" for each row execute function "fus_record_label_pricing_floors_32018f56_row"();

-- step create:trigger:products.fus_label_085ca8b4_insert (additive)
create trigger fus_label_085ca8b4_insert after insert on "products" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"product","key":"id","set":"\"fus_record_label_pricing_floors_32018f56\"(m.\"effective_on\", m.\"group_code\", m.\"product\")","table":"pricing_floors"}');

-- step create:trigger:products.fus_label_085ca8b4_update (additive)
create trigger fus_label_085ca8b4_update after update of "name" on "products" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"product","key":"id","set":"\"fus_record_label_pricing_floors_32018f56\"(m.\"effective_on\", m.\"group_code\", m.\"product\")","table":"pricing_floors"}');

-- step create:index:pricing_floors.pricing_floors__gin__242392e1 (additive)
create index "pricing_floors__gin__242392e1" on "pricing_floors" using gin (fus_search);

-- step create:index:pricing_floors.pricing_floors__ix__d80e6844 (additive)
create index "pricing_floors__ix__d80e6844" on "pricing_floors" ("group_code", "currency", "effective_on");

-- step create:trigger:stock_balance_history.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "stock_balance_history" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:stock_balance_history.stock_balance_history__gin__242392e1 (additive)
create index "stock_balance_history__gin__242392e1" on "stock_balance_history" using gin (fus_search);

-- step create:index:stock_balance_history.stock_balance_history__ix__3e870be3 (additive)
create index "stock_balance_history__ix__3e870be3" on "stock_balance_history" ("on_date");

-- step create:trigger:stock_snapshots.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "stock_snapshots" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:stock_snapshots.store_search (additive)
create trigger store_search before insert or update of "lot_number", "product", "warehouse" on "stock_snapshots" for each row execute function "fus_record_label_stock_snapshots_f5d856ac_row"();

-- step create:trigger:products.fus_label_f370197c_insert (additive)
create trigger fus_label_f370197c_insert after insert on "products" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"product","key":"id","set":"\"fus_record_label_stock_snapshots_f5d856ac\"(m.\"lot_number\", m.\"product\", m.\"warehouse\")","table":"stock_snapshots"}');

-- step create:trigger:products.fus_label_f370197c_update (additive)
create trigger fus_label_f370197c_update after update of "name" on "products" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"product","key":"id","set":"\"fus_record_label_stock_snapshots_f5d856ac\"(m.\"lot_number\", m.\"product\", m.\"warehouse\")","table":"stock_snapshots"}');

-- step create:trigger:warehouses.fus_label_bfeb4167_insert (additive)
create trigger fus_label_bfeb4167_insert after insert on "warehouses" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"warehouse","key":"id","set":"\"fus_record_label_stock_snapshots_f5d856ac\"(m.\"lot_number\", m.\"product\", m.\"warehouse\")","table":"stock_snapshots"}');

-- step create:trigger:warehouses.fus_label_bfeb4167_update (additive)
create trigger fus_label_bfeb4167_update after update of "name" on "warehouses" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"warehouse","key":"id","set":"\"fus_record_label_stock_snapshots_f5d856ac\"(m.\"lot_number\", m.\"product\", m.\"warehouse\")","table":"stock_snapshots"}');

-- step create:index:stock_snapshots.stock_snapshots__gin__242392e1 (additive)
create index "stock_snapshots__gin__242392e1" on "stock_snapshots" using gin (fus_search);

-- step create:index:stock_snapshots.stock_snapshots__ix__768118c5 (additive)
create index "stock_snapshots__ix__768118c5" on "stock_snapshots" ("product", "warehouse");

-- step create:trigger:settlements.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "settlements" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:settlements.settlements__gin__242392e1 (additive)
create index "settlements__gin__242392e1" on "settlements" using gin (fus_search);

-- step create:trigger:source_lot_costs.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "source_lot_costs" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:source_lot_costs.store_search (additive)
create trigger store_search before insert or update of "source" on "source_lot_costs" for each row execute function "fus_record_label_source_lot_costs_da9bcaef_row"();

-- step create:trigger:sys_integration.fus_label_f1d91e89_insert (additive)
create trigger fus_label_f1d91e89_insert after insert on "sys_integration" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_lot_costs_da9bcaef\"(m.\"source\")","table":"source_lot_costs"}');

-- step create:trigger:sys_integration.fus_label_f1d91e89_update (additive)
create trigger fus_label_f1d91e89_update after update of "name" on "sys_integration" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_lot_costs_da9bcaef\"(m.\"source\")","table":"source_lot_costs"}');

-- step create:index:source_lot_costs.source_lot_costs__gin__242392e1 (additive)
create index "source_lot_costs__gin__242392e1" on "source_lot_costs" using gin (fus_search);

-- step create:trigger:source_purchase_orders.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "source_purchase_orders" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:source_purchase_orders.store_search (additive)
create trigger store_search before insert or update of "period", "source" on "source_purchase_orders" for each row execute function "fus_record_label_source_purchase_orders_934a2312_row"();

-- step create:trigger:sys_integration.fus_label_0cc045ad_insert (additive)
create trigger fus_label_0cc045ad_insert after insert on "sys_integration" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_purchase_orders_934a2312\"(m.\"period\", m.\"source\")","table":"source_purchase_orders"}');

-- step create:trigger:sys_integration.fus_label_0cc045ad_update (additive)
create trigger fus_label_0cc045ad_update after update of "name" on "sys_integration" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_purchase_orders_934a2312\"(m.\"period\", m.\"source\")","table":"source_purchase_orders"}');

-- step create:index:source_purchase_orders.source_purchase_orders__gin__242392e1 (additive)
create index "source_purchase_orders__gin__242392e1" on "source_purchase_orders" using gin (fus_search);

-- step create:trigger:source_stock_commitments.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "source_stock_commitments" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:source_stock_commitments.store_search (additive)
create trigger store_search before insert or update of "source" on "source_stock_commitments" for each row execute function "fus_record_label_source_stock_commitmen_da9bcaef_row"();

-- step create:trigger:sys_integration.fus_label_0607de23_insert (additive)
create trigger fus_label_0607de23_insert after insert on "sys_integration" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_stock_commitmen_da9bcaef\"(m.\"source\")","table":"source_stock_commitments"}');

-- step create:trigger:sys_integration.fus_label_0607de23_update (additive)
create trigger fus_label_0607de23_update after update of "name" on "sys_integration" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"source","key":"id","set":"\"fus_record_label_source_stock_commitmen_da9bcaef\"(m.\"source\")","table":"source_stock_commitments"}');

-- step create:index:source_stock_commitments.source_stock_commitments__gin__242392e1 (additive)
create index "source_stock_commitments__gin__242392e1" on "source_stock_commitments" using gin (fus_search);

-- step create:trigger:trade_lines.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "trade_lines" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:trade_lines.trade_lines__gin__242392e1 (additive)
create index "trade_lines__gin__242392e1" on "trade_lines" using gin (fus_search);

-- step create:index:trade_lines.trade_lines__ix__9f3e5b5d (additive)
create index "trade_lines__ix__9f3e5b5d" on "trade_lines" ("direction", "kind", "dated_on");

-- step create:index:trade_lines.trade_lines__ix__4d0bb674 (additive)
create index "trade_lines__ix__4d0bb674" on "trade_lines" ("order");

-- step create:trigger:user_profiles.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "user_profiles" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:user_profiles.store_search (additive)
create trigger store_search before insert or update of "user_id" on "user_profiles" for each row execute function "fus_record_label_user_profiles_e67bcb90_row"();

-- step create:trigger:sys_user.fus_label_93927233_insert (additive)
create trigger fus_label_93927233_insert after insert on "sys_user" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"user_id","key":"id","set":"\"fus_record_label_user_profiles_e67bcb90\"(m.\"user_id\")","table":"user_profiles"}');

-- step create:trigger:sys_user.fus_label_93927233_update (additive)
create trigger fus_label_93927233_update after update of "name" on "sys_user" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"user_id","key":"id","set":"\"fus_record_label_user_profiles_e67bcb90\"(m.\"user_id\")","table":"user_profiles"}');

-- step create:index:user_profiles.user_profiles__gin__242392e1 (additive)
create index "user_profiles__gin__242392e1" on "user_profiles" using gin (fus_search);

-- step create:trigger:brand_assignments.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "brand_assignments" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:brand_assignments.store_search (additive)
create trigger store_search before insert or update of "brand" on "brand_assignments" for each row execute function "fus_record_label_brand_assignments_81c34d54_row"();

-- step create:trigger:brands.fus_label_b1ab9aef_insert (additive)
create trigger fus_label_b1ab9aef_insert after insert on "brands" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"brand","key":"id","set":"\"fus_record_label_brand_assignments_81c34d54\"(m.\"brand\")","table":"brand_assignments"}');

-- step create:trigger:brands.fus_label_b1ab9aef_update (additive)
create trigger fus_label_b1ab9aef_update after update of "name" on "brands" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"brand","key":"id","set":"\"fus_record_label_brand_assignments_81c34d54\"(m.\"brand\")","table":"brand_assignments"}');

-- step create:index:brand_assignments.brand_assignments__gin__242392e1 (additive)
create index "brand_assignments__gin__242392e1" on "brand_assignments" using gin (fus_search);

-- step create:trigger:warehouses.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "warehouses" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:warehouses.warehouses__gin__242392e1 (additive)
create index "warehouses__gin__242392e1" on "warehouses" using gin (fus_search);

-- step create:index:sys_api_key.sys_api_key__ix__c267c9e9 (additive)
create index "sys_api_key__ix__c267c9e9" on "sys_api_key" ("team");

-- step create:index:sys_api_key.sys_api_key__ix__6ae667f2 (additive)
create index "sys_api_key__ix__6ae667f2" on "sys_api_key" ("created_by");

-- step create:index:sys_conversation.sys_conversation__ix__20648086 (additive)
create index "sys_conversation__ix__20648086" on "sys_conversation" ("integration");

-- step create:index:sys_envoy_channel.sys_envoy_channel__ix__b97046cc (additive)
create index "sys_envoy_channel__ix__b97046cc" on "sys_envoy_channel" ("envoy");

-- step create:index:sys_envoy_channel.sys_envoy_channel__ix__20648086 (additive)
create index "sys_envoy_channel__ix__20648086" on "sys_envoy_channel" ("integration");

-- step create:index:sys_inbox.sys_inbox__ix__8be7dc72 (additive)
create index "sys_inbox__ix__8be7dc72" on "sys_inbox" ("instance");

-- step create:index:sys_integration.sys_integration__ix__eb10cfe3 (additive)
create index "sys_integration__ix__eb10cfe3" on "sys_integration" ("owner");

-- step create:index:sys_invitation.sys_invitation__ix__e7f1b36f (additive)
create index "sys_invitation__ix__e7f1b36f" on "sys_invitation" ("invited_by");

-- step create:index:sys_invitation.sys_invitation__ix__c267c9e9 (additive)
create index "sys_invitation__ix__c267c9e9" on "sys_invitation" ("team");

-- step create:index:sys_memory.sys_memory__ix__eb10cfe3 (additive)
create index "sys_memory__ix__eb10cfe3" on "sys_memory" ("owner");

-- step create:index:sys_memory.sys_memory__ix__66587853 (additive)
create index "sys_memory__ix__66587853" on "sys_memory" ("saved_by");

-- step create:index:sys_message.sys_message__ix__20648086 (additive)
create index "sys_message__ix__20648086" on "sys_message" ("integration");

-- step create:index:sys_outbox.sys_outbox__ix__8be7dc72 (additive)
create index "sys_outbox__ix__8be7dc72" on "sys_outbox" ("instance");

-- step create:index:sys_outbox.sys_outbox__ix__b99bf354 (additive)
create index "sys_outbox__ix__b99bf354" on "sys_outbox" ("writer");

-- step create:index:sys_session.sys_session__ix__fccf4300 (additive)
create index "sys_session__ix__fccf4300" on "sys_session" ("user");

-- step create:index:sys_session.sys_session__ix__8325fb86 (additive)
create index "sys_session__ix__8325fb86" on "sys_session" ("impersonated_by");

-- step create:index:sys_sync.sys_sync__ix__8be7dc72 (additive)
create index "sys_sync__ix__8be7dc72" on "sys_sync" ("instance");

-- step create:index:sys_sync_row.sys_sync_row__ix__8be7dc72 (additive)
create index "sys_sync_row__ix__8be7dc72" on "sys_sync_row" ("instance");

-- step create:index:sys_team.sys_team__ix__2c838e05 (additive)
create index "sys_team__ix__2c838e05" on "sys_team" ("parent");

-- step create:index:sys_user.sys_user__ix__c267c9e9 (additive)
create index "sys_user__ix__c267c9e9" on "sys_user" ("team");

-- step create:index:account_entries.account_entries__ix__7703c55b (additive)
create index "account_entries__ix__7703c55b" on "account_entries" ("source");

-- step create:index:account_entries.account_entries__ix__60bcb44d (additive)
create index "account_entries__ix__60bcb44d" on "account_entries" ("settlement");

-- step create:index:brands.brands__ix__7703c55b (additive)
create index "brands__ix__7703c55b" on "brands" ("source");

-- step create:index:selling_limits.selling_limits__ix__c267c9e9 (additive)
create index "selling_limits__ix__c267c9e9" on "selling_limits" ("team");

-- step create:index:commission_closings.commission_closings__ix__c3388c74 (additive)
create index "commission_closings__ix__c3388c74" on "commission_closings" ("run");

-- step create:index:commission_runs.commission_runs__ix__f8634572 (additive)
create index "commission_runs__ix__f8634572" on "commission_runs" ("prepared_by");

-- step create:index:commission_overrides.commission_overrides__ix__eb10cfe3 (additive)
create index "commission_overrides__ix__eb10cfe3" on "commission_overrides" ("owner");

-- step create:index:commission_overrides.commission_overrides__ix__4d0bb674 (additive)
create index "commission_overrides__ix__4d0bb674" on "commission_overrides" ("order");

-- step create:index:commission_statements.commission_statements__ix__c3388c74 (additive)
create index "commission_statements__ix__c3388c74" on "commission_statements" ("run");

-- step create:index:commission_statements.commission_statements__ix__eb10cfe3 (additive)
create index "commission_statements__ix__eb10cfe3" on "commission_statements" ("owner");

-- step create:index:commission_lines.commission_lines__ix__8e7d4d16 (additive)
create index "commission_lines__ix__8e7d4d16" on "commission_lines" ("statement");

-- step create:index:commission_lines.commission_lines__ix__4d0bb674 (additive)
create index "commission_lines__ix__4d0bb674" on "commission_lines" ("order");

-- step create:index:credit_controls.credit_controls__ix__7703c55b (additive)
create index "credit_controls__ix__7703c55b" on "credit_controls" ("source");

-- step create:index:credit_releases.credit_releases__ix__7703c55b (additive)
create index "credit_releases__ix__7703c55b" on "credit_releases" ("source");

-- step create:index:credit_releases.credit_releases__ix__0152d43f (additive)
create index "credit_releases__ix__0152d43f" on "credit_releases" ("party");

-- step create:index:credit_release_orders.credit_release_orders__ix__70da306a (additive)
create index "credit_release_orders__ix__70da306a" on "credit_release_orders" ("release");

-- step create:index:credit_release_orders.credit_release_orders__ix__4d0bb674 (additive)
create index "credit_release_orders__ix__4d0bb674" on "credit_release_orders" ("order");

-- step create:index:kingdee_directories.kingdee_directories__ix__7703c55b (additive)
create index "kingdee_directories__ix__7703c55b" on "kingdee_directories" ("source");

-- step create:index:orders.orders__ix__2cd2b421 (additive)
create index "orders__ix__2cd2b421" on "orders" ("warehouse");

-- step create:index:orders.orders__ix__84037284 (additive)
create index "orders__ix__84037284" on "orders" ("ledger");

-- step create:index:orders.orders__ix__fd4abb4c (additive)
create index "orders__ix__fd4abb4c" on "orders" ("payment_terms");

-- step create:index:orders.orders__ix__e1848275 (additive)
create index "orders__ix__e1848275" on "orders" ("contact");

-- step create:index:orders.orders__ix__6f2f6ce2 (additive)
create index "orders__ix__6f2f6ce2" on "orders" ("logistics_handler");

-- step create:index:orders.orders__ix__c6f1eedc (additive)
create index "orders__ix__c6f1eedc" on "orders" ("logistics_carrier");

-- step create:index:activities.activities__ix__4d0bb674 (additive)
create index "activities__ix__4d0bb674" on "activities" ("order");

-- step create:index:activities.activities__ix__eb10cfe3 (additive)
create index "activities__ix__eb10cfe3" on "activities" ("owner");

-- step create:index:order_amendments.order_amendments__ix__5eccff31 (additive)
create index "order_amendments__ix__5eccff31" on "order_amendments" ("product");

-- step create:index:order_amendments.order_amendments__ix__7703c55b (additive)
create index "order_amendments__ix__7703c55b" on "order_amendments" ("source");

-- step create:index:order_amendments.order_amendments__ix__4d0bb674 (additive)
create index "order_amendments__ix__4d0bb674" on "order_amendments" ("order");

-- step create:index:order_files.order_files__ix__4d0bb674 (additive)
create index "order_files__ix__4d0bb674" on "order_files" ("order");

-- step create:index:order_groups.order_groups__ix__4d0bb674 (additive)
create index "order_groups__ix__4d0bb674" on "order_groups" ("order");

-- step create:index:order_lines.order_lines__ix__4d0bb674 (additive)
create index "order_lines__ix__4d0bb674" on "order_lines" ("order");

-- step create:index:order_lines.order_lines__ix__f6e3a14c (additive)
create index "order_lines__ix__f6e3a14c" on "order_lines" ("group");

-- step create:index:order_lines.order_lines__ix__a8bdf93c (additive)
create index "order_lines__ix__a8bdf93c" on "order_lines" ("packaging");

-- step create:index:order_lines.order_lines__ix__c323e145 (additive)
create index "order_lines__ix__c323e145" on "order_lines" ("purchase_order");

-- step create:index:order_lines.order_lines__ix__e677b45f (additive)
create index "order_lines__ix__e677b45f" on "order_lines" ("purchase_order_line");

-- step create:index:order_line_purchase_links.order_line_purchase_links__ix__e677b45f (additive)
create index "order_line_purchase_links__ix__e677b45f" on "order_line_purchase_links" ("purchase_order_line");

-- step create:index:source_payments.source_payments__ix__7703c55b (additive)
create index "source_payments__ix__7703c55b" on "source_payments" ("source");

-- step create:index:source_payments.source_payments__ix__56cadccd (additive)
create index "source_payments__ix__56cadccd" on "source_payments" ("invoice");

-- step create:index:source_payments.source_payments__ix__4d0bb674 (additive)
create index "source_payments__ix__4d0bb674" on "source_payments" ("order");

-- step create:index:transactions.transactions__ix__7703c55b (additive)
create index "transactions__ix__7703c55b" on "transactions" ("source");

-- step create:index:transactions.transactions__ix__4d0bb674 (additive)
create index "transactions__ix__4d0bb674" on "transactions" ("order");

-- step create:index:packagings.packagings__ix__7703c55b (additive)
create index "packagings__ix__7703c55b" on "packagings" ("source");

-- step create:index:parties.parties__ix__7703c55b (additive)
create index "parties__ix__7703c55b" on "parties" ("source");

-- step create:index:contacts.contacts__ix__0152d43f (additive)
create index "contacts__ix__0152d43f" on "contacts" ("party");

-- step create:index:credit_snapshots.credit_snapshots__ix__7703c55b (additive)
create index "credit_snapshots__ix__7703c55b" on "credit_snapshots" ("source");

-- step create:index:products.products__ix__11900a50 (additive)
create index "products__ix__11900a50" on "products" ("brand");

-- step create:index:products.products__ix__7703c55b (additive)
create index "products__ix__7703c55b" on "products" ("source");

-- step create:index:pricing_floors.pricing_floors__ix__5eccff31 (additive)
create index "pricing_floors__ix__5eccff31" on "pricing_floors" ("product");

-- step create:index:stock_balance_history.stock_balance_history__ix__7703c55b (additive)
create index "stock_balance_history__ix__7703c55b" on "stock_balance_history" ("source");

-- step create:index:stock_balance_history.stock_balance_history__ix__5eccff31 (additive)
create index "stock_balance_history__ix__5eccff31" on "stock_balance_history" ("product");

-- step create:index:stock_snapshots.stock_snapshots__ix__7703c55b (additive)
create index "stock_snapshots__ix__7703c55b" on "stock_snapshots" ("source");

-- step create:index:stock_snapshots.stock_snapshots__ix__5eccff31 (additive)
create index "stock_snapshots__ix__5eccff31" on "stock_snapshots" ("product");

-- step create:index:stock_snapshots.stock_snapshots__ix__2cd2b421 (additive)
create index "stock_snapshots__ix__2cd2b421" on "stock_snapshots" ("warehouse");

-- step create:index:settlements.settlements__ix__7703c55b (additive)
create index "settlements__ix__7703c55b" on "settlements" ("source");

-- step create:index:source_lot_costs.source_lot_costs__ix__7703c55b (additive)
create index "source_lot_costs__ix__7703c55b" on "source_lot_costs" ("source");

-- step create:index:source_purchase_orders.source_purchase_orders__ix__7703c55b (additive)
create index "source_purchase_orders__ix__7703c55b" on "source_purchase_orders" ("source");

-- step create:index:source_stock_commitments.source_stock_commitments__ix__7703c55b (additive)
create index "source_stock_commitments__ix__7703c55b" on "source_stock_commitments" ("source");

-- step create:index:trade_lines.trade_lines__ix__7703c55b (additive)
create index "trade_lines__ix__7703c55b" on "trade_lines" ("source");

-- step create:index:trade_lines.trade_lines__ix__0152d43f (additive)
create index "trade_lines__ix__0152d43f" on "trade_lines" ("party");

-- step create:index:trade_lines.trade_lines__ix__5eccff31 (additive)
create index "trade_lines__ix__5eccff31" on "trade_lines" ("product");

-- step create:index:user_profiles.user_profiles__ix__07a01ee1 (additive)
create index "user_profiles__ix__07a01ee1" on "user_profiles" ("user_id");

-- step create:index:brand_assignments.brand_assignments__ix__e7b09326 (additive)
create index "brand_assignments__ix__e7b09326" on "brand_assignments" ("profile");

-- step create:index:brand_assignments.brand_assignments__ix__11900a50 (additive)
create index "brand_assignments__ix__11900a50" on "brand_assignments" ("brand");

-- step create:index:warehouses.warehouses__ix__7703c55b (additive)
create index "warehouses__ix__7703c55b" on "warehouses" ("source");

-- step create:history:current (additive)
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_assignments','brands','check_alerts','commercial_settings','commission_closings','commission_lines','commission_overrides','commission_rules','commission_runs','commission_statements','contacts','credit_controls','credit_release_orders','credit_releases','credit_snapshots','document_templates','kingdee_directories','logistics_carriers','order_amendments','order_files','order_groups','order_line_purchase_links','order_lines','orders','packagings','parties','pricing_floors','products','selling_limits','settlements','source_lot_costs','source_payments','source_purchase_orders','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));

-- step create:engine:audit:account_entries (additive)
drop trigger if exists fus_audit on "account_entries";
create trigger fus_audit after insert or update or delete on "account_entries" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["party","parties"],["settlement","settlements"],["source","sys_integration"]]');

-- step create:engine:audit:brands (additive)
drop trigger if exists fus_audit on "brands";
create trigger fus_audit after insert or update or delete on "brands" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:check_alerts (additive)
drop trigger if exists fus_audit on "check_alerts";
create trigger fus_audit after insert or update or delete on "check_alerts" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');

-- step create:engine:audit:commercial_settings (additive)
drop trigger if exists fus_audit on "commercial_settings";
create trigger fus_audit after insert or update or delete on "commercial_settings" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');

-- step create:engine:audit:commission_rules (additive)
drop trigger if exists fus_audit on "commission_rules";
create trigger fus_audit after insert or update or delete on "commission_rules" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');

-- step create:engine:audit:document_templates (additive)
drop trigger if exists fus_audit on "document_templates";
create trigger fus_audit after insert or update or delete on "document_templates" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');

-- step create:engine:audit:selling_limits (additive)
drop trigger if exists fus_audit on "selling_limits";
create trigger fus_audit after insert or update or delete on "selling_limits" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["team","sys_team"]]');

-- step create:engine:audit:commission_closings (additive)
drop trigger if exists fus_audit on "commission_closings";
create trigger fus_audit after insert or update or delete on "commission_closings" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["run","commission_runs"]]');

-- step create:engine:audit:commission_runs (additive)
drop trigger if exists fus_audit on "commission_runs";
create trigger fus_audit after insert or update or delete on "commission_runs" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["prepared_by","sys_user"]]');

-- step create:engine:audit:commission_overrides (additive)
drop trigger if exists fus_audit on "commission_overrides";
create trigger fus_audit after insert or update or delete on "commission_overrides" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["owner","sys_user"]]');

-- step create:engine:audit:commission_statements (additive)
drop trigger if exists fus_audit on "commission_statements";
create trigger fus_audit after insert or update or delete on "commission_statements" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["run","commission_runs"]]','[["owner","sys_user"],["run","commission_runs"]]');

-- step create:engine:audit:commission_lines (additive)
drop trigger if exists fus_audit on "commission_lines";
create trigger fus_audit after insert or update or delete on "commission_lines" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["statement","commission_statements"]]','[["order","orders"],["statement","commission_statements"]]');

-- step create:engine:audit:credit_controls (additive)
drop trigger if exists fus_audit on "credit_controls";
create trigger fus_audit after insert or update or delete on "credit_controls" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:credit_releases (additive)
drop trigger if exists fus_audit on "credit_releases";
create trigger fus_audit after insert or update or delete on "credit_releases" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["party","parties"],["source","sys_integration"]]');

-- step create:engine:audit:credit_release_orders (additive)
drop trigger if exists fus_audit on "credit_release_orders";
create trigger fus_audit after insert or update or delete on "credit_release_orders" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["release","credit_releases"]]');

-- step create:engine:audit:kingdee_directories (additive)
drop trigger if exists fus_audit on "kingdee_directories";
create trigger fus_audit after insert or update or delete on "kingdee_directories" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:logistics_carriers (additive)
drop trigger if exists fus_audit on "logistics_carriers";
create trigger fus_audit after insert or update or delete on "logistics_carriers" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');

-- step create:engine:audit:orders (additive)
drop trigger if exists fus_audit on "orders";
create trigger fus_audit after insert or update or delete on "orders" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["contact","contacts"],["ledger","sys_integration"],["logistics_carrier","logistics_carriers"],["logistics_handler","sys_user"],["owner","sys_user"],["party","parties"],["payment_terms","settlements"],["warehouse","warehouses"]]');

-- step create:engine:audit:activities (additive)
drop trigger if exists fus_audit on "activities";
create trigger fus_audit after insert or update or delete on "activities" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["owner","sys_user"]]');

-- step create:engine:audit:order_amendments (additive)
drop trigger if exists fus_audit on "order_amendments";
create trigger fus_audit after insert or update or delete on "order_amendments" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["product","products"],["source","sys_integration"]]');

-- step create:engine:audit:order_files (additive)
drop trigger if exists fus_audit on "order_files";
create trigger fus_audit after insert or update or delete on "order_files" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"]]');

-- step create:engine:audit:order_groups (additive)
drop trigger if exists fus_audit on "order_groups";
create trigger fus_audit after insert or update or delete on "order_groups" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["order","orders"]]','[["order","orders"]]');

-- step create:engine:audit:order_lines (additive)
drop trigger if exists fus_audit on "order_lines";
create trigger fus_audit after insert or update or delete on "order_lines" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["order","orders"]]','[["group","order_groups"],["order","orders"],["packaging","packagings"],["product","products"],["purchase_order","orders"],["purchase_order_line","order_lines"]]');

-- step create:engine:audit:order_line_purchase_links (additive)
drop trigger if exists fus_audit on "order_line_purchase_links";
create trigger fus_audit after insert or update or delete on "order_line_purchase_links" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["sales_line","order_lines"]]','[["purchase_order","orders"],["purchase_order_line","order_lines"],["sales_line","order_lines"]]');

-- step create:engine:audit:source_payments (additive)
drop trigger if exists fus_audit on "source_payments";
create trigger fus_audit after insert or update or delete on "source_payments" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["invoice","transactions"],["order","orders"],["source","sys_integration"]]');

-- step create:engine:audit:transactions (additive)
drop trigger if exists fus_audit on "transactions";
create trigger fus_audit after insert or update or delete on "transactions" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["source","sys_integration"]]');

-- step create:engine:audit:packagings (additive)
drop trigger if exists fus_audit on "packagings";
create trigger fus_audit after insert or update or delete on "packagings" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:parties (additive)
drop trigger if exists fus_audit on "parties";
create trigger fus_audit after insert or update or delete on "parties" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:contacts (additive)
drop trigger if exists fus_audit on "contacts";
create trigger fus_audit after insert or update or delete on "contacts" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["party","parties"]]');

-- step create:engine:audit:credit_snapshots (additive)
drop trigger if exists fus_audit on "credit_snapshots";
create trigger fus_audit after insert or update or delete on "credit_snapshots" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["party","parties"],["source","sys_integration"]]');

-- step create:engine:audit:products (additive)
drop trigger if exists fus_audit on "products";
create trigger fus_audit after insert or update or delete on "products" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["brand","brands"],["source","sys_integration"]]');

-- step create:engine:audit:pricing_floors (additive)
drop trigger if exists fus_audit on "pricing_floors";
create trigger fus_audit after insert or update or delete on "pricing_floors" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["product","products"]]');

-- step create:engine:audit:stock_balance_history (additive)
drop trigger if exists fus_audit on "stock_balance_history";
create trigger fus_audit after insert or update or delete on "stock_balance_history" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["product","products"],["source","sys_integration"]]');

-- step create:engine:audit:stock_snapshots (additive)
drop trigger if exists fus_audit on "stock_snapshots";
create trigger fus_audit after insert or update or delete on "stock_snapshots" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["product","products"],["source","sys_integration"],["warehouse","warehouses"]]');

-- step create:engine:audit:settlements (additive)
drop trigger if exists fus_audit on "settlements";
create trigger fus_audit after insert or update or delete on "settlements" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:source_lot_costs (additive)
drop trigger if exists fus_audit on "source_lot_costs";
create trigger fus_audit after insert or update or delete on "source_lot_costs" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:source_purchase_orders (additive)
drop trigger if exists fus_audit on "source_purchase_orders";
create trigger fus_audit after insert or update or delete on "source_purchase_orders" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:source_stock_commitments (additive)
drop trigger if exists fus_audit on "source_stock_commitments";
create trigger fus_audit after insert or update or delete on "source_stock_commitments" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:trade_lines (additive)
drop trigger if exists fus_audit on "trade_lines";
create trigger fus_audit after insert or update or delete on "trade_lines" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["party","parties"],["product","products"],["source","sys_integration"]]');

-- step create:engine:audit:user_profiles (additive)
drop trigger if exists fus_audit on "user_profiles";
create trigger fus_audit after insert or update or delete on "user_profiles" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["user_id","sys_user"]]');

-- step create:engine:audit:brand_assignments (additive)
drop trigger if exists fus_audit on "brand_assignments";
create trigger fus_audit after insert or update or delete on "brand_assignments" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["profile","user_profiles"]]','[["brand","brands"],["profile","user_profiles"]]');

-- step create:engine:audit:warehouses (additive)
drop trigger if exists fus_audit on "warehouses";
create trigger fus_audit after insert or update or delete on "warehouses" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');
