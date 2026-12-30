import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'member',
	extends: ['document_processing'],
	description: 'Approve or reject documents, and open one again.',
	grants: {
		documents: {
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
		}
	}
});
