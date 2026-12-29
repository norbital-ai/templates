import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { SOURCE_FILE } from '../../../../service/source_file/+service.js';

export default model('source_files', {
	description: 'models.source_files.description',
	icon: 'lucide:file-up',
	record_label: 'record.title',
	fields: {
		document_id: { kind: 'ref', to: 'documents', inverse: 'sources', owned: true },
		title: { kind: 'text' },
		file: SOURCE_FILE
	},
	queries: { default: 'all' },
	create: { fields: 'all' },
	update: { fields: ['title'] },
	delete: {
		transform: function* (changes, ctx) {
			const documentIds = [...new Set(changes.map(({ before }) => before.document_id))];
			const { documents, source_files } = yield* Effect.all(
				{
					documents: ctx.query.documents({
						name: 'row',
						where: { id: { in: documentIds } },
						omit: ['extracted', 'corrections', 'places', 'checks'],
						as_of: 'write',
						limit: documentIds.length
					}),
					source_files: ctx.query.source_files({
						name: 'default',
						where: { document_id: { in: documentIds } },
						omit: ['title', 'file'],
						as_of: 'write'
					})
				},
				{ concurrency: 'unbounded' }
			);
			const live = new Set(documents.rows.map((row) => row.id));
			const remaining = new Set(source_files.rows.map((row) => row.document_id));
			const row = changes.findIndex(
				({ before }) => live.has(before.document_id) && !remaining.has(before.document_id)
			);
			if (row >= 0) return yield* ctx.refuse('errors.last_file', { row });
		}
	}
});
