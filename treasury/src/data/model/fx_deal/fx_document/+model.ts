import { model, type EffectCtx, type Row } from '@norbital-ai/fuselage';
import { PRINTED } from '../../../../service/documents/+service.js';
import { FX_READ } from '../../../../service/fx/+service.ts';

export default model('fx_document', {
	description: 'models.fx_document.description',
	icon: 'lucide:file-scan',
	record_label: 'record.bank_reference != null ? record.bank_reference : string(record.kind)',
	fields: {
		bank: {
			kind: 'ref',
			to: 'bank',
			inverse: 'fx_documents',
			optional: true,
			on_delete: 'set_null'
		},
		deal: {
			kind: 'ref',
			to: 'fx_deal',
			inverse: 'documents',
			optional: true,
			on_delete: 'set_null'
		},
		kind: {
			kind: 'enum',
			values: ['term_sheet', 'confirmation', 'notice', 'letter', 'other'],
			default: 'other'
		},
		file: { kind: 'file', accept: ['application/pdf', 'image/jpeg', 'image/png'], max: '5MiB' },
		bank_reference: { kind: 'text', max: 100, optional: true },
		trade_date: { kind: 'date', optional: true },
		signed: { kind: 'bool', optional: true },
		extracted: { kind: 'json', shape: FX_READ, optional: true },
		printed: PRINTED,
		read_status: {
			kind: 'enum',
			values: ['uploaded', 'checked', 'filed', 'failed'],
			default: 'uploaded',
			transitions: {
				uploaded: ['checked', 'filed', 'failed'],
				checked: ['filed', 'uploaded', 'failed'],
				filed: ['uploaded'],
				failed: ['uploaded']
			}
		},
		read_note: { kind: 'text', optional: true }
	},
	queries: {
		default: {
			fields: 'all',
			bank: { fields: ['code'] },
			deal: { fields: ['pair', 'structure', 'status', 'bank_reference'] }
		},
		row: { fields: 'all' },
		attention: { fields: ['kind', 'bank_reference', 'trade_date', 'read_status'] }
	},
	create: {
		fields: ['bank', 'deal', 'kind', 'file'],
		effect: function* (changes, ctx) {
			yield* read(
				changes.map(({ after }) => after),
				ctx
			);
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes) {
			return changes.map((c) =>
				c.changed('file') || (c.changed('read_status') && c.after.read_status === 'uploaded')
					? {
							...c.set,
							extracted: null,
							printed: null,
							read_status: 'uploaded' as const,
							read_note: null
						}
					: c.set
			);
		},
		effect: function* (changes, ctx) {
			yield* read(
				changes
					.filter(
						(c) =>
							c.changed('file') || (c.changed('read_status') && c.after.read_status === 'uploaded')
					)
					.map(({ after }) => after),
				ctx
			);
		}
	},
	delete: {}
});

function* read(
	rows: readonly Pick<Row<'fx_document'>, 'id' | 'revision'>[],
	ctx: EffectCtx<'fx_document'>
) {
	for (const r of rows)
		yield* ctx.schedule(
			'fx_document_read',
			{ document: [r.id] },
			{ key: `read:${r.id}:${r.revision}` }
		);
}
