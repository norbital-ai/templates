import { model, type EffectCtx, type Row } from '@norbital-ai/fuselage';
import { DEFAULT_PO_DOCUMENT_KIND, PRINTED } from '../../../../service/documents/+service.js';
export default model('po_document', {
	description: 'models.po_document.description',
	icon: 'lucide:paperclip',
	record_label: 'string(record.kind)',
	fields: {
		po: { kind: 'ref', to: 'purchase_order', inverse: 'documents', on_delete: 'cascade' },
		kind: {
			kind: 'enum',
			values: ['purchase_order', 'supporting', 'issued_lc', 'commercial_invoice', 'other'],
			default: DEFAULT_PO_DOCUMENT_KIND
		},
		file: {
			kind: 'file',
			accept: ['application/pdf', 'image/jpeg', 'image/png'],
			max: '5MiB'
		},
		read_status: { kind: 'enum', values: ['uploaded', 'checked', 'failed'], default: 'uploaded' },
		read_note: { kind: 'text', optional: true },
		printed: PRINTED
	},
	queries: {
		default: { fields: 'all', po: { fields: ['po_number'] } },
		row: { fields: 'all' }
	},
	create: {
		fields: ['po', 'kind', 'file'],
		effect: function* (changes, ctx) {
			yield* read(
				changes.map(({ after }) => after),
				ctx
			);
		}
	},
	update: {
		fields: ['kind', 'file', 'read_status', 'read_note', 'printed'],
		transform: function* (changes) {
			return changes.map((c) =>
				c.changed('file') || c.changed('kind')
					? { ...c.set, read_status: 'uploaded' as const, read_note: null, printed: null }
					: c.set
			);
		},
		effect: function* (changes, ctx) {
			yield* read(
				changes.filter((c) => c.changed('file') || c.changed('kind')).map(({ after }) => after),
				ctx
			);
		}
	},
	delete: {}
});

function* read(
	rows: readonly Pick<Row<'po_document'>, 'id' | 'revision' | 'po' | 'kind'>[],
	ctx: EffectCtx<'po_document'>
) {
	const orders = new Map(
		rows
			.filter((r) => r.kind === 'purchase_order')
			.map((r) => [r.po, `read:${r.po}:${r.id}:${r.revision}`])
	);
	for (const [po, key] of orders) yield* ctx.schedule('purchase_order_read', { po: [po] }, { key });
}
