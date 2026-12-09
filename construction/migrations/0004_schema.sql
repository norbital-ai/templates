-- 0004_schema.sql: 1 step(s), from 517438661f138ffa542d15c796f560187c3c86b1e87c267858886ee8d9a6bf11 to fbbcf897d247ef6a1b4a0029e90d22b4aaac6df48d921eb7f7f8d5a277d398f2.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");
