-- 0005_schema.sql: 3 step(s), from 1f43c38cc677b251345b6a6ff14cd68d8072d20041892e16022a38f55b5bb92f to 5ee1862755e008e9a041c626b61076df804495b1398bbacd92337a88b04936e6.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.

-- step drop:constraint:entity_change.entity_change__ck__cea79742 (additive)
-- operational risk: access-exclusive-lock
alter table "entity_change" drop constraint if exists "entity_change__ck__cea79742";

-- step drop:column:entity_change.final_pay_loan_floor_percent (destructive)
-- accept: drop:column:entity_change.final_pay_loan_floor_percent
-- operational risk: access-exclusive-lock
alter table "entity_change" drop column if exists "final_pay_loan_floor_percent" cascade;

-- step replace:history:schema:entity_change (additive)
select fus_history_register('entity_change','{"audit":true,"fields":{"clears":{"kind":"text","many":true,"optional":true},"effective_from":{"kind":"date"},"entity_id":{"inverse":"changes","kind":"ref","on_delete":"cascade","to":"entity"},"pay_methods":{"fields":{"benefit_exclusion":{"kind":"enum","optional":true,"values":["POOLED","EXCESS_TAXED"]},"contribution_split":{"kind":"enum","optional":true,"values":["EVEN","FIRST_RUN"]},"health_billing":{"kind":"enum","optional":true,"values":["CURRENT","ARREARS"]},"night_differential_basis":{"kind":"enum","optional":true,"values":["WORKED","CLOCK_SPAN","WHOLE_NIGHT"]},"overtime_hour_basis":{"kind":"enum","optional":true,"values":["STATUTORY","CONTRACT_WEEKLY"]},"paid_leave":{"kind":"text","many":true,"optional":true},"rest_day_hourly_multiplier":{"kind":"number","min":1,"optional":true}},"kind":"object","optional":true},"statutory_parameters":{"kind":"json","optional":true,"shape":{"kind":"record","of":{"kind":"json"}}}},"record_label":"record.effective_from","unique":[{"fields":["entity_id","effective_from"],"name":"one_change"}]}'::jsonb);
