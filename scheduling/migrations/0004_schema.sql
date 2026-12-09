-- 0004_schema.sql: 1 step(s), from 3bd29255225bca44e4ef0c0169732233dc5bc283a5d124523ff70d8c15977b16 to 24a901ec76980a86b7bddf6f5b7c56bf21f9807310f6d9239dd2f5ecee1778ec.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");
