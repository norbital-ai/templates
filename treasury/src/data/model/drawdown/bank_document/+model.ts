import { model } from '@norbital-ai/fuselage';
import { ADVICE, ADVICE_NEEDS, gives } from '../../../../service/charges/+service.ts';
import { PRINTED } from '../../../../service/documents/+service.js';

export default model('bank_document', {
	description: 'models.bank_document.description',
	icon: 'lucide:file-scan',
	record_label: "record.advice_reference != null ? record.advice_reference : 'Advice'",
	fields: {
		bank: {
			kind: 'ref',
			to: 'bank',
			inverse: 'documents',
			optional: true,
			on_delete: 'set_null'
		},
		drawdown: {
			kind: 'ref',
			to: 'drawdown',
			inverse: 'documents',
			optional: true,
			on_delete: 'set_null'
		},
		doc_type: {
			kind: 'enum',
			values: ['drawdown_advice', 'settlement_advice', 'other'],
			default: 'other'
		},
		advice_reference: { kind: 'text', optional: true },
		advice_date: { kind: 'date', optional: true },
		file: { kind: 'file', accept: ['application/pdf'], max: '5MiB' },
		extracted: { kind: 'json', shape: ADVICE, optional: true },
		printed: PRINTED,
		read_status: {
			kind: 'enum',
			values: ['uploaded', 'checked', 'applied', 'failed'],
			default: 'uploaded',
			transitions: {
				uploaded: ['checked', 'failed'],
				checked: ['applied', 'uploaded', 'failed'],
				failed: ['uploaded'],
				applied: []
			}
		},
		read_note: { kind: 'text', optional: true }
	},
	constraints: {
		submitted_advice: {
			locked: { read_status: { eq: 'applied' } },
			message: 'errors.advice_submitted'
		},
		applied_evidence: {
			check: {
				or: [
					{ read_status: { ne: 'applied' } },
					{
						and: [
							{ drawdown: { is_null: false } },
							{ extracted: { is_null: false } },
							{ doc_type: { ne: 'other' } }
						]
					}
				]
			},
			message: 'errors.advice_unmatched'
		}
	},
	queries: {
		default: {
			fields: 'all',
			bank: { fields: ['code'] },
			drawdown: { fields: ['bank_reference', 'product', 'currency', 'amount', 'status'] }
		},
		row: { fields: 'all' },
		attention: {
			fields: [
				'advice_reference',
				'doc_type',
				'advice_date',
				'drawdown',
				'extracted',
				'read_status'
			],
			drawdown: { fields: ['status'] }
		}
	},
	create: {
		fields: { exclude: ['extracted', 'printed', 'read_status', 'read_note'] },
		effect: function* (changes, ctx) {
			for (const { after } of changes)
				yield* ctx.schedule(
					'bank_document_read',
					{ advice: [after.id] },
					{ key: `read:${after.id}:${after.revision}` }
				);
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes) {
			return changes.map((change) => {
				if (
					change.changed('file') ||
					(change.changed('read_status') && change.after.read_status === 'uploaded')
				) {
					return {
						...change.set,
						extracted: null,
						printed: null,
						read_status: 'uploaded' as const,
						read_note: null
					};
				}
				if (
					change.changed('extracted') &&
					change.after.extracted !== null &&
					!change.changed('doc_type') &&
					change.after.doc_type !== change.after.extracted.doc_type
				) {
					return { ...change.set, doc_type: change.after.extracted.doc_type };
				}
				return change.set;
			});
		},
		effect: function* (changes, ctx) {
			for (const change of changes) {
				const doc = change.after;
				if (
					change.changed('file') ||
					(change.changed('read_status') && doc.read_status === 'uploaded')
				) {
					yield* ctx.schedule(
						'bank_document_read',
						{ advice: [doc.id] },
						{ key: `read:${doc.id}:${doc.revision}` }
					);
					continue;
				}
				if (
					doc.read_status !== 'checked' ||
					doc.extracted === null ||
					doc.drawdown === null ||
					doc.doc_type === 'other' ||
					!(change.changed('extracted') || change.changed('drawdown') || change.changed('doc_type'))
				)
					continue;
				const read = doc.extracted;
				if (read.doc_type === 'other') continue;
				const charges = (read.charges ?? []).map((c) => ({
					charge_type: c.charge_type,
					amount: c.amount_usd,
					description: c.description ?? null
				}));
				if (doc.doc_type === 'drawdown_advice' && gives(read, ADVICE_NEEDS.drawdown_advice)) {
					yield* ctx.schedule(
						'drawdown_record_advice',
						{
							line: [doc.drawdown],
							bank_reference: read.bank_reference,
							start_date: read.start_date,
							due_date: read.due_date,
							...(read.interest_rate_pct == null
								? {}
								: { interest_rate_pct: read.interest_rate_pct }),
							charges,
							document: doc.id
						},
						{ key: `advice:${doc.id}:${doc.revision}` }
					);
				} else if (
					doc.doc_type === 'settlement_advice' &&
					gives(read, ADVICE_NEEDS.settlement_advice)
				) {
					yield* ctx.schedule(
						'drawdown_settle',
						{
							line: [doc.drawdown],
							settlement_date: read.due_date,
							principal: read.principal,
							interest: read.interest_amount,
							...(read.interest_rate_pct == null
								? {}
								: { interest_rate_pct: read.interest_rate_pct }),
							charges,
							document: doc.id
						},
						{ key: `advice:${doc.id}:${doc.revision}` }
					);
				}
			}
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const row = changes.findIndex(({ before }) => before.read_status === 'applied');
			if (row >= 0) return yield* ctx.refuse('errors.advice_submitted', { row });
		}
	}
});
