import { BigDecimal, Effect } from 'effect';
import { type CreatedRow, model, type StoredRow, type WriteCtx } from '@norbital-ai/fuselage';

type Payment = Pick<
	CreatedRow<'source_payments'>,
	| 'source'
	| 'order'
	| 'invoice'
	| 'external_code'
	| 'kind'
	| 'reference'
	| 'source_updated_at'
	| 'currency'
	| 'amount'
	| 'active'
>;
/** A payment applies to this ledger's confirmed order (and its issued invoice) and never moves once written. */
const settle = Effect.fnUntraced(function* (
	rows: readonly { readonly value: Payment; readonly old: StoredRow<'source_payments'> | null }[],
	ctx: WriteCtx<'source_payments'>
) {
	const orderIds = [...new Set(rows.flatMap(({ value }) => value.order ?? []))];
	const invoiceIds = [...new Set(rows.flatMap(({ value }) => value.invoice ?? []))];
	const { orders, transactions: invoices } = yield* ctx.query({
		orders: {
			where: { id: { in: orderIds } },
			fields: ['ledger', 'linked', 'currency'],
			limit: Math.max(1, orderIds.length)
		},
		transactions: {
			where: { id: { in: invoiceIds } },
			fields: ['order', 'kind', 'status', 'currency'],
			limit: Math.max(1, invoiceIds.length)
		}
	});
	for (const [i, { value, old }] of rows.entries()) {
		if (
			!value.order ||
			!value.reference?.trim() ||
			!value.source_updated_at ||
			value.amount == null ||
			BigDecimal.isZero(BigDecimal.fromStringUnsafe(value.amount)) ||
			(value.kind === 'refund'
				? BigDecimal.isPositive(BigDecimal.fromStringUnsafe(value.amount))
				: value.kind !== 'offset' &&
					BigDecimal.isNegative(BigDecimal.fromStringUnsafe(value.amount)))
		)
			return yield* ctx.refuse('errors.evidence_sealed', { row: i });
		const order = orders.rows.find((row) => row.id === value.order);
		if (order && order.ledger !== value.source)
			return yield* ctx.refuse('errors.ledger_mismatch', { row: i });
		if (!order || !order.linked || value.currency !== order.currency)
			return yield* ctx.refuse('errors.evidence_sealed', { row: i });
		if (
			old &&
			(value.order !== old.order ||
				value.external_code !== old.external_code ||
				value.reference !== old.reference ||
				value.currency !== old.currency ||
				value.source_updated_at < old.source_updated_at)
		)
			return yield* ctx.refuse('errors.evidence_sealed', { row: i });
		if (value.invoice) {
			const invoice = invoices.rows.find((row) => row.id === value.invoice);
			if (
				!invoice ||
				invoice.order !== value.order ||
				invoice.kind !== 'invoice' ||
				(invoice.status !== 'issued' &&
					!(
						invoice.status === 'void' &&
						old?.invoice === value.invoice &&
						value.active === false
					)) ||
				invoice.currency !== value.currency
			)
				return yield* ctx.refuse('errors.evidence_sealed', { row: i });
		}
	}
});
export default model('source_payments', {
	description: 'models.source_payments.description',
	record_label: 'record.reference',
	fields: {
		external_code: { kind: 'text' },
		kind: { kind: 'enum', values: ['receipt', 'payment', 'refund', 'offset'] },
		reference: { kind: 'text' },
		offset_against: { kind: 'text', optional: true },
		// the day Kingdee matched it to the invoice; `received_on` is the day the money came in
		settled_on: { kind: 'date' },
		received_on: { kind: 'date', optional: true },
		source_updated_at: { kind: 'instant' },
		currency: { kind: 'currency' },
		amount: { kind: 'money', currency: 'currency' },
		allocations: {
			kind: 'json',
			hidden: true,
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					line: { kind: 'text' },
					gross: { kind: 'decimal', scale: 8 },
					amount: { kind: 'decimal', scale: 8 }
				}
			}
		},
		active: { kind: 'bool', default: true },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		invoice: { kind: 'ref', to: 'transactions', optional: true },
		order: { kind: 'ref', to: 'orders', inverse: 'source_payments' }
	},
	// the payment ledger reads each payment's order (and its party) and invoice
	outputs: {
		default: {
			fields: 'all',
			order: { fields: 'all', ledger: { fields: ['name'] }, party: { fields: 'all' } },
			invoice: { fields: 'all' }
		},
		// the money a reader's commission is counted from; each policy says whose that is
		commission: {
			fields: ['kind', 'active', 'invoice', 'settled_on'],
			order: { fields: ['direction', 'linked', 'owner'] }
		}
	},
	constraints: {
		natural_key: { unique: ['source', 'external_code'], import_key: true },
		one_source_receipt_per_order: { unique: ['order', 'reference'] }
	},
	indexes: {
		by_order_active: { on: ['order', 'active'] },
		by_invoice_active: { on: ['invoice', 'active'] },
		by_active_settled: { on: ['active', 'settled_on'] }
	},
	// the sync alone writes payments (no local columns); its rows pass through these checks
	create: {
		fields: [
			'external_code',
			'kind',
			'reference',
			'offset_against',
			'settled_on',
			'received_on',
			'source_updated_at',
			'currency',
			'amount',
			'allocations',
			'active',
			'source',
			'invoice',
			'order'
		],
		transform: function* (changes, ctx) {
			yield* settle(
				changes.map(({ after }) => ({ value: after, old: null })),
				ctx
			);
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: [
			'external_code',
			'kind',
			'reference',
			'offset_against',
			'settled_on',
			'received_on',
			'source_updated_at',
			'currency',
			'amount',
			'allocations',
			'active',
			'source',
			'invoice',
			'order'
		],
		transform: function* (changes, ctx) {
			yield* settle(
				changes.map(({ before, after }) => ({ value: after, old: before })),
				ctx
			);
			return changes.map(({ set }) => set);
		}
	}
});
