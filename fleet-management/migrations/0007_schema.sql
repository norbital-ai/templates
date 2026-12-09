-- 0007_schema.sql: 1 step(s), from f69b9d4777d9fffbb0505926a72b5e3899ff0c10c99f184ef9aca7d73696fbc4 to 1e1b035783091b97c61d88cafd5200303e8e56a916909e3f961fb9bebe0783bc.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");
