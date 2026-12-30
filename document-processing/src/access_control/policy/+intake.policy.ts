import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description:
		'For an envoy: add a document from the files someone sends, and say how its reading went.',
	grants: {
		document_types: { read: true },
		documents: {
			read: true,
			create: { fields: ['document_type_id', 'title'], sources: { fields: ['title', 'file'] } }
		},
		source_files: { read: true, create: {} }
	}
});
