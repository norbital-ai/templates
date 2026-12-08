-- 0004_schema.sql: 8 step(s), from 5d3dca153730197cd62068b3640b786c4305a7dc9f7469ea26ab3d0b5a4dc79d to 1f43c38cc677b251345b6a6ff14cd68d8072d20041892e16022a38f55b5bb92f.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step replace:trigger:employee_profile.store_row_rules (additive)
drop trigger if exists store_row_rules on "employee_profile";

-- step replace:index:employee_profile.employee_profile__hnsw__3ca89811 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "employee_profile__hnsw__3ca89811";

-- step replace:column:employee_profile.face_embedding (destructive)
-- accept: replace:column:employee_profile.face_embedding
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop column if exists "face_embedding" cascade;
alter table "employee_profile" add column "face_embedding" vector(512);

-- step replace:history:schema:employee_profile (additive)
select fus_history_register('employee_profile','{"audit":true,"fields":{"address":{"kind":"text","optional":true},"bank":{"kind":"custom","of":"bank","optional":true},"birth_city":{"kind":"text","optional":true},"cumulative_service":{"default":false,"kind":"bool"},"date_of_birth":{"kind":"date","optional":true},"dock_undertime":{"default":false,"kind":"bool"},"documents":{"accept":["application/pdf","image/*"],"kind":"file","many":true,"max":"20MiB","optional":true},"email":{"format":"email","kind":"text","optional":true},"face_consent_at":{"kind":"instant","optional":true},"face_embedding":{"dim":512,"kind":"vector","metric":"cosine","optional":true},"face_enrolled_at":{"kind":"instant","optional":true},"face_enrollment_status":{"default":"NONE","kind":"enum","values":["NONE","PENDING","APPROVED","SUSPENDED"]},"face_photo":{"accept":["image/jpeg","image/png"],"kind":"file","max":"5MiB","optional":true},"face_templates":{"kind":"json","optional":true,"shape":{"fields":{"model":{"kind":"text"},"vectors":{"fields":{"embedding":{"kind":"number","many":true},"quality":{"kind":"number"},"tag":{"kind":"text"}},"kind":"object","many":true}},"kind":"object"}},"gender":{"kind":"enum","optional":true,"values":["MALE","FEMALE"]},"identity_number":{"kind":"text","optional":true},"invitation_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_invitation"},"location":{"kind":"point","optional":true},"name":{"kind":"text"},"number":{"kind":"seq","pattern":"HR-{0000}"},"phone":{"format":"phone","kind":"text","optional":true},"source_reference":{"kind":"text","optional":true},"user_id":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_user"}},"record_label":"record.name","search":{"semantic":{"dim":1536,"fields":["address"],"model":"default"},"text":["name","email","phone"]},"unique":[{"fields":["invitation_id"],"name":"invitation_id"},{"fields":["user_id"],"name":"user_id"}]}'::jsonb);

-- step create:column:employee_profile.face_templates (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" add column "face_templates" jsonb;

-- step create:constraint:employee_profile.employee_profile__ck__d2dcf4a2 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "employee_profile" where (("face_templates" is null or store_json_valid("face_templates", ''{"kind":"json","optional":true,"shape":{"fields":{"model":{"kind":"text"},"vectors":{"fields":{"embedding":{"kind":"number","many":true},"quality":{"kind":"number"},"tag":{"kind":"text"}},"kind":"object","many":true}},"kind":"object"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'employee_profile__ck__d2dcf4a2 refuses % existing row(s)', n; end if;
end $store$;
alter table "employee_profile" add constraint "employee_profile__ck__d2dcf4a2" check (("face_templates" is null or store_json_valid("face_templates", '{"kind":"json","optional":true,"shape":{"fields":{"model":{"kind":"text"},"vectors":{"fields":{"embedding":{"kind":"number","many":true},"quality":{"kind":"number"},"tag":{"kind":"text"}},"kind":"object","many":true}},"kind":"object"}}'::jsonb) is true));

-- step replace:trigger:employee_profile.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "employee_profile" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step replace:index:employee_profile.employee_profile__hnsw__3ca89811 (additive)
-- operational risk: writes-blocked, table-scan
create index "employee_profile__hnsw__3ca89811" on "employee_profile" using hnsw ("face_embedding" vector_cosine_ops);
