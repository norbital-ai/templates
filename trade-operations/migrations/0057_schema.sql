-- 0057_schema.sql: 2 step(s), from 73dbb8af0820b9c945d94d3e987f9709d920c01ecf0d5100c10c6257c00eb579 to 75fb2dffab5b70a48a445e9bae9e2681f40bbfdb95a2da8e9de9141e3fb97035.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:stock_balance_history (additive)
select fus_history_register('stock_balance_history','{"audit":true,"fields":{"closing_on_hand":{"kind":"decimal","scale":3},"on_date":{"kind":"date"},"product":{"kind":"ref","to":"products"},"region_key":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true}},"indexes":[{"on":["on_date"]}],"record_label":"record.region_key + '' · '' + string(record.on_date)","unique":[{"fields":["source","product","region_key","on_date"],"import_key":true,"name":"one_per_pool_day"}]}'::jsonb);

-- step create:index:stock_balance_history.stock_balance_history__ix__3e870be3 (additive)
-- operational risk: writes-blocked, table-scan
create index "stock_balance_history__ix__3e870be3" on "stock_balance_history" ("on_date");
