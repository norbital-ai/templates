-- 0005_schema.sql: 1 step(s), from d66f7e70a1551e0acc3f1fab1198f286663796731ce94c55c3cb5989eb64bcd4 to 224319462a25f3f005467d285050449b105955d243be547c07d7799e7d8d1733.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");
