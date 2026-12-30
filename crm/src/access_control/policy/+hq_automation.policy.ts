import { policy } from '@norbital-ai/fuselage';

/**
 * Background work held by no user team: lead import/research, outreach launch/sync, message filing/replies,
 * follow-up reminders, meeting transcription, evidence extraction, and Google Doc meeting notes.
 */
export default policy({
	audience: 'system',
	description:
		'Background work: import and research leads, launch and sync outreach cohorts, send messages, remind follow-up owners, file new client conversations, transcribe meetings, and write them into their Google Docs.',
	grants: {
		companies: { read: true, create: {}, update: {} },
		project_documents: { read: { history: true } },
		contacts: { queries: { crm: {} }, create: {}, update: {} },
		workspace_settings: { read: true, update: {} },
		products: { read: true },
		projects: { read: true, update: {} },
		tasks: { read: true, create: {}, update: {} },
		activities: { read: { history: true }, create: {}, update: {} },
		meeting_recordings: { read: { history: true }, create: {}, update: {} },
		message_filing: { read: true, create: {}, update: {} },
		meeting_speakers: { queries: { crm: {} }, create: {}, delete: {} },
		sys_user: { read: true },
		sys_conversation: { read: true },
		sys_message: { read: true },
		sys_integration: { read: true },
		apollo_contacts: { read: true, create: {}, update: {} },
		potential_projects: { crud: true },
		sequences: { read: true },
		cohorts: { read: true, update: { moves: { status: ['draft->launched'] } } },
		cohort_members: { read: true, update: {} }
	},
	tools: ['web_search']
});
