import { policy } from '@norbital-ai/fuselage';

/**
 * `write_meeting_document` and its system agent. The agent reads a client's words and sends them to an outside server,
 * so it holds no more than that: the minutes, the document's link, and one follow-up when it cannot write. A Google Docs
 * connection names this policy to serve it.
 */
export default policy({
	audience: 'system',
	description:
		'Writes meeting minutes into linked Google Docs via connected MCP tools, creating only a follow-up task when the document cannot be read or updated.',
	grants: {
		activities: { queries: { minutes: {} } },
		project_documents: { queries: { card: {} } },
		sys_integration: { read: true },
		// the follow-up's owner: a writer reads what it links, here by name only
		sys_user: { queries: { directory: {} } },
		tasks: { create: { fields: ['subject', 'detail', 'due_on', 'meeting', 'owner'] } }
	}
});
