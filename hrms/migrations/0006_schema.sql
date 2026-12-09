-- 0006_schema.sql: 1 step(s), from 5ee1862755e008e9a041c626b61076df804495b1398bbacd92337a88b04936e6 to 6bf8b283e2be79eb8c80dcb418bec3719f1a33c1ac5a3f534977cd0b5f6d517f.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:index:sys_run.sys_run__ix__773d44af (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_run__ix__773d44af" on "sys_run" ("automation", "due_at");
