import { policy } from '@norbital-ai/fuselage';

export default policy({
	description: 'Approve or reject documents, and open one again.',
	capabilities: { apps: ['documents'], automations: ['show_source'] },
	grants: {
		document_types: { read: true },
		documents: {
			read: { history: true },
			update: {
				fields: ['status', 'review_note'],
				moves: {
					status: [
						'needs_review->approved',
						'needs_review->rejected',
						'approved->needs_review',
						'rejected->needs_review'
					]
				}
			}
		},
		source_files: { read: true }
	}
});
