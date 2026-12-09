-- 0004_schema.sql: 1 step(s), from 4be619686300aff635c8ec96e775433172f3dd1378bbde8f92a9e93e7d89e846 to 5f4c8a999e5ec8054f48b4fde093e40ef4503f7ef78e20e12f77e1a34b9b6d81.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");
