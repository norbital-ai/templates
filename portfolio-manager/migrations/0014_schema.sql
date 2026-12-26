-- 0014_schema.sql: 15 step(s), from 179981e4c1af9141feb952cbf7c12649f2356bd0c643766ad449c87606c39824 to ee82d68ae9fdec6a6ad27c9aee07cd3173b304d9e79265bb1fdff5c32be92f51.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:holding.holding__ck__d3f0b237 (additive)
-- operational risk: access-exclusive-lock
alter table "holding" drop constraint if exists "holding__ck__d3f0b237";

-- step drop:constraint:holding.holding__ck__944ade76 (additive)
-- operational risk: access-exclusive-lock
alter table "holding" drop constraint if exists "holding__ck__944ade76";

-- step drop:constraint:report.report__ck__5c5adf28 (additive)
-- operational risk: access-exclusive-lock
alter table "report" drop constraint if exists "report__ck__5c5adf28";

-- step drop:constraint:report.report__ck__648ea040 (additive)
-- operational risk: access-exclusive-lock
alter table "report" drop constraint if exists "report__ck__648ea040";

-- step drop:default:holding.market_value (additive)
-- operational risk: access-exclusive-lock
alter table "holding" alter column "market_value" drop default;

-- step replace:history:schema:holding (additive)
select fus_history_register('holding','{"audit":true,"check":{"fx_rate_positive":{"or":[{"fx_rate":{"is_null":true}},{"fx_rate":{"gt":"0"}}]},"loan_is_owed":{"or":[{"asset_class":{"ne":"loan"}},{"value_base":{"lte":"0"}}]}},"fields":{"accrued_interest":{"kind":"decimal","optional":true,"scale":2},"asset_class":{"default":"equity","kind":"enum","values":["equity","structured","fund","bond","metal","cash","loan","other"]},"avg_cost":{"kind":"decimal","optional":true,"scale":4},"change_1m_pct":{"kind":"decimal","optional":true,"scale":2},"change_1w_pct":{"kind":"decimal","optional":true,"scale":2},"change_1y_pct":{"kind":"decimal","optional":true,"scale":2},"cost_value":{"kind":"decimal","optional":true,"scale":2},"currency":{"kind":"currency"},"detail":{"kind":"text","optional":true},"documents":{"accept":["application/pdf","image/png","image/jpeg","text/csv"],"kind":"file","many":true,"max":"32MiB","optional":true},"from_high_pct":{"kind":"decimal","optional":true,"scale":2},"fx_rate":{"kind":"decimal","optional":true,"scale":6},"insights":{"fields":{"headline":{"kind":"text"},"source_name":{"kind":"text","optional":true},"url":{"format":"url","kind":"text"}},"key":"url","kind":"object","many":true,"optional":true},"instrument":{"kind":"text"},"isin":{"kind":"text","optional":true},"live_change_pct":{"kind":"decimal","optional":true,"scale":2},"live_price":{"kind":"decimal","optional":true,"scale":4},"live_value_base":{"kind":"decimal","optional":true,"scale":2},"market_value":{"kind":"decimal","scale":2},"money_flow":{"kind":"decimal","optional":true,"scale":2},"movement":{"kind":"enum","optional":true,"values":["surge","active","normal","quiet"]},"pnl_history":{"fields":{"date":{"kind":"date"},"pnl":{"kind":"decimal","scale":2},"pnl_pct":{"kind":"decimal","optional":true,"scale":2}},"key":"date","kind":"object","many":true,"optional":true},"pressure":{"kind":"enum","optional":true,"values":["buying","balanced","selling"]},"price_date":{"kind":"date","optional":true},"price_updated_at":{"kind":"instant","optional":true},"quantity":{"default":1,"kind":"decimal","scale":4},"quote_basis":{"fields":{"base_currency":{"kind":"text"},"currency":{"kind":"text"},"observed_at":{"kind":"instant","optional":true},"source":{"kind":"text"}},"kind":"object","optional":true},"research_at":{"kind":"instant","optional":true},"research_direction":{"kind":"text","optional":true},"research_summary":{"format":"markdown","kind":"text","optional":true},"risk_rating":{"kind":"int","max":5,"min":1,"optional":true},"rsi":{"kind":"decimal","optional":true,"scale":2},"sources":{"fields":{"label":{"kind":"text"},"url":{"format":"url","kind":"text"}},"key":"url","kind":"object","many":true,"optional":true},"statement_base_currency":{"kind":"currency","optional":true},"symbol":{"kind":"text","optional":true},"trend":{"kind":"enum","optional":true,"values":["up","sideways","down"]},"unit_price":{"kind":"decimal","optional":true,"scale":4},"unrealised_pl":{"kind":"decimal","optional":true,"scale":2},"value_base":{"kind":"decimal","scale":2},"volatility_pct":{"kind":"decimal","optional":true,"scale":2},"volume_ratio":{"kind":"decimal","optional":true,"scale":2}},"record_label":"record.instrument","search":{"text":["instrument","symbol","detail","research_direction","research_summary"]},"unique":[{"fields":["instrument","currency"],"import_key":true,"name":"holding_key"}]}'::jsonb);

-- step replace:history:schema:report (additive)
select fus_history_register('report','{"audit":true,"fields":{"allocation":{"fields":{"label":{"kind":"text"},"value":{"kind":"decimal","scale":2},"weight":{"kind":"decimal","scale":2}},"key":"label","kind":"object","many":true,"optional":true},"base_currency":{"kind":"currency"},"cash":{"kind":"decimal","scale":2},"day_change":{"kind":"decimal","optional":true,"scale":2},"exposure":{"fields":{"currency":{"kind":"text"},"value":{"kind":"decimal","scale":2},"weight":{"kind":"decimal","scale":2}},"key":"currency","kind":"object","many":true,"optional":true},"for_date":{"kind":"date"},"fx_used":{"fields":{"pair":{"kind":"text"},"rate":{"kind":"decimal","scale":6}},"key":"pair","kind":"object","many":true,"optional":true},"headline":{"format":"markdown","kind":"text"},"invested":{"kind":"decimal","scale":2},"liabilities":{"kind":"decimal","scale":2},"market_view":{"format":"markdown","kind":"text","optional":true},"markets":{"fields":{"change_1m_pct":{"kind":"decimal","optional":true,"scale":2},"change_1w_pct":{"kind":"decimal","optional":true,"scale":2},"change_1y_pct":{"kind":"decimal","optional":true,"scale":2},"change_pct":{"kind":"decimal","optional":true,"scale":2},"instrument":{"kind":"text"},"level":{"kind":"decimal","scale":2},"pressure":{"kind":"enum","optional":true,"values":["buying","balanced","selling"]},"symbol":{"kind":"text"},"trend":{"kind":"enum","optional":true,"values":["up","sideways","down"]}},"key":"symbol","kind":"object","many":true,"optional":true},"net_assets":{"kind":"decimal","scale":2},"positions":{"fields":{"analysis":{"format":"markdown","kind":"text","optional":true},"call":{"kind":"enum","optional":true,"values":["buy","sell","hold","watch"]},"change_pct":{"kind":"decimal","optional":true,"scale":2},"confidence":{"kind":"decimal","optional":true,"scale":2},"currency":{"kind":"currency"},"headline":{"kind":"text","optional":true},"holding_id":{"kind":"text"},"instrument":{"kind":"text"},"pnl":{"kind":"decimal","optional":true,"scale":2},"pnl_pct":{"kind":"decimal","optional":true,"scale":2},"symbol":{"kind":"text","optional":true},"value":{"kind":"decimal","scale":2},"weight":{"kind":"decimal","scale":2}},"key":"holding_id","kind":"object","many":true,"optional":true},"sources":{"fields":{"at":{"kind":"instant"},"publisher":{"kind":"text"},"title":{"kind":"text"},"url":{"format":"url","kind":"text"}},"key":"url","kind":"object","many":true,"optional":true},"summary":{"format":"markdown","kind":"text"},"unrealised_pl":{"kind":"decimal","optional":true,"scale":2},"warnings":{"fields":{"category":{"kind":"enum","values":["fx","quote","benchmark","research","model","delivery"]},"message":{"kind":"text"},"subject":{"kind":"text"}},"kind":"object","many":true,"optional":true}},"record_label":"''Portfolio report · '' + string(record.for_date)","search":{"text":["headline","summary","market_view"]},"unique":[{"fields":["for_date"],"name":"one_per_day"}]}'::jsonb);

-- step replace:history:schema:report_subscription (additive)
select fus_history_register('report_subscription','{"audit":true,"fields":{"user":{"kind":"ref","to":"sys_user"}},"record_label":"record.user.name","unique":[{"fields":["user"],"name":"one_per_user"}]}'::jsonb);

-- step create:column:holding.statement_base_currency (additive)
-- operational risk: access-exclusive-lock
alter table "holding" add column "statement_base_currency" text;
update "holding" set "statement_base_currency" = coalesce((select "base_currency" from "portfolio_settings" limit 1), 'USD') where "statement_base_currency" is null;

-- step data:holding.sources (data)
-- hazard: the shape of holding.sources changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over holding); the check below counts the rows the new shape still refuses.
update "holding" h
set "sources" = (
	select coalesce(jsonb_agg(elem), '[]'::jsonb)
	from jsonb_array_elements(h."sources") as elem
	where jsonb_typeof(elem->'url') = 'string'
		and (elem->>'url') ~ '^https?://\S+$'
)
where h."sources" is not null
	and jsonb_typeof(h."sources") = 'array'
	and exists (
		select 1 from jsonb_array_elements(h."sources") as elem
		where jsonb_typeof(elem->'url') is distinct from 'string'
			or (elem->>'url') !~ '^https?://\S+$'
	);
-- step check:holding.sources (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "holding" where "sources" is not null and store_json_valid("sources", ''{"fields":{"label":{"kind":"text"},"url":{"format":"url","kind":"text"}},"key":"url","kind":"object","many":true,"optional":true}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of holding.sources refuses % existing row(s)', n; end if;
end $store$;

-- step data:holding.insights (data)
-- hazard: the shape of holding.insights changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over holding); the check below counts the rows the new shape still refuses.
update "holding" h
set "insights" = (
	select coalesce(jsonb_agg(elem), '[]'::jsonb)
	from jsonb_array_elements(h."insights") as elem
	where jsonb_typeof(elem->'url') = 'string'
		and (elem->>'url') ~ '^https?://\S+$'
)
where h."insights" is not null
	and jsonb_typeof(h."insights") = 'array'
	and exists (
		select 1 from jsonb_array_elements(h."insights") as elem
		where jsonb_typeof(elem->'url') is distinct from 'string'
			or (elem->>'url') !~ '^https?://\S+$'
	);
-- step check:holding.insights (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "holding" where "insights" is not null and store_json_valid("insights", ''{"fields":{"headline":{"kind":"text"},"source_name":{"kind":"text","optional":true},"url":{"format":"url","kind":"text"}},"key":"url","kind":"object","many":true,"optional":true}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of holding.insights refuses % existing row(s)', n; end if;
end $store$;

-- step data:report.markets (data)
-- hazard: the shape of report.markets changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over report); the check below counts the rows the new shape still refuses.
update "report" r
set "markets" = (
	select coalesce(
		jsonb_agg(
			case
				when elem ? 'symbol' then elem
				else elem || jsonb_build_object('symbol', coalesce(elem->>'instrument', 'unknown'))
			end
		),
		'[]'::jsonb
	)
	from jsonb_array_elements(r."markets") as elem
)
where r."markets" is not null
	and exists (
		select 1 from jsonb_array_elements(r."markets") as elem
		where not (elem ? 'symbol')
	);
-- step check:report.markets (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "report" where "markets" is not null and store_json_valid("markets", ''{"fields":{"change_1m_pct":{"kind":"decimal","optional":true,"scale":2},"change_1w_pct":{"kind":"decimal","optional":true,"scale":2},"change_1y_pct":{"kind":"decimal","optional":true,"scale":2},"change_pct":{"kind":"decimal","optional":true,"scale":2},"instrument":{"kind":"text"},"level":{"kind":"decimal","scale":2},"pressure":{"kind":"enum","optional":true,"values":["buying","balanced","selling"]},"symbol":{"kind":"text"},"trend":{"kind":"enum","optional":true,"values":["up","sideways","down"]}},"key":"symbol","kind":"object","many":true,"optional":true}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of report.markets refuses % existing row(s)', n; end if;
end $store$;

-- step data:report.positions (data)
-- hazard: the shape of report.positions changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over report); the check below counts the rows the new shape still refuses.
update "report" r
set "positions" = (
	select coalesce(
		jsonb_agg(
			elem
			|| case
				when elem ? 'holding_id' then '{}'::jsonb
				else jsonb_build_object(
					'holding_id',
					coalesce(
						(select h.id::text from "holding" h where h."instrument" = elem->>'instrument' order by h.id limit 1),
						elem->>'instrument',
						'unknown'
					)
				)
			end
			|| case
				when elem ? 'currency' then '{}'::jsonb
				else jsonb_build_object(
					'currency',
					coalesce(
						(select h."currency" from "holding" h where h."instrument" = elem->>'instrument' order by h.id limit 1),
						r."base_currency"
					)
				)
			end
		),
		'[]'::jsonb
	)
	from jsonb_array_elements(r."positions") as elem
)
where r."positions" is not null
	and exists (
		select 1 from jsonb_array_elements(r."positions") as elem
		where not (elem ? 'holding_id') or not (elem ? 'currency')
	);
-- step check:report.positions (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "report" where "positions" is not null and store_json_valid("positions", ''{"fields":{"analysis":{"format":"markdown","kind":"text","optional":true},"call":{"kind":"enum","optional":true,"values":["buy","sell","hold","watch"]},"change_pct":{"kind":"decimal","optional":true,"scale":2},"confidence":{"kind":"decimal","optional":true,"scale":2},"currency":{"kind":"currency"},"headline":{"kind":"text","optional":true},"holding_id":{"kind":"text"},"instrument":{"kind":"text"},"pnl":{"kind":"decimal","optional":true,"scale":2},"pnl_pct":{"kind":"decimal","optional":true,"scale":2},"symbol":{"kind":"text","optional":true},"value":{"kind":"decimal","scale":2},"weight":{"kind":"decimal","scale":2}},"key":"holding_id","kind":"object","many":true,"optional":true}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of report.positions refuses % existing row(s)', n; end if;
end $store$;

-- step create:constraint:holding.holding__ck__39176a7e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "holding" where ("statement_base_currency" ~ ''^[A-Z]{3}$'') is false' into n;
	if n > 0 then raise exception 'holding__ck__39176a7e refuses % existing row(s)', n; end if;
end $store$;
alter table "holding" add constraint "holding__ck__39176a7e" check ("statement_base_currency" ~ '^[A-Z]{3}$');

-- step create:constraint:holding.holding__ck__ef68fdaa (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "holding" where (("sources" is null or store_json_valid("sources", ''{"fields":{"label":{"kind":"text"},"url":{"format":"url","kind":"text"}},"key":"url","kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'holding__ck__ef68fdaa refuses % existing row(s)', n; end if;
end $store$;
alter table "holding" add constraint "holding__ck__ef68fdaa" check (("sources" is null or store_json_valid("sources", '{"fields":{"label":{"kind":"text"},"url":{"format":"url","kind":"text"}},"key":"url","kind":"object","many":true,"optional":true}'::jsonb) is true));

-- step create:constraint:holding.holding__ck__8fe984dd (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "holding" where (("insights" is null or store_json_valid("insights", ''{"fields":{"headline":{"kind":"text"},"source_name":{"kind":"text","optional":true},"url":{"format":"url","kind":"text"}},"key":"url","kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'holding__ck__8fe984dd refuses % existing row(s)', n; end if;
end $store$;
alter table "holding" add constraint "holding__ck__8fe984dd" check (("insights" is null or store_json_valid("insights", '{"fields":{"headline":{"kind":"text"},"source_name":{"kind":"text","optional":true},"url":{"format":"url","kind":"text"}},"key":"url","kind":"object","many":true,"optional":true}'::jsonb) is true));

-- step create:constraint:holding.holding__ck__819cebad (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "holding" where (("fx_rate" is null or coalesce("fx_rate" > ''0''::numeric, false))) is false' into n;
	if n > 0 then raise exception 'holding__ck__819cebad refuses % existing row(s)', n; end if;
end $store$;
alter table "holding" add constraint "holding__ck__819cebad" check (("fx_rate" is null or coalesce("fx_rate" > '0'::numeric, false)));

-- step create:constraint:report.report__ck__c4483971 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "report" where (("markets" is null or store_json_valid("markets", ''{"fields":{"change_1m_pct":{"kind":"decimal","optional":true,"scale":2},"change_1w_pct":{"kind":"decimal","optional":true,"scale":2},"change_1y_pct":{"kind":"decimal","optional":true,"scale":2},"change_pct":{"kind":"decimal","optional":true,"scale":2},"instrument":{"kind":"text"},"level":{"kind":"decimal","scale":2},"pressure":{"kind":"enum","optional":true,"values":["buying","balanced","selling"]},"symbol":{"kind":"text"},"trend":{"kind":"enum","optional":true,"values":["up","sideways","down"]}},"key":"symbol","kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'report__ck__c4483971 refuses % existing row(s)', n; end if;
end $store$;
alter table "report" add constraint "report__ck__c4483971" check (("markets" is null or store_json_valid("markets", '{"fields":{"change_1m_pct":{"kind":"decimal","optional":true,"scale":2},"change_1w_pct":{"kind":"decimal","optional":true,"scale":2},"change_1y_pct":{"kind":"decimal","optional":true,"scale":2},"change_pct":{"kind":"decimal","optional":true,"scale":2},"instrument":{"kind":"text"},"level":{"kind":"decimal","scale":2},"pressure":{"kind":"enum","optional":true,"values":["buying","balanced","selling"]},"symbol":{"kind":"text"},"trend":{"kind":"enum","optional":true,"values":["up","sideways","down"]}},"key":"symbol","kind":"object","many":true,"optional":true}'::jsonb) is true));

-- step create:constraint:report.report__ck__2fd24c2a (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "report" where (("positions" is null or store_json_valid("positions", ''{"fields":{"analysis":{"format":"markdown","kind":"text","optional":true},"call":{"kind":"enum","optional":true,"values":["buy","sell","hold","watch"]},"change_pct":{"kind":"decimal","optional":true,"scale":2},"confidence":{"kind":"decimal","optional":true,"scale":2},"currency":{"kind":"currency"},"headline":{"kind":"text","optional":true},"holding_id":{"kind":"text"},"instrument":{"kind":"text"},"pnl":{"kind":"decimal","optional":true,"scale":2},"pnl_pct":{"kind":"decimal","optional":true,"scale":2},"symbol":{"kind":"text","optional":true},"value":{"kind":"decimal","scale":2},"weight":{"kind":"decimal","scale":2}},"key":"holding_id","kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'report__ck__2fd24c2a refuses % existing row(s)', n; end if;
end $store$;
alter table "report" add constraint "report__ck__2fd24c2a" check (("positions" is null or store_json_valid("positions", '{"fields":{"analysis":{"format":"markdown","kind":"text","optional":true},"call":{"kind":"enum","optional":true,"values":["buy","sell","hold","watch"]},"change_pct":{"kind":"decimal","optional":true,"scale":2},"confidence":{"kind":"decimal","optional":true,"scale":2},"currency":{"kind":"currency"},"headline":{"kind":"text","optional":true},"holding_id":{"kind":"text"},"instrument":{"kind":"text"},"pnl":{"kind":"decimal","optional":true,"scale":2},"pnl_pct":{"kind":"decimal","optional":true,"scale":2},"symbol":{"kind":"text","optional":true},"value":{"kind":"decimal","scale":2},"weight":{"kind":"decimal","scale":2}},"key":"holding_id","kind":"object","many":true,"optional":true}'::jsonb) is true));
