-- 0030_schema.sql: 3 step(s), from db39ee3f3fd47123f427dd22c64931614276be9401a66041b6da1aee81a62ecf to 8f005075d0b3ec434c83cc2272f7230425c0bdf608ba32c2854560b412193894.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:index:sys_integration.sys_integration__ux__3c46fc6b (additive)
-- operational risk: access-exclusive-lock
drop index if exists "sys_integration__ux__3c46fc6b";

-- step replace:history:schema:sys_integration (additive)
select fus_history_register('sys_integration','{"computed":{"state":{"expr":{"when":[{"field":"active"},{"coalesce":[{"json_text":[{"field":"status"},"state"]},"unpaired"]},"paused"]},"kind":"enum","values":["connected","error","unpaired","paused"]}},"fields":{"active":{"default":true,"kind":"bool"},"classifier":{"kind":"json","optional":true},"configuration":{"default":{},"kind":"json"},"epoch":{"kind":"text","optional":true},"import_start":{"kind":"json","optional":true},"integration":{"kind":"text"},"listen":{"kind":"json","optional":true},"name":{"kind":"text"},"owner":{"kind":"ref","optional":true,"to":"sys_user"},"revision":{"default":1,"kind":"int"},"status":{"kind":"json","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"key":"text","record_label":"record.name","unique":[{"fields":["owner","integration"],"name":"one_per_member","where":{"integration":{"ne":"personal_mcp"},"owner":{"is_null":false}}}]}'::jsonb);

-- step create:index:sys_integration.sys_integration__ux__63ab4a13 (additive)
-- operational risk: writes-blocked, table-scan
create unique index "sys_integration__ux__63ab4a13" on "sys_integration" ("owner", "integration") where ("integration" is distinct from 'personal_mcp'::text and "owner" is not null);

-- step data:rewrite_sys_notification_links (data)
update "sys_notification"
set "link" = jsonb_set(
	"link",
	'{path}',
	to_jsonb(
		case
			when ("link" ->> 'path') ~ '^/inbox\?(?:.*&)?request=([^&]+)'
				then '/personal/approvals/' || substring(("link" ->> 'path') from '^/inbox\?(?:.*&)?request=([^&]+)')
			when ("link" ->> 'path') = '/inbox'
				then '/personal/approvals'
			when ("link" ->> 'path') ~ '^/inbox\?'
				then '/personal/approvals' || substring(("link" ->> 'path') from '^/inbox(\?.*)$')
			when ("link" ->> 'path') ~ '^/connections(/|\?|$)'
				then '/personal/connection' || substring(("link" ->> 'path') from '^/connections(.*)$')
			when ("link" ->> 'path') ~ '^/settings/integrations(/|\?|$)'
				then '/workspace/connection' || substring(("link" ->> 'path') from '^/settings/integrations(.*)$')
			when ("link" ->> 'path') = '/settings/organization'
				then '/workspace/organization/assistant'
			when ("link" ->> 'path') ~ '^/settings/organization(/|\?)'
				then '/workspace/organization' || substring(("link" ->> 'path') from '^/settings/organization(.*)$')
			when ("link" ->> 'path') ~ '^/settings/secrets(/|\?|$)'
				then '/workspace/secrets' || substring(("link" ->> 'path') from '^/settings/secrets(.*)$')
			when ("link" ->> 'path') = '/settings'
				then '/workspace/organization'
			when ("link" ->> 'path') ~ '^/command-center/automations\?(?:.*&)?run=([^&]+)'
				then '/workspace/command-center/queue/runs/' || substring(("link" ->> 'path') from '^/command-center/automations\?(?:.*&)?run=([^&]+)')
			when ("link" ->> 'path') ~ '^/command-center/automations(/|\?|$)'
				then '/workspace/command-center/queue/runs' || substring(("link" ->> 'path') from '^/command-center/automations(.*)$')
			when ("link" ->> 'path') ~ '^/command-center(/|\?|$)'
				then '/workspace/command-center' || substring(("link" ->> 'path') from '^/command-center(.*)$')
			when ("link" ->> 'path') ~ '^/improvements(/|\?|$)'
				then '/workspace/bulletin' || substring(("link" ->> 'path') from '^/improvements(.*)$')
			when ("link" ->> 'path') ~ '^/studio/change/'
				then '/workspace/foundry/changes/' || substring(("link" ->> 'path') from '^/studio/change/(.*)$')
			when ("link" ->> 'path') ~ '^/studio/versions(/|\?|$)'
				then '/workspace/foundry/live' || substring(("link" ->> 'path') from '^/studio/versions(.*)$')
			when ("link" ->> 'path') ~ '^/studio(/|\?|$)'
				then '/workspace/foundry' || substring(("link" ->> 'path') from '^/studio(.*)$')
			else ("link" ->> 'path')
		end
	),
	false
)
where "link" is not null
	and jsonb_typeof("link") = 'object'
	and jsonb_typeof("link" -> 'path') = 'string'
	and ("link" ->> 'path') ~ '^/(inbox|connections|settings|command-center|improvements|studio)(/|\?|$)';

-- step data:strip_mcp_account_key (data)
update "sys_integration"
set "configuration" = "configuration" - 'account'
where "integration" = 'mcp'
	and jsonb_typeof("configuration") = 'object'
	and "configuration" ? 'account';
