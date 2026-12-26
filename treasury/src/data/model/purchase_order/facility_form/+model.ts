import { Effect } from 'effect';
import { model, type Id, type WriteCtx } from '@norbital-ai/fuselage';

export default model('facility_form', {
	description: 'models.facility_form.description',
	icon: 'lucide:file-signature',
	record_label: "record.po_number != null ? record.po_number : 'Facility form'",
	fields: {
		purchase_order: {
			kind: 'ref',
			to: 'purchase_order',
			inverse: 'facility_forms',
			optional: true,
			on_delete: 'set_null'
		},
		po_number: { kind: 'text', max: 60, optional: true },
		po_date: { kind: 'date', optional: true },
		ship_date: { kind: 'date', optional: true },
		payment_terms: { kind: 'text', optional: true },
		shipping_terms: { kind: 'text', optional: true },
		customer_po_number: { kind: 'text', optional: true },
		requested_by: { kind: 'text', optional: true },
		buyer: { kind: 'text', optional: true },
		vendor: { kind: 'text', optional: true },
		facility_required: { kind: 'enum', values: ['tt', 'lc'], optional: true },
		currency: { kind: 'currency', optional: true },
		amount: { kind: 'money', currency: 'currency', scale: 2, optional: true },
		latest_shipment_date: { kind: 'date', optional: true },
		partial_shipment: { kind: 'bool', default: false },
		transhipment: { kind: 'bool', default: false },
		shipment_from: { kind: 'text', optional: true },
		shipment_to: { kind: 'text', optional: true },
		freight: { kind: 'text', optional: true },
		lc_expiry_date: { kind: 'date', optional: true },
		documents_presentation_days: { kind: 'int', min: 0, optional: true },
		expected_arrival: { kind: 'text', optional: true },
		intended_period_of_sales: { kind: 'text', optional: true },
		projected_sales: { kind: 'text', optional: true },
		purpose: { kind: 'text', optional: true },
		product_description: { kind: 'text', optional: true },
		pay_by_date: { kind: 'date', optional: true },
		remarks: { kind: 'text', optional: true },
		read_status: {
			kind: 'enum',
			values: ['uploaded', 'checked', 'differs', 'failed'],
			default: 'uploaded'
		},
		read_note: { kind: 'text', optional: true }
	},
	indexes: { by_po: { text: ['po_number', 'vendor', 'customer_po_number'] } },
	queries: {
		default: {
			fields: 'all',
			purchase_order: { fields: ['po_number', 'lc_requested'] },
			attachments: { fields: ['kind', 'title', 'file'] }
		},
		row: { fields: 'all' },
		attention: {
			fields: [
				'po_number',
				'currency',
				'amount',
				'pay_by_date',
				'facility_required',
				'read_status'
			],
			attachments: { fields: [] }
		}
	},
	create: {
		fields: { exclude: ['read_status', 'read_note'] },
		attachments: { fields: ['kind', 'title', 'file'] },
		transform: function* (changes, ctx) {
			return {
				sets: changes.map((c) => c.set),
				with: yield* syncPoLcRequested(
					changes.map((c) => ({
						id: null,
						beforePo: null,
						beforeReq: null,
						afterPo: c.after.purchase_order ?? null,
						afterReq: c.after.facility_required ?? null
					})),
					ctx
				)
			};
		}
	},
	update: {
		fields: 'all',
		attachments: { fields: ['kind', 'title', 'file'] },
		transform: function* (changes, ctx) {
			return {
				sets: changes.map((c) => c.set),
				with: yield* syncPoLcRequested(
					changes.map((c) => ({
						id: c.before.id,
						beforePo: c.before.purchase_order ?? null,
						beforeReq: c.before.facility_required ?? null,
						afterPo: c.after.purchase_order ?? null,
						afterReq: c.after.facility_required ?? null
					})),
					ctx
				)
			};
		}
	}
});

type FormDelta = {
	readonly id: Id<'facility_form'> | null;
	readonly beforePo: Id<'purchase_order'> | null;
	readonly beforeReq: 'tt' | 'lc' | null;
	readonly afterPo: Id<'purchase_order'> | null;
	readonly afterReq: 'tt' | 'lc' | null;
};

function* syncPoLcRequested(deltas: readonly FormDelta[], ctx: WriteCtx<'facility_form'>) {
	const setTrue = new Set<Id<'purchase_order'>>();
	const maybeClear = new Set<Id<'purchase_order'>>();
	for (const d of deltas) {
		if (d.afterReq === 'lc' && d.afterPo !== null) setTrue.add(d.afterPo);
		if (
			d.beforeReq === 'lc' &&
			d.beforePo !== null &&
			(d.afterReq !== 'lc' || d.afterPo !== d.beforePo)
		)
			maybeClear.add(d.beforePo);
	}
	for (const id of setTrue) maybeClear.delete(id);
	const allPos = [...new Set([...setTrue, ...maybeClear])];
	if (allPos.length === 0) return {};
	const touchedFormIds = new Set(deltas.flatMap((d) => (d.id === null ? [] : [d.id])));
	const { purchase_order, otherForms } = yield* Effect.all(
		{
			purchase_order: ctx.query.purchase_order({ name: 'row', where: { id: { in: allPos } } }),
			otherForms: ctx.query.facility_form({
				name: 'row',
				where: { purchase_order: { in: [...maybeClear] }, facility_required: { eq: 'lc' } }
			})
		},
		{ concurrency: 'unbounded' }
	);
	const stillHasLc = new Set(
		otherForms.rows.flatMap((f) =>
			!touchedFormIds.has(f.id) && f.purchase_order !== null ? [f.purchase_order] : []
		)
	);
	const update = purchase_order.rows.flatMap((target) => {
		if (setTrue.has(target.id))
			return target.lc_requested ? [] : [{ target, set: { lc_requested: true } }];
		if (maybeClear.has(target.id) && !stillHasLc.has(target.id))
			return target.lc_requested ? [{ target, set: { lc_requested: false } }] : [];
		return [];
	});
	return update.length === 0 ? {} : { purchase_order: { update } };
}
