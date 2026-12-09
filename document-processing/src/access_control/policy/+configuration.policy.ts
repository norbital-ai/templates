import { policy } from '@norbital-ai/fuselage';

export default policy({
	description: 'Set up document types and the lookup tables they check against.',
	capabilities: { apps: ['configuration'] },
	grants: {
		document_types: {
			read: { history: true },
			create: {},
			update: { moves: 'all' },
			delete: {}
		},
		lookup_tables: { crud: true, read: { history: true } },
		lookup_entries: { crud: true, read: { history: true } }
	}
});
