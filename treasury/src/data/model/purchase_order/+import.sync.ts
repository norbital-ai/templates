import { msg, sync, type Finding, type NoticeMsg, type SyncRow } from '@norbital-ai/fuselage';
import { paymentDay } from '../../../lib/purchasing.js';

const key = (value: string) => value.trim().toLowerCase();

/**
 * Purchase orders from a sheet, one row per new order, raised under the caller's own grants; Export writes the orders
 * the caller reads as the same sheet. A supplier is named as the business partner or one of its aliases. An order
 * already in the book, an unknown supplier, or a payment date that is neither a Tuesday nor a Friday refuses the file.
 */
export default sync('purchase_order', 'import', {
	with: 'file',
	parser: ['csv', 'xlsx'],
	schema: {
		po_number: { kind: 'text' },
		po_date: { kind: 'date', optional: true },
		supplier: { kind: 'text', optional: true },
		salesperson: { kind: 'text', optional: true },
		currency: { kind: 'currency', optional: true },
		ship_to_country: { kind: 'text', optional: true },
		lc_requested: { kind: 'bool', optional: true },
		payment_date: { kind: 'date', optional: true },
		notes: { kind: 'text', optional: true }
	},
	read: function* ({ records }, ctx) {
		const { purchase_order, business_partner } = yield* ctx.query({
			purchase_order: {
				where: { po_number: { in: records.map((r) => r.po_number.trim()) } },
				fields: ['po_number']
			},
			business_partner: { fields: ['name', 'aliases'] }
		});
		const taken = new Set(purchase_order.rows.map((po) => po.po_number));
		// a partner's own name before another's alias
		const partners = new Map(
			[
				...business_partner.rows.flatMap((p) =>
					(p.aliases ?? []).map((alias) => [key(alias), p.id] as const)
				),
				...business_partner.rows.map((p) => [key(p.name), p.id] as const)
			].filter(([name]) => name !== '')
		);
		const findings: Finding[] = [];
		const rows: (Omit<SyncRow<'purchase_order'>, '$id' | '$version'> & { readonly $at: number })[] =
			[];
		for (const rec of records) {
			const refuse = (field: string, message: NoticeMsg) =>
				findings.push({ at: rec.$at, field, message, severity: 'refuse' });
			const po_number = rec.po_number.trim();
			const named = rec.supplier?.trim() ?? '';
			const supplier = named === '' ? null : partners.get(key(named));
			if (po_number === '') refuse('po_number', 'errors.po_import_number_required');
			else if (taken.has(po_number))
				refuse('po_number', msg('errors.po_import_number_taken', { po_number }));
			else if (supplier === undefined)
				refuse('supplier', msg('errors.po_import_supplier_unknown', { name: named }));
			else if (!paymentDay(rec.payment_date ?? null))
				refuse('payment_date', 'errors.po_import_payment_day');
			else
				rows.push({
					$at: rec.$at,
					po_number,
					po_date: rec.po_date ?? null,
					supplier,
					salesperson: rec.salesperson?.trim() || null,
					currency: rec.currency ?? 'USD',
					ship_to_country: rec.ship_to_country?.trim() || null,
					lc_requested: rec.lc_requested ?? false,
					payment_date: rec.payment_date ?? null,
					notes: rec.notes?.trim() || null
				});
			taken.add(po_number);
		}
		return { rows, findings };
	},
	write: function* (_input, ctx) {
		const { purchase_order } = yield* ctx.query({
			purchase_order: {
				where: { is_cancelled: { eq: false }, po_number: { is_null: false } },
				fields: [
					'po_number',
					'po_date',
					'salesperson',
					'currency',
					'ship_to_country',
					'lc_requested',
					'payment_date',
					'notes'
				],
				supplier: { fields: ['name'] },
				order_by: { po_date: 'desc' }
			}
		});
		return purchase_order.rows.map((po) => ({
			...po,
			po_number: po.po_number ?? '',
			supplier: po.supplier?.name ?? null
		}));
	}
});
