-- 0005_schema.sql: 1 step(s), from 6b3e865e9f6f09b8722bc1be42eaab0c3946d3c8981d091d3f12bdcc7aded95b to 91566da043992b6f4994d74a7063a0091ad2bbb7238cb936d226b11937636eb0.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");
