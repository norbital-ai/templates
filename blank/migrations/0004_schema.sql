-- 0004_schema.sql: 1 step(s), from a79db891b7d7bd0dc9ee83aa43d49f7327ff1e7b2a782f60c5a288f35ec8d4fd to 65a1fbc3d0ccefde4e7bfa87bd6bb0df638fc76342be97b1673258924ce6baf7.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");
