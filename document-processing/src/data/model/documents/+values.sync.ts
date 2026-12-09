import { sync } from '@norbital-ai/fuselage';
import { corrected, valuesOf } from '../../../lib/values.js';

/** The chosen documents' values as a sheet, whatever their types: one row a value, with its place in the files. */
export default sync('documents', 'values', {
	with: 'file',
	parser: ['xlsx', 'csv'],
	context: { documents: { kind: 'ref', to: 'documents', many: true } },
	schema: {
		doc_no: { kind: 'text' },
		title: { kind: 'text', optional: true },
		status: { kind: 'text' },
		document_type: { kind: 'text' },
		section: { kind: 'text' },
		line: { kind: 'int', optional: true },
		name: { kind: 'text' },
		value: { kind: 'text', optional: true },
		unit: { kind: 'text', optional: true },
		corrected: { kind: 'bool' },
		file: { kind: 'text', optional: true },
		page: { kind: 'int', optional: true }
	},
	read: function* (_, ctx) {
		return yield* ctx.refuse('errors.export_only');
	},
	write: function* ({ context, emit }, ctx) {
		yield* ctx.query(
			{
				documents: {
					where: { id: { in: context.documents } },
					document_type_id: { fields: ['title', 'sections'] },
					sources: { fields: ['title'] },
					limit: 200
				}
			},
			function* (batch) {
				yield* emit(
					batch.flatMap((document) =>
						valuesOf(
							document.document_type_id?.sections ?? null,
							corrected(document.extracted, document.corrections)
						).map((one) => {
							const place = document.places?.find(({ path }) => path === one.path);
							return {
								doc_no: document.doc_no,
								title: document.title,
								status: document.status,
								document_type: document.document_type_id?.title ?? '',
								section: one.section,
								line: one.line === null ? null : one.line + 1,
								name: one.field.title,
								value: one.value === null ? null : String(one.value),
								unit: one.field.unit ?? null,
								corrected: (document.corrections ?? []).some(({ path }) => path === one.path),
								file: document.sources.find(({ id }) => id === place?.file)?.title ?? null,
								page: place?.page ?? null
							};
						})
					)
				);
			}
		);
	}
});
