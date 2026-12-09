import { policy } from '@norbital-ai/fuselage';

export default policy({
	description:
		'Add documents, correct the values read from them, mark where a value is, and export.',
	capabilities: { apps: ['documents'], automations: ['read_document', 'show_source'] },
	grants: {
		document_types: { read: true },
		documents: {
			read: { history: true },
			create: { fields: ['document_type_id', 'title'], sources: { fields: ['title', 'file'] } },
			update: { fields: ['title', 'corrections', 'places'] },
			delete: {
				where: { status: { in: ['reading', 'failed', 'needs_review', 'rejected'] } },
				refuse: 'errors.document_approved'
			}
		},
		source_files: { read: true, create: {}, update: {}, delete: {} }
	}
});
