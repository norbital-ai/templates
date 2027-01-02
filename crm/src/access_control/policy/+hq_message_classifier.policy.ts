import { policy } from '@norbital-ai/fuselage';

/**
 * `classify_messages` and its intake agent, which read what outsiders wrote: they file a message and change only the
 * contacts, follow-ups and project ideas it asks for, never a company, a job, a cohort or the settings.
 */
export default policy({
	audience: 'system',
	description:
		'Classifies inbound messages and applies evidence-backed contact, follow-up task, and potential project updates without modifying workspace settings, projects, or cohorts.',
	grants: {
		companies: { read: true },
		projects: { read: true },
		workspace_settings: { read: true },
		cohorts: { read: true },
		activities: {
			read: true,
			update: {
				fields: [
					'classification',
					'classified_by',
					'classified_at',
					'reason',
					'company',
					'project_id',
					'contact_id'
				]
			}
		},
		contacts: {
			queries: { crm: {} },
			create: {
				fields: [
					'full_name',
					'job_title',
					'email',
					'phone',
					'telegram',
					'slack',
					'discord',
					'company_id',
					'is_primary',
					'seniority',
					'notes'
				]
			},
			update: {
				fields: [
					'job_title',
					'email',
					'phone',
					'telegram',
					'slack',
					'discord',
					'seniority',
					'notes'
				]
			}
		},
		tasks: {
			read: true,
			create: {
				fields: [
					'subject',
					'kind',
					'detail',
					'due_on',
					'owner',
					'company',
					'project_id',
					'contact_id'
				]
			},
			update: {
				fields: [
					'subject',
					'kind',
					'detail',
					'due_on',
					'owner',
					'status',
					'company',
					'project_id',
					'contact_id'
				],
				moves: { status: ['open->done'] }
			}
		},
		potential_projects: {
			read: true,
			create: { fields: ['company', 'summary', 'rank', 'status'] },
			update: { fields: ['summary', 'rank', 'status'] }
		},
		sys_user: { queries: { directory: {} } },
		sys_conversation: { read: true },
		sys_message: { read: true },
		sys_integration: { read: true }
	}
});
