import { policy } from '@norbital-ai/fuselage';

/** The shared lead pipeline and customer CRM; it names no member, so the sales automations hold it too. */
export default policy({
	description: 'Shared lead pipeline and customer CRM.',
	grants: {
		// a lead moves through the pipeline; converting it makes it a client, and only an administrator reopens a lost one
		companies: {
			read: true,
			create: {},
			update: {
				moves: {
					stage: [
						'lead->qualified',
						'lead->lost',
						'qualified->lead',
						'qualified->lost',
						'lead->client',
						'qualified->client',
						'lost->client'
					]
				}
			}
		},
		contacts: { outputs: { default: {}, crm: {} }, create: {}, update: {} },
		projects: { read: true, create: {}, update: {} },
		// a signed copy is uploaded, never edited; only an administrator deletes a mistaken one
		signed_documents: { read: true, create: {} },
		activities: {
			read: true,
			create: {},
			// cancelling or reinstating a meeting writes it to its owner's Google Calendar
			update: { moves: { status: ['open->cancelled', 'cancelled->open'] } }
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
		notes: { read: true },
		template_documents: { read: true, update: { fields: ['drafting_instructions'] } },
		agreement_settings: { read: true },
		offering_settings: { read: true, create: {}, update: {} },
		products: { crud: true },
		// cold outreach: the prompt and sender, each company's potential projects, sequences and cohorts; a cohort is
		// launched by `launch_cohort` and finished by a person, and a person records only a member's booked meeting
		outreach_settings: {
			read: true,
			create: {},
			update: { fields: ['projects_prompt', 'sender_name', 'apollo_projects_variable'] }
		},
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
		// runs holding this policy name members (a follow-up's owner) by the directory
		sys_user: { outputs: { directory: {} } },
		// runs holding this policy check that their starter's team holds `sales`
		sys_team: { read: true }
	}
});
