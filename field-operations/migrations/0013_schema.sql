-- 0013_schema.sql: 53 step(s), from 39880e5937a907d2d6497b178b702aeba01c90bdce10f74a6b71d91e83567e88 to 794f17098a8275a5cf0f0e020f2602eb5965e8405204456869b886f8812fb518.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:index:photo_evidence.photo_evidence__gin__9be3a507 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "photo_evidence__gin__9be3a507";

-- step replace:trigger:job_assignments.store_row_rules (additive)
drop trigger if exists store_row_rules on "job_assignments";

-- step replace:trigger:photo_evidence.store_row_rules (additive)
drop trigger if exists store_row_rules on "photo_evidence";

-- step replace:trigger:suspicious_activity_logs.store_row_rules (additive)
drop trigger if exists store_row_rules on "suspicious_activity_logs";

-- step drop:constraint:job_assignments.job_assignments__ck__1825dbe6 (additive)
-- operational risk: access-exclusive-lock
alter table "job_assignments" drop constraint if exists "job_assignments__ck__1825dbe6";

-- step drop:constraint:photo_evidence.photo_evidence__ck__108e414c (additive)
-- operational risk: access-exclusive-lock
alter table "photo_evidence" drop constraint if exists "photo_evidence__ck__108e414c";

-- step drop:constraint:photo_evidence.photo_evidence__ck__c63f720f (additive)
-- operational risk: access-exclusive-lock
alter table "photo_evidence" drop constraint if exists "photo_evidence__ck__c63f720f";

-- step drop:constraint:photo_evidence.photo_evidence__ck__6ede9217 (additive)
-- operational risk: access-exclusive-lock
alter table "photo_evidence" drop constraint if exists "photo_evidence__ck__6ede9217";

-- step drop:constraint:photo_evidence.photo_evidence__ck__acd642f1 (additive)
-- operational risk: access-exclusive-lock
alter table "photo_evidence" drop constraint if exists "photo_evidence__ck__acd642f1";

-- step drop:constraint:photo_evidence.photo_evidence__ck__49b8109e (additive)
-- operational risk: access-exclusive-lock
alter table "photo_evidence" drop constraint if exists "photo_evidence__ck__49b8109e";

-- step drop:constraint:suspicion_reviews.suspicion_reviews__ck__e3da9671 (additive)
-- operational risk: access-exclusive-lock
alter table "suspicion_reviews" drop constraint if exists "suspicion_reviews__ck__e3da9671";

-- step drop:constraint:suspicious_activity_logs.suspicious_activity_logs__ck__24b6432f (additive)
-- operational risk: access-exclusive-lock
alter table "suspicious_activity_logs" drop constraint if exists "suspicious_activity_logs__ck__24b6432f";

-- step drop:notNull:photo_evidence.matched_evidence_ids (additive)
-- operational risk: access-exclusive-lock
alter table "photo_evidence" alter column "matched_evidence_ids" drop not null;

-- step drop:default:photo_evidence.matched_evidence_ids (additive)
-- operational risk: access-exclusive-lock
alter table "photo_evidence" alter column "matched_evidence_ids" drop default;

-- step replace:default:job_assignments.status (additive)
-- operational risk: access-exclusive-lock
alter table "job_assignments" alter column "status" drop default;

-- step drop:column:photo_evidence.inspection_claimed_at (destructive)
-- accept: drop:column:photo_evidence.inspection_claimed_at
-- operational risk: access-exclusive-lock
alter table "photo_evidence" drop column if exists "inspection_claimed_at" cascade;

-- step drop:column:suspicious_activity_logs.basis (destructive)
-- accept: drop:column:suspicious_activity_logs.basis
-- operational risk: access-exclusive-lock
alter table "suspicious_activity_logs" drop column if exists "basis" cascade;

-- step replace:column:photo_evidence.matched_evidence_ids (destructive)
-- accept: replace:column:photo_evidence.matched_evidence_ids
-- operational risk: access-exclusive-lock
alter table "photo_evidence" alter column "matched_evidence_ids" type jsonb using to_jsonb("matched_evidence_ids");

-- step replace:history:schema:job_assignments (additive)
select fus_history_register('job_assignments','{"audit":true,"fields":{"amount_charged":{"currency":"SGD","kind":"money","optional":true},"assignee_contact":{"kind":"text","optional":true},"assignee_user_id":{"kind":"ref","optional":true,"to":"sys_user"},"completed_at":{"kind":"instant","optional":true},"description":{"kind":"text"},"dispatched_at":{"kind":"instant","optional":true},"external_ref":{"kind":"text","optional":true},"location":{"kind":"point","optional":true},"location_address":{"kind":"text","optional":true},"nature":{"kind":"text","optional":true},"open_findings":{"kind":"count","of":"suspicion_logs","where":{"status":{"eq":"open"}}},"scheduled_for":{"kind":"date"},"site_id":{"inverse":"job_assignments","kind":"ref","to":"sites"},"source_message_id":{"hidden":true,"kind":"text","optional":true},"status":{"initial":"pending","kind":"state","states":{"completed":{"stamp":"completed_at","to":["pending"]},"pending":{"to":["completed"]}}},"summary":{"kind":"text","optional":true},"suspicion_checked_at":{"hidden":true,"kind":"instant","optional":true},"title":{"kind":"text"}},"indexes":[{"on":["scheduled_for"]},{"on":["suspicion_checked_at"]}],"record_label":"record.title","search":{"semantic":{"dim":1536,"fields":["title","description","summary"],"model":"default"},"text":["title","nature","summary","site_id"]},"unique":[{"fields":["external_ref"],"name":"external_ref"},{"fields":["source_message_id"],"name":"source_message_id"}]}'::jsonb);

-- step replace:history:schema:communication_logs (additive)
select fus_history_register('communication_logs','{"audit":true,"fields":{"job_assignment_id":{"inverse":"communication_logs","kind":"ref","to":"job_assignments"},"message":{"kind":"text"},"sender":{"hidden":true,"kind":"text"},"sender_user_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_user"},"sent_at":{"kind":"instant"},"source_message_id":{"hidden":true,"kind":"text"}},"indexes":[{"on":["sent_at"]}],"record_label":"record.message","search":{"text":["message","sender"]},"unique":[{"fields":["source_message_id"],"name":"source_message_id"}]}'::jsonb);

-- step replace:history:schema:photo_evidence (additive)
select fus_history_register('photo_evidence','{"audit":true,"check":{"inspection_facts":{"or":[{"inspection":{"eq":"pending"},"inspection_failure_reason":{"is_null":true},"perceptual_embedding":{"is_null":true},"scene_embedding":{"is_null":true},"sha256":{"is_null":true}},{"inspection":{"eq":"inspected"},"inspection_failure_reason":{"is_null":true},"perceptual_embedding":{"is_null":false},"sha256":{"is_null":false}},{"inspection":{"eq":"failed"},"inspection_failure_reason":{"is_null":false},"perceptual_embedding":{"is_null":true},"scene_embedding":{"is_null":true},"sha256":{"is_null":true}}]}},"fields":{"flags":{"default":[],"kind":"enum","many":true,"values":["exact_duplicate","visual_duplicate","metadata_anomaly","edited_metadata","low_quality","missing_geolocation","location_mismatch"]},"inspection":{"hidden":true,"initial":"pending","kind":"state","states":{"failed":{"stamp":"inspection_failed_at"},"inspected":{},"pending":{"to":["inspected","failed"]}}},"inspection_failed_at":{"hidden":true,"kind":"instant","optional":true},"inspection_failure_reason":{"hidden":true,"kind":"text","optional":true},"job_assignment_id":{"inverse":"photo_evidence","kind":"ref","to":"job_assignments"},"matched_evidence_ids":{"kind":"ref","many":true,"optional":true,"to":"photo_evidence"},"perceptual_embedding":{"dim":256,"hidden":true,"kind":"vector","metric":"l2","optional":true},"photo":{"accept":["image/jpeg","image/png","image/heic","image/heif","application/octet-stream"],"kind":"file","max":"5MiB"},"scene_attempts":{"default":0,"hidden":true,"kind":"int"},"scene_embedding":{"dim":256,"hidden":true,"kind":"vector","metric":"cosine","optional":true},"sender_user_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_user"},"sha256":{"hidden":true,"kind":"text","optional":true},"source":{"kind":"custom","of":"photo_source"},"source_key":{"hidden":true,"kind":"text"}},"record_label":"record.source.kind == ''workspace_upload'' ? ''Workspace upload'' : (has(record.source.sent_at) ? record.source.sent_at : ''Message photo'')","search":{"indexes":{"pdq":{"description":"models.photo_evidence.indexes.pdq.description","dim":256,"field":"perceptual_embedding","input":{"vector":{"kind":"number","many":true}},"metric":"l2"},"scene":{"description":"models.photo_evidence.indexes.scene.description","dim":256,"field":"scene_embedding","input":{"vector":{"kind":"number","many":true}},"metric":"cosine"}},"text":[]},"unique":[{"fields":["source_key"],"name":"source_key"}]}'::jsonb);

-- step replace:history:schema:suspicion_reviews (additive)
select fus_history_register('suspicion_reviews','{"audit":true,"fields":{"basis":{"kind":"json","shape":{"arms":{"review":{"assignment":{"fields":{"description":{"kind":"text"},"id":{"kind":"text"},"location":{"fields":{"lat":{"kind":"number"},"lng":{"kind":"number"}},"kind":"object","optional":true},"nature":{"kind":"text","optional":true},"scheduled_for":{"kind":"text"},"site_id":{"kind":"text"},"status":{"kind":"text"},"summary":{"kind":"text","optional":true},"title":{"kind":"text"}},"kind":"object"},"candidates":{"fields":{"assignment_title":{"kind":"text","optional":true},"distance":{"kind":"number"},"file_id":{"kind":"text"},"file_name":{"kind":"text","optional":true},"flags":{"kind":"enum","many":true,"values":["exact_duplicate","visual_duplicate","metadata_anomaly","edited_metadata","low_quality","missing_geolocation","location_mismatch"]},"id":{"kind":"ref","to":"photo_evidence"},"matched_photo_ids":{"kind":"ref","many":true,"to":"photo_evidence"},"sha256":{"kind":"text","optional":true}},"kind":"object","many":true},"communications":{"fields":{"message":{"kind":"text"},"sender":{"kind":"text"},"sent_at":{"kind":"text"},"source_message_id":{"kind":"text"}},"kind":"object","many":true},"photos":{"fields":{"created_at":{"kind":"text","optional":true},"file_id":{"kind":"text"},"file_name":{"kind":"text","optional":true},"flags":{"kind":"enum","many":true,"values":["exact_duplicate","visual_duplicate","metadata_anomaly","edited_metadata","low_quality","missing_geolocation","location_mismatch"]},"id":{"kind":"text"},"matched_evidence_ids":{"kind":"text","many":true},"sha256":{"kind":"text","optional":true}},"kind":"object","many":true},"site":{"fields":{"house_type":{"kind":"enum","optional":true,"values":["hdb_flat","condo","landed","commercial","industrial","other"]},"id":{"kind":"text"},"location":{"fields":{"lat":{"kind":"number"},"lng":{"kind":"number"}},"kind":"object","optional":true},"name":{"kind":"text"}},"kind":"object","optional":true}}},"by":"kind","kind":"union"}},"basis_hash":{"hidden":true,"kind":"text"},"evidence_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"photo_evidence"},"job_assignment_id":{"inverse":"suspicion_reviews","kind":"ref","to":"job_assignments"},"model":{"kind":"text"},"reason":{"kind":"text"},"reviewed_at":{"kind":"instant"},"source_key":{"hidden":true,"kind":"text"},"suspicious":{"kind":"bool"}},"indexes":[{"on":["reviewed_at"]}],"record_label":"record.reason","search":{"text":["reason"]},"unique":[{"fields":["source_key"],"name":"source_key"},{"fields":["job_assignment_id","basis_hash"],"name":"one_review_per_basis"}]}'::jsonb);

-- step replace:history:schema:suspicious_activity_logs (additive)
select fus_history_register('suspicious_activity_logs','{"audit":true,"check":{"origin_review":{"or":[{"origin":{"eq":"automation"},"review_id":{"is_null":false}},{"origin":{"eq":"human"},"review_id":{"is_null":true}}]},"resolution_state":{"or":[{"resolution":{"is_null":true},"resolved_at":{"is_null":true},"resolved_by":{"is_null":true},"status":{"eq":"open"}},{"resolution":{"is_null":false},"resolved_at":{"is_null":false},"status":{"eq":"resolved"}}]}},"fields":{"evidence_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"photo_evidence"},"job_assignment_id":{"inverse":"suspicion_logs","kind":"ref","to":"job_assignments"},"origin":{"default":"human","kind":"enum","values":["automation","human"]},"reason":{"kind":"text"},"resolution":{"kind":"text","optional":true},"resolved_at":{"kind":"instant","optional":true},"resolved_by":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_user"},"review_id":{"inverse":"suspicious_activity_logs","kind":"ref","optional":true,"to":"suspicion_reviews"},"source_key":{"hidden":true,"kind":"text"},"status":{"initial":"open","kind":"state","states":{"open":{"to":["resolved"]},"resolved":{"stamp":"resolved_at"}}}},"indexes":[{"on":["status"]},{"on":["resolved_at"]}],"locks":{"resolved_sealed":{"where":{"status":{"eq":"resolved"}}}},"record_label":"record.reason","search":{"text":["reason","resolution"]},"unique":[{"fields":["source_key"],"name":"source_key"}]}'::jsonb);

-- step create:column:photo_evidence.scene_attempts (additive)
-- operational risk: access-exclusive-lock
alter table "photo_evidence" add column "scene_attempts" int default '0'::int;

-- step create:column:suspicious_activity_logs.status (additive)
-- operational risk: access-exclusive-lock
alter table "suspicious_activity_logs" add column "status" text default 'open';
update "suspicious_activity_logs" set "status" = 'resolved' where "resolved_at" is not null;
update "photo_evidence" set "inspection" = 'pending' where "inspection" = 'claimed';

-- step create:column:communication_logs.sender_user_id (additive)
-- operational risk: access-exclusive-lock
alter table "communication_logs" add column "sender_user_id" text;

-- step create:column:photo_evidence.sender_user_id (additive)
-- operational risk: access-exclusive-lock
alter table "photo_evidence" add column "sender_user_id" text;

-- step replace:backfill:job_assignments.open_findings (backfill)
-- operational risk: writes-blocked, table-scan
update "job_assignments" p set "open_findings" = (select count(*)::int from "suspicious_activity_logs" c where c."job_assignment_id" = p.id and (coalesce(c."status" = 'open'::text, false)));

-- step replace:default:job_assignments.status (additive)
-- operational risk: access-exclusive-lock
alter table "job_assignments" alter column "status" set default 'pending';

-- step data:photo_evidence.matched_evidence_ids (data)
-- hazard: the shape of photo_evidence.matched_evidence_ids changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over photo_evidence); the check below counts the rows the new shape still refuses.
update "photo_evidence" set "matched_evidence_ids" = (
	select coalesce(jsonb_agg(e), '[]'::jsonb)
	from jsonb_array_elements_text("matched_evidence_ids") as e
	where e ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
) where "matched_evidence_ids" is not null;
-- step check:photo_evidence.matched_evidence_ids (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "photo_evidence" where "matched_evidence_ids" is not null and store_json_valid("matched_evidence_ids", ''{"kind":"ref","many":true,"optional":true,"to":"photo_evidence"}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of photo_evidence.matched_evidence_ids refuses % existing row(s)', n; end if;
end $store$;

-- step data:suspicion_reviews.basis (data)
-- hazard: the shape of suspicion_reviews.basis changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over suspicion_reviews); the check below counts the rows the new shape still refuses.
update "suspicion_reviews" set "basis" = "basis" - 'job' where "basis" ? 'job';
-- step check:suspicion_reviews.basis (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "suspicion_reviews" where "basis" is null or store_json_valid("basis", ''{"kind":"json","shape":{"arms":{"review":{"assignment":{"fields":{"description":{"kind":"text"},"id":{"kind":"text"},"location":{"fields":{"lat":{"kind":"number"},"lng":{"kind":"number"}},"kind":"object","optional":true},"nature":{"kind":"text","optional":true},"scheduled_for":{"kind":"text"},"site_id":{"kind":"text"},"status":{"kind":"text"},"summary":{"kind":"text","optional":true},"title":{"kind":"text"}},"kind":"object"},"candidates":{"fields":{"assignment_title":{"kind":"text","optional":true},"distance":{"kind":"number"},"file_id":{"kind":"text"},"file_name":{"kind":"text","optional":true},"flags":{"kind":"enum","many":true,"values":["exact_duplicate","visual_duplicate","metadata_anomaly","edited_metadata","low_quality","missing_geolocation","location_mismatch"]},"id":{"kind":"ref","to":"photo_evidence"},"matched_photo_ids":{"kind":"ref","many":true,"to":"photo_evidence"},"sha256":{"kind":"text","optional":true}},"kind":"object","many":true},"communications":{"fields":{"message":{"kind":"text"},"sender":{"kind":"text"},"sent_at":{"kind":"text"},"source_message_id":{"kind":"text"}},"kind":"object","many":true},"photos":{"fields":{"created_at":{"kind":"text","optional":true},"file_id":{"kind":"text"},"file_name":{"kind":"text","optional":true},"flags":{"kind":"enum","many":true,"values":["exact_duplicate","visual_duplicate","metadata_anomaly","edited_metadata","low_quality","missing_geolocation","location_mismatch"]},"id":{"kind":"text"},"matched_evidence_ids":{"kind":"text","many":true},"sha256":{"kind":"text","optional":true}},"kind":"object","many":true},"site":{"fields":{"house_type":{"kind":"enum","optional":true,"values":["hdb_flat","condo","landed","commercial","industrial","other"]},"id":{"kind":"text"},"location":{"fields":{"lat":{"kind":"number"},"lng":{"kind":"number"}},"kind":"object","optional":true},"name":{"kind":"text"}},"kind":"object","optional":true}}},"by":"kind","kind":"union"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of suspicion_reviews.basis refuses % existing row(s)', n; end if;
end $store$;

-- step create:notNull:photo_evidence.scene_attempts (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "photo_evidence" where "scene_attempts" is null' into n;
	if n > 0 then raise exception 'notNull:photo_evidence.scene_attempts refuses % existing row(s)', n; end if;
end $store$;
alter table "photo_evidence" alter column "scene_attempts" set not null;

-- step create:notNull:suspicious_activity_logs.status (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "suspicious_activity_logs" where "status" is null' into n;
	if n > 0 then raise exception 'notNull:suspicious_activity_logs.status refuses % existing row(s)', n; end if;
end $store$;
alter table "suspicious_activity_logs" alter column "status" set not null;

-- step create:notNull:photo_evidence.job_assignment_id (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "photo_evidence" where "job_assignment_id" is null' into n;
	if n > 0 then raise exception 'notNull:photo_evidence.job_assignment_id refuses % existing row(s)', n; end if;
end $store$;
alter table "photo_evidence" alter column "job_assignment_id" set not null;

-- step create:constraint:job_assignments.job_assignments__ck__a960324a (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "job_assignments" where ("status" in (''completed'', ''pending'')) is false' into n;
	if n > 0 then raise exception 'job_assignments__ck__a960324a refuses % existing row(s)', n; end if;
end $store$;
alter table "job_assignments" add constraint "job_assignments__ck__a960324a" check ("status" in ('completed', 'pending'));

-- step create:constraint:photo_evidence.photo_evidence__ck__9aea43a0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "photo_evidence" where (("photo" is null or store_json_valid("photo", ''{"accept":["image/jpeg","image/png","image/heic","image/heif","application/octet-stream"],"kind":"file","max":"5MiB"}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'photo_evidence__ck__9aea43a0 refuses % existing row(s)', n; end if;
end $store$;
alter table "photo_evidence" add constraint "photo_evidence__ck__9aea43a0" check (("photo" is null or store_json_valid("photo", '{"accept":["image/jpeg","image/png","image/heic","image/heif","application/octet-stream"],"kind":"file","max":"5MiB"}'::jsonb) is true));

-- step create:constraint:photo_evidence.photo_evidence__ck__76afbd28 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "photo_evidence" where ("inspection" in (''failed'', ''inspected'', ''pending'')) is false' into n;
	if n > 0 then raise exception 'photo_evidence__ck__76afbd28 refuses % existing row(s)', n; end if;
end $store$;
alter table "photo_evidence" add constraint "photo_evidence__ck__76afbd28" check ("inspection" in ('failed', 'inspected', 'pending'));

-- step create:constraint:photo_evidence.photo_evidence__ck__d2863cbb (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "photo_evidence" where (("matched_evidence_ids" is null or store_json_valid("matched_evidence_ids", ''{"kind":"ref","many":true,"optional":true,"to":"photo_evidence"}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'photo_evidence__ck__d2863cbb refuses % existing row(s)', n; end if;
end $store$;
alter table "photo_evidence" add constraint "photo_evidence__ck__d2863cbb" check (("matched_evidence_ids" is null or store_json_valid("matched_evidence_ids", '{"kind":"ref","many":true,"optional":true,"to":"photo_evidence"}'::jsonb) is true));

-- step create:constraint:photo_evidence.photo_evidence__ck__6c667113 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "photo_evidence" where (((coalesce("inspection" = ''pending''::text, false) and "inspection_failure_reason" is null and "perceptual_embedding" is null and "scene_embedding" is null and "sha256" is null) or (coalesce("inspection" = ''inspected''::text, false) and "inspection_failure_reason" is null and "perceptual_embedding" is not null and "sha256" is not null) or (coalesce("inspection" = ''failed''::text, false) and "inspection_failure_reason" is not null and "perceptual_embedding" is null and "scene_embedding" is null and "sha256" is null))) is false' into n;
	if n > 0 then raise exception 'photo_evidence__ck__6c667113 refuses % existing row(s)', n; end if;
end $store$;
alter table "photo_evidence" add constraint "photo_evidence__ck__6c667113" check (((coalesce("inspection" = 'pending'::text, false) and "inspection_failure_reason" is null and "perceptual_embedding" is null and "scene_embedding" is null and "sha256" is null) or (coalesce("inspection" = 'inspected'::text, false) and "inspection_failure_reason" is null and "perceptual_embedding" is not null and "sha256" is not null) or (coalesce("inspection" = 'failed'::text, false) and "inspection_failure_reason" is not null and "perceptual_embedding" is null and "scene_embedding" is null and "sha256" is null)));

-- step create:constraint:suspicion_reviews.suspicion_reviews__ck__ac1c62a3 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "suspicion_reviews" where (("basis" is null or store_json_valid("basis", ''{"kind":"json","shape":{"arms":{"review":{"assignment":{"fields":{"description":{"kind":"text"},"id":{"kind":"text"},"location":{"fields":{"lat":{"kind":"number"},"lng":{"kind":"number"}},"kind":"object","optional":true},"nature":{"kind":"text","optional":true},"scheduled_for":{"kind":"text"},"site_id":{"kind":"text"},"status":{"kind":"text"},"summary":{"kind":"text","optional":true},"title":{"kind":"text"}},"kind":"object"},"candidates":{"fields":{"assignment_title":{"kind":"text","optional":true},"distance":{"kind":"number"},"file_id":{"kind":"text"},"file_name":{"kind":"text","optional":true},"flags":{"kind":"enum","many":true,"values":["exact_duplicate","visual_duplicate","metadata_anomaly","edited_metadata","low_quality","missing_geolocation","location_mismatch"]},"id":{"kind":"ref","to":"photo_evidence"},"matched_photo_ids":{"kind":"ref","many":true,"to":"photo_evidence"},"sha256":{"kind":"text","optional":true}},"kind":"object","many":true},"communications":{"fields":{"message":{"kind":"text"},"sender":{"kind":"text"},"sent_at":{"kind":"text"},"source_message_id":{"kind":"text"}},"kind":"object","many":true},"photos":{"fields":{"created_at":{"kind":"text","optional":true},"file_id":{"kind":"text"},"file_name":{"kind":"text","optional":true},"flags":{"kind":"enum","many":true,"values":["exact_duplicate","visual_duplicate","metadata_anomaly","edited_metadata","low_quality","missing_geolocation","location_mismatch"]},"id":{"kind":"text"},"matched_evidence_ids":{"kind":"text","many":true},"sha256":{"kind":"text","optional":true}},"kind":"object","many":true},"site":{"fields":{"house_type":{"kind":"enum","optional":true,"values":["hdb_flat","condo","landed","commercial","industrial","other"]},"id":{"kind":"text"},"location":{"fields":{"lat":{"kind":"number"},"lng":{"kind":"number"}},"kind":"object","optional":true},"name":{"kind":"text"}},"kind":"object","optional":true}}},"by":"kind","kind":"union"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'suspicion_reviews__ck__ac1c62a3 refuses % existing row(s)', n; end if;
end $store$;
alter table "suspicion_reviews" add constraint "suspicion_reviews__ck__ac1c62a3" check (("basis" is null or store_json_valid("basis", '{"kind":"json","shape":{"arms":{"review":{"assignment":{"fields":{"description":{"kind":"text"},"id":{"kind":"text"},"location":{"fields":{"lat":{"kind":"number"},"lng":{"kind":"number"}},"kind":"object","optional":true},"nature":{"kind":"text","optional":true},"scheduled_for":{"kind":"text"},"site_id":{"kind":"text"},"status":{"kind":"text"},"summary":{"kind":"text","optional":true},"title":{"kind":"text"}},"kind":"object"},"candidates":{"fields":{"assignment_title":{"kind":"text","optional":true},"distance":{"kind":"number"},"file_id":{"kind":"text"},"file_name":{"kind":"text","optional":true},"flags":{"kind":"enum","many":true,"values":["exact_duplicate","visual_duplicate","metadata_anomaly","edited_metadata","low_quality","missing_geolocation","location_mismatch"]},"id":{"kind":"ref","to":"photo_evidence"},"matched_photo_ids":{"kind":"ref","many":true,"to":"photo_evidence"},"sha256":{"kind":"text","optional":true}},"kind":"object","many":true},"communications":{"fields":{"message":{"kind":"text"},"sender":{"kind":"text"},"sent_at":{"kind":"text"},"source_message_id":{"kind":"text"}},"kind":"object","many":true},"photos":{"fields":{"created_at":{"kind":"text","optional":true},"file_id":{"kind":"text"},"file_name":{"kind":"text","optional":true},"flags":{"kind":"enum","many":true,"values":["exact_duplicate","visual_duplicate","metadata_anomaly","edited_metadata","low_quality","missing_geolocation","location_mismatch"]},"id":{"kind":"text"},"matched_evidence_ids":{"kind":"text","many":true},"sha256":{"kind":"text","optional":true}},"kind":"object","many":true},"site":{"fields":{"house_type":{"kind":"enum","optional":true,"values":["hdb_flat","condo","landed","commercial","industrial","other"]},"id":{"kind":"text"},"location":{"fields":{"lat":{"kind":"number"},"lng":{"kind":"number"}},"kind":"object","optional":true},"name":{"kind":"text"}},"kind":"object","optional":true}}},"by":"kind","kind":"union"}}'::jsonb) is true));

-- step create:constraint:suspicious_activity_logs.suspicious_activity_logs__ck__b4a124cc (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "suspicious_activity_logs" where ("status" in (''open'', ''resolved'')) is false' into n;
	if n > 0 then raise exception 'suspicious_activity_logs__ck__b4a124cc refuses % existing row(s)', n; end if;
end $store$;
alter table "suspicious_activity_logs" add constraint "suspicious_activity_logs__ck__b4a124cc" check ("status" in ('open', 'resolved'));

-- step create:constraint:suspicious_activity_logs.suspicious_activity_logs__ck__1e535c5d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "suspicious_activity_logs" where ((("resolution" is null and "resolved_at" is null and "resolved_by" is null and coalesce("status" = ''open''::text, false)) or ("resolution" is not null and "resolved_at" is not null and coalesce("status" = ''resolved''::text, false)))) is false' into n;
	if n > 0 then raise exception 'suspicious_activity_logs__ck__1e535c5d refuses % existing row(s)', n; end if;
end $store$;
alter table "suspicious_activity_logs" add constraint "suspicious_activity_logs__ck__1e535c5d" check ((("resolution" is null and "resolved_at" is null and "resolved_by" is null and coalesce("status" = 'open'::text, false)) or ("resolution" is not null and "resolved_at" is not null and coalesce("status" = 'resolved'::text, false))));

-- step create:constraint:suspicious_activity_logs.suspicious_activity_logs__ck__24aeeda0 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "suspicious_activity_logs" where (((coalesce("origin" = ''automation''::text, false) and "review_id" is not null) or (coalesce("origin" = ''human''::text, false) and "review_id" is null))) is false' into n;
	if n > 0 then raise exception 'suspicious_activity_logs__ck__24aeeda0 refuses % existing row(s)', n; end if;
end $store$;
alter table "suspicious_activity_logs" add constraint "suspicious_activity_logs__ck__24aeeda0" check (((coalesce("origin" = 'automation'::text, false) and "review_id" is not null) or (coalesce("origin" = 'human'::text, false) and "review_id" is null)));

-- step create:fk:communication_logs.communication_logs__fk__b4f6cab4 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "communication_logs" c where c."sender_user_id" is not null and not exists (select 1 from "sys_user" p where p."id" = c."sender_user_id")' into n;
	if n > 0 then raise exception 'communication_logs__fk__b4f6cab4 refuses % existing row(s)', n; end if;
end $store$;
alter table "communication_logs" add constraint "communication_logs__fk__b4f6cab4" foreign key ("sender_user_id") references "sys_user" ("id") on delete set null on update restrict;

-- step create:fk:photo_evidence.photo_evidence__fk__b4f6cab4 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "photo_evidence" c where c."sender_user_id" is not null and not exists (select 1 from "sys_user" p where p."id" = c."sender_user_id")' into n;
	if n > 0 then raise exception 'photo_evidence__fk__b4f6cab4 refuses % existing row(s)', n; end if;
end $store$;
alter table "photo_evidence" add constraint "photo_evidence__fk__b4f6cab4" foreign key ("sender_user_id") references "sys_user" ("id") on delete set null on update restrict;

-- step replace:trigger:job_assignments.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "job_assignments" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"status":{"initial":"pending","states":{"completed":{"stamp":"completed_at","to":["pending"]},"pending":{"to":["completed"]}}}}}');

-- step replace:trigger:photo_evidence.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "photo_evidence" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"inspection":{"initial":"pending","states":{"failed":{"stamp":"inspection_failed_at"},"inspected":{},"pending":{"to":["inspected","failed"]}}}}}');

-- step replace:trigger:suspicious_activity_logs.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "suspicious_activity_logs" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"status":{"initial":"open","states":{"open":{"to":["resolved"]},"resolved":{"stamp":"resolved_at"}}}}}');

-- step replace:engine:audit:communication_logs (additive)
drop trigger if exists fus_audit on "communication_logs";
create trigger fus_audit after insert or update or delete on "communication_logs" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["job_assignment_id","job_assignments"],["sender_user_id","sys_user"]]');

-- step replace:engine:audit:photo_evidence (additive)
drop trigger if exists fus_audit on "photo_evidence";
create trigger fus_audit after insert or update or delete on "photo_evidence" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["job_assignment_id","job_assignments"],["matched_evidence_ids","photo_evidence"],["sender_user_id","sys_user"]]');

-- step create:trigger:suspicious_activity_logs.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "suspicious_activity_logs" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"evidence_id":["evidence_id"],"job_assignment_id":["job_assignment_id"],"origin":["origin"],"reason":["reason"],"resolution":["resolution"],"resolved_at":["resolved_at"],"resolved_by":["resolved_by"],"review_id":["review_id"],"source_key":["source_key"],"status":["status"]},"key":["id"],"locks":[{"constraint":"suspicious_activity_logs__lock__1ac1dd48","except":[],"name":"resolved_sealed","sql":"(coalesce(t.\"status\" = ''resolved''::text, false))"}],"parents":[],"states":{"status":{"initial":"open","states":{"open":{"to":["resolved"]},"resolved":{"stamp":"resolved_at"}}}}}');

-- step create:trigger:suspicious_activity_logs.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "suspicious_activity_logs" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"evidence_id":["evidence_id"],"job_assignment_id":["job_assignment_id"],"origin":["origin"],"reason":["reason"],"resolution":["resolution"],"resolved_at":["resolved_at"],"resolved_by":["resolved_by"],"review_id":["review_id"],"source_key":["source_key"],"status":["status"]},"key":["id"],"locks":[{"constraint":"suspicious_activity_logs__lock__1ac1dd48","except":[],"name":"resolved_sealed","sql":"(coalesce(t.\"status\" = ''resolved''::text, false))"}],"parents":[],"states":{"status":{"initial":"open","states":{"open":{"to":["resolved"]},"resolved":{"stamp":"resolved_at"}}}}}');

-- step create:index:suspicious_activity_logs.suspicious_activity_logs__ix__0442e781 (additive)
-- operational risk: writes-blocked, table-scan
create index "suspicious_activity_logs__ix__0442e781" on "suspicious_activity_logs" ("status");

-- step create:index:communication_logs.communication_logs__ix__b677d3f9 (additive)
-- operational risk: writes-blocked, table-scan
create index "communication_logs__ix__b677d3f9" on "communication_logs" ("sender_user_id");

-- step create:index:photo_evidence.photo_evidence__ix__b677d3f9 (additive)
-- operational risk: writes-blocked, table-scan
create index "photo_evidence__ix__b677d3f9" on "photo_evidence" ("sender_user_id");
