import { policy } from '@norbital-ai/fuselage';

/**
 * What the workspace's own background work holds, by nobody's team: importing, enriching and researching leads (with the
 * host's web search) and proposing their potential projects, launching and syncing outreach cohorts through Apollo,
 * sending documents and outreach, reminding follow-up owners, filing new conversations under their
 * contacts, and transcribing meetings.
 */
export default policy({
	description:
		'Background work: import and research leads, launch and sync outreach cohorts, send documents, remind follow-up owners, file new client conversations, and transcribe meetings.',
	grants: {
		companies: { read: true, create: {}, update: {} },
		project_documents: { read: { history: true } },
		contacts: { outputs: { crm: {} }, create: {}, update: {} },
		template_documents: { read: true },
		agreement_settings: { read: true },
		offering_settings: { read: true },
		products: { read: true },
		projects: { read: true, update: {} },
		tasks: { read: true, create: {}, update: {} },
		activities: { read: { history: true }, create: {}, update: {} },
		meeting_recordings: { read: { history: true }, create: {}, update: {} },
		// a speaker's contact shows by name: the voice profile stays with the Sales policy
		// how far captured history has been filed: `sync_messages` alone moves it
		message_filing: { read: true, create: {}, update: {} },
		meeting_speakers: { outputs: { crm: {} }, create: {}, delete: {} },
		sys_user: { read: true },
		sys_conversation: { read: true },
		sys_message: { read: true },
		sys_integration: { read: true },
		// Apollo's saved contacts, as the Apollo sync mirrors them and lead import reads them
		apollo_contacts: { read: true, create: {}, update: {} },
		// cold outreach: proposals from research, a cohort's launch and its Apollo progress
		outreach_settings: { read: true, update: {} },
		potential_projects: { crud: true },
		sequences: { read: true },
		cohorts: { read: true, update: { moves: { status: ['draft->launched'] } } },
		cohort_members: { read: true, update: {} }
	},
	capabilities: { tools: ['web_search'] }
});
