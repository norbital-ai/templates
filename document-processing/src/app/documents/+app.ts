import { app } from '@norbital-ai/fuselage';

export default app({
	title: 'app.documents.title',
	description: 'app.documents.description',
	icon: 'lucide:file-check-2',
	banner: 'app-media/documents.webp',
	policies: ['document_processing', 'document_review'],
	pages: {
		documents: {
			title: 'app.documents.title',
			icon: 'lucide:file-check-2',
			landmarks: {
				status: {
					label: 'app.documents.guide_status',
					model: 'documents',
					access: 'read',
					scope: true
				},
				documents: { label: 'app.documents.guide_documents', model: 'documents', access: 'read' },
				'documents:new': {
					label: 'app.documents.guide_new',
					model: 'documents',
					access: 'create'
				},
				'documents:actions': {
					label: 'app.documents.guide_actions',
					model: 'documents',
					access: 'read'
				}
			}
		}
	}
});
