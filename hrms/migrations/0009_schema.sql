-- 0009_schema.sql: 3 step(s), from e82546fd18702eadc149a3228527122b1429fbf827f3c0ff9df30dad6b6addf2 to 5ca3bed8a6db5cc03c464b0b3ac6b603378dad1046a6137bee18dc3567d54467.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:employee_profile (additive)
select fus_history_register('employee_profile','{"audit":true,"fields":{"address":{"kind":"text","optional":true},"bank":{"kind":"custom","of":"bank","optional":true},"birth_city":{"kind":"text","optional":true},"cumulative_service":{"default":false,"kind":"bool"},"date_of_birth":{"kind":"date","optional":true},"dock_undertime":{"default":false,"kind":"bool"},"documents":{"accept":["application/pdf","image/*"],"kind":"file","many":true,"max":"20MiB","optional":true},"email":{"format":"email","kind":"text","optional":true},"face_consent_at":{"kind":"instant","optional":true},"face_embedding":{"dim":512,"kind":"vector","metric":"cosine","optional":true},"face_enrolled_at":{"kind":"instant","optional":true},"face_enrollment_status":{"default":"NONE","kind":"enum","values":["NONE","PENDING","APPROVED","SUSPENDED"]},"face_photo":{"accept":["image/jpeg","image/png"],"kind":"file","max":"5MiB","optional":true},"face_templates":{"kind":"json","optional":true,"shape":{"fields":{"model":{"kind":"text"},"vectors":{"fields":{"embedding":{"kind":"number","many":true},"quality":{"kind":"number"},"tag":{"kind":"text"}},"kind":"object","many":true}},"kind":"object"}},"gender":{"kind":"enum","optional":true,"values":["MALE","FEMALE"]},"identity_number":{"kind":"text","optional":true},"invitation_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_invitation"},"location":{"kind":"point","optional":true},"name":{"kind":"text"},"number":{"kind":"seq","pattern":"HR-{0000}"},"particulars_confirmed_on":{"kind":"date","optional":true},"phone":{"format":"phone","kind":"text","optional":true},"source_reference":{"kind":"text","optional":true},"user_id":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_user"}},"record_label":"record.name","search":{"semantic":{"dim":1536,"fields":["address"],"model":"default"},"text":["name","email","phone"]},"unique":[{"fields":["invitation_id"],"name":"invitation_id"},{"fields":["user_id"],"name":"user_id"}]}'::jsonb);

-- step create:column:employee_profile.particulars_confirmed_on (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" add column "particulars_confirmed_on" date;

-- step create:constraint:employee_profile.employee_profile__ck__deed71c4 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "employee_profile" where (isfinite("particulars_confirmed_on")) is false' into n;
	if n > 0 then raise exception 'employee_profile__ck__deed71c4 refuses % existing row(s)', n; end if;
end $store$;
alter table "employee_profile" add constraint "employee_profile__ck__deed71c4" check (isfinite("particulars_confirmed_on"));
