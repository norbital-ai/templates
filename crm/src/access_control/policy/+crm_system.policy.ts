import { policy } from '@norbital-ai/fuselage';

/** System access for CRM automations (activity filing, meeting notes, and speaker voice enrolment). */
export default policy({
	audience: 'system',
	description: 'System access for CRM activity filing, meeting notes, and voice enrolment.',
	grants: {
		companies: {
			read: true,
			create: {},
			update: {
				fields: [
					'name',
					'uen',
					'address',
					'domain',
					'website',
					'stage',
					'progress',
					'owner',
					'source',
					'follow_up_days',
					'industry',
					'description',
					'preferences',
					'region',
					'notes'
				],
				moves: {
					stage: [
						'lead->qualified',
						'lead->lost',
						'qualified->lead',
						'qualified->lost',
						'lead->client',
						'qualified->client',
						'client->qualified',
						'lost->client'
					]
				}
			}
		},
		contacts: { queries: { default: {}, crm: {} }, create: {}, update: {} },
		projects: {
			read: true,
			create: {},
			update: {
				fields: [
					'name',
					'summary',
					'capture_rules',
					'overview',
					'definitions',
					'implementation_scope',
					'data_migration',
					'milestones',
					'uat_tests',
					'fees',
					'decisions',
					'status',
					'target_on',
					'lead_contact_id',
					'signatory'
				]
			}
		},
		activities: {
			read: true,
			create: {},
			update: {
				moves: { status: ['open->done', 'open->cancelled', 'done->open', 'cancelled->open'] }
			}
		},
		tasks: {
			read: true,
			create: {},
			update: {
				fields: [
					'subject',
					'kind',
					'detail',
					'attachments',
					'due_on',
					'owner',
					'status',
					'company',
					'project_id',
					'contact_id',
					'meeting'
				],
				moves: { status: ['open->done', 'open->cancelled', 'done->open', 'cancelled->open'] }
			}
		},
		issues: { read: true, create: {}, update: {} },
		project_documents: { read: true, create: {}, update: {} },
		meeting_recordings: { crud: true },
		meeting_speakers: { read: true, create: {}, update: {} },
		workspace_settings: {
			read: true,
			create: {},
			update: {
				fields: [
					'seller_name',
					'offering_summary',
					'research_focus',
					'projects_prompt',
					'email_guidance',
					'sender_name',
					'apollo_projects_variable'
				]
			}
		},
		products: { crud: true },
		potential_projects: { crud: true },
		sequences: { crud: true },
		cohorts: {
			crud: true,
			update: { moves: { status: ['draft->done', 'launched->done'] } }
		},
		cohort_members: {
			crud: true,
			update: { fields: ['meeting_booked'] }
		},
		sys_user: { queries: { directory: {} } }
	}
});
