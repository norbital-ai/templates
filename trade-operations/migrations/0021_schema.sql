-- 0021_schema.sql: 7 step(s), from 0521ec882d4d5cb0750c4c765735adfc69326b0a7eec581f88950b0fe0177d44 to 40c28a81988a2a20f1c42e5f79e58f8530dc61da4c520d09271c2f5e961a8836.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:commission_payouts.commission_payouts__uq__75486ef7 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop constraint if exists "commission_payouts__uq__75486ef7";

-- step replace:history:schema:commission_payouts (additive)
select fus_history_register('commission_payouts','{"audit":true,"fields":{"allocations":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"before":{"kind":"text"},"line":{"kind":"text"},"period":{"kind":"text"},"receipts":{"fields":{"amount":{"kind":"text"},"payment":{"kind":"text"}},"kind":"object","many":true},"through":{"kind":"text"},"total":{"kind":"text"}},"kind":"object","many":true}},"order":{"inverse":"commission_payouts","kind":"ref","to":"orders"},"paid_at":{"kind":"instant"},"paid_by":{"kind":"ref","to":"sys_user"},"sequence":{"kind":"int","optional":true},"statement":{"inverse":"payouts","kind":"ref","to":"commission_statements"}},"record_label":"record.order.number","unique":[{"fields":["order","statement"],"name":"one_order_per_statement"},{"fields":["order","sequence"],"name":"payout_sequence"}]}'::jsonb);

-- step create:column:commission_payouts.sequence (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" add column "sequence" int;

-- step create:column:commission_payouts.allocations (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" add column "allocations" jsonb;

-- step create:constraint:commission_payouts.commission_payouts__ck__0a224f12 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_payouts" where (("allocations" is null or store_json_valid("allocations", ''{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"before":{"kind":"text"},"line":{"kind":"text"},"period":{"kind":"text"},"receipts":{"fields":{"amount":{"kind":"text"},"payment":{"kind":"text"}},"kind":"object","many":true},"through":{"kind":"text"},"total":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'commission_payouts__ck__0a224f12 refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_payouts" add constraint "commission_payouts__ck__0a224f12" check (("allocations" is null or store_json_valid("allocations", '{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"before":{"kind":"text"},"line":{"kind":"text"},"period":{"kind":"text"},"receipts":{"fields":{"amount":{"kind":"text"},"payment":{"kind":"text"}},"kind":"object","many":true},"through":{"kind":"text"},"total":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true));

-- step create:constraint:commission_payouts.commission_payouts__uq__da073eb0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "commission_payouts" group by "order", "statement" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'commission_payouts__uq__da073eb0 refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_payouts" add constraint "commission_payouts__uq__da073eb0" unique nulls not distinct ("order", "statement") deferrable initially immediate;

-- step create:constraint:commission_payouts.commission_payouts__uq__9d4ac50b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "commission_payouts" group by "order", "sequence" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'commission_payouts__uq__9d4ac50b refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_payouts" add constraint "commission_payouts__uq__9d4ac50b" unique nulls not distinct ("order", "sequence") deferrable initially immediate;
