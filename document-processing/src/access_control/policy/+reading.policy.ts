import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description: 'For automations: open files, write what was read, and recheck against lookups.',
	grants: {
		document_types: { read: true },
		lookup_tables: { read: true },
		lookup_entries: { read: true },
		documents: {
			read: true,
			update: {
				fields: ['title', 'status', 'read_error', 'extracted', 'places', 'checks'],
				moves: {
					status: [
						'reading->needs_review',
						'reading->failed',
						'failed->reading',
						'failed->needs_review',
						'needs_review->reading'
					]
				}
			}
		},
		source_files: { read: true }
	}
});
