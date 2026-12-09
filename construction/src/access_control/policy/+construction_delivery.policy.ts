import { policy } from '@norbital-ai/fuselage';

/** Site & delivery authority: projects, large-scale WBS tasks, polymorphic activities, BIM files, contacts, and WhatsApp/email intake. */
export default policy({
	description:
		'Delivery writes for projects, BIM files, WBS tasks, polymorphic activities, contacts, and WhatsApp/email coordination messages.',
	grants: {
		projects: { read: true, create: {}, update: { moves: 'all' } },
		cost_estimates: {
			read: true,
			update: {
				fields: ['status'],
				moves: { status: ['draft->void', 'reviewed->void', 'baselined->void'] }
			}
		},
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
	},
	capabilities: {
		// `analyze_bim_file` runs its preparation for delivery; its pricing refuses a starter without commercial authority
		automations: ['sync_messages', 'analyze_bim_file'],
		syncs: ['tasks.autodesk_schedule', 'project_files.autodesk_files']
	}
});
