import type { Id, WriteCtx } from '@norbital-ai/fuselage';
import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { SOURCE_FILE } from '../../../../lib/source-file.js';

/** A document that is decided keeps the files it was decided on. */
const open = Effect.fnUntraced(function* (
	documents: readonly Id<'documents'>[],
	ctx: WriteCtx<'source_files'>
) {
	const answer = yield* ctx.query({
		documents: {
			where: { id: { in: [...new Set(documents)] }, status: { in: ['approved', 'rejected'] } },
			fields: ['doc_no'],
			limit: 1
		}
	});
	if (answer.documents.rows.length > 0) return yield* ctx.refuse('errors.document_closed');
});

export default model('source_files', {
	description: 'One file of a document: a PDF, photo, scan, spreadsheet, Word or text file.',
	icon: 'lucide:file-up',
	record_label: 'record.title',
	fields: {
		document_id: { kind: 'ref', to: 'documents', inverse: 'sources', owned: true },
		title: { kind: 'text' },
		file: SOURCE_FILE
	},
	outputs: { default: 'all' },
	create: {
		fields: 'all',
		transform: function* (changes, ctx) {
			yield* open(
				changes.map(({ set }) => set.document_id),
				ctx
			);
			return changes.map(({ set }) => set);
		}
	},
	update: { fields: ['title'] },
	delete: {
		transform: function* (changes, ctx) {
			yield* open(
				changes.map(({ before }) => before.document_id),
				ctx
			);
		}
	}
});
