import { policy } from '@norbital-ai/fuselage';

/** Site & delivery authority: projects, large-scale WBS tasks, polymorphic activities, BIM files, contacts, and WhatsApp/email intake. */
export default policy({
	audience: 'member',
	extends: ['construction_read'],
	description:
		'Delivery writes for projects, BIM files, WBS tasks, polymorphic activities, contacts, and WhatsApp/email coordination messages.',
	grants: {
		projects: {
			read: true,
			create: {},
			update: {
				fields: {
					exclude: ['bim_summary', 'bim_compliance', 'bim_status', 'bim_revision', 'bim_error']
				},
				moves: 'all'
			}
		},
		cost_estimates: { read: true },
		project_files: {
			read: true,
			create: {},
			update: {
				fields: [
					'document_number',
					'title',
					'kind',
					'discipline',
					'status',
					'zone',
					'current_version',
					'autodesk_urn',
					'file',
					'notes'
				],
				moves: 'all'
			}
		},
		tasks: { read: true, create: {}, update: { moves: 'all' } },
		sustainability_logs: { crud: true },
		activities: { crud: true },
		contacts: { crud: true },
		project_messages: { read: true, create: {}, update: {} }
	}
});
