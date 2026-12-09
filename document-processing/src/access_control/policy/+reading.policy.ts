import { policy } from '@norbital-ai/fuselage';

export default policy({
	description: 'For automations: open files, and write what was read.',
	grants: {
		document_types: { read: true },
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
