-- 0005_schema.sql: 1 step(s), from a2eef97b36b1ad2dcba6b2acd8ba8f2ea2632185dc23a48718f5c89b128d782d to f58f6b97da5bb6717bc2b5a43900648eb5717691e1a7c4811501a2f3a3b6a178.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");
