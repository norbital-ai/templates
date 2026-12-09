-- 0005_schema.sql: 1 step(s), from 822fcb704d26776036b23fdc35cace81f633efb20dfcbf0fb460323d0da95e52 to acfc29bb8841dbae66bd450b5deda08223793994eb40055b46e249fe25cc3860.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");
