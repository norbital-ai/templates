import { policy } from '@norbital-ai/fuselage';
import { DEFAULT_PO_DOCUMENT_KIND } from '../../service/documents/+service.js';

const OWN = { created_by: { eq: { var: 'actor.id' } } } as const;
const OWN_PO = { po: { is: OWN } } as const;
const PURCHASER_KINDS: readonly string[] = ['purchase_order', 'supporting', 'other'];
export default policy({
	description: 'Purchasing: raise and change your own purchase orders; prepare financing requests.',
	capabilities: {
		apps: ['purchasing'],
		automations: ['facility_form_read', 'facility_form_pack', 'purchase_order_read']
	},
	grants: {
		business_partner: { read: true },
		purchase_order: {
			read: { where: OWN },
			create: {},
			update: {
				fields: [
					'po_number',
					'po_date',
					'supplier',
					'salesperson',
					'currency',
					'ship_to_country',
					'lc_requested',
					'is_cancelled',
					'payment_date',
					'notes'
				],
				lines: { fields: ['item', 'quantity', 'amount'] },
				verdict: function* (changes, ctx) {
					const away = changes.findIndex(
						({ before }) => ctx.actor.kind !== 'member' || before.created_by !== ctx.actor.id
					);
					if (away >= 0) return yield* ctx.refuse('errors.po_owner', { row: away });
					const purchase_order = yield* ctx.query.purchase_order({
						name: 'row',
						where: { id: { in: changes.map(({ before }) => before.id) } }
					});
					const invoiced = new Set(
						purchase_order.rows.filter((p) => p.invoice_count > 0).map((p) => p.id)
					);
					const row = changes.findIndex(({ before }) => invoiced.has(before.id));
					return row < 0 ? ctx.allow() : yield* ctx.refuse('errors.po_invoiced', { row });
				}
			}
		},
		po_line: { read: { where: OWN_PO } },
		invoice: { read: { where: OWN_PO } },
		invoice_line: { read: { where: { invoice: { is: OWN_PO } } } },
		po_financing: { read: { where: { purchase_order: { is: OWN } } } },
		po_document: {
			read: { where: OWN_PO },
			create: {
				verdict: function* (changes, ctx) {
					if (ctx.actor.kind !== 'member') return yield* ctx.refuse('errors.po_owner');
					const purchase_order = yield* ctx.query.purchase_order({
						name: 'row',
						where: {
							id: { in: changes.map(({ after }) => after.po) },
							created_by: { eq: ctx.actor.id }
						}
					});
					const own = new Set(purchase_order.rows.map((p) => p.id));
					const away = changes.findIndex(({ after }) => !own.has(after.po));
					if (away >= 0) return yield* ctx.refuse('errors.po_owner', { row: away });
					const kind = changes.findIndex(
						({ after }) => !PURCHASER_KINDS.includes(after.kind ?? DEFAULT_PO_DOCUMENT_KIND)
					);
					return kind < 0
						? ctx.allow()
						: yield* ctx.refuse('errors.po_document_kind', { row: kind });
				}
			},
			update: {
				fields: ['kind', 'file'],
				verdict: function* (changes, ctx) {
					if (ctx.actor.kind !== 'member') return yield* ctx.refuse('errors.po_owner');
					const member = ctx.actor.id;
					const uploader = changes.findIndex(({ before }) => before.created_by !== member);
					if (uploader >= 0)
						return yield* ctx.refuse('errors.po_document_owner', { row: uploader });
					const purchase_order = yield* ctx.query.purchase_order({
						name: 'row',
						where: {
							id: { in: changes.map(({ before }) => before.po) },
							created_by: { eq: member }
						}
					});
					const own = new Set(purchase_order.rows.map((p) => p.id));
					const away = changes.findIndex(({ before }) => !own.has(before.po));
					if (away >= 0) return yield* ctx.refuse('errors.po_owner', { row: away });
					const kind = changes.findIndex(
						({ before, after }) =>
							!PURCHASER_KINDS.includes(before.kind) || !PURCHASER_KINDS.includes(after.kind)
					);
					return kind < 0
						? ctx.allow()
						: yield* ctx.refuse('errors.po_document_kind', { row: kind });
				}
			},
			delete: { where: OWN, refuse: 'errors.po_document_owner' }
		},
		facility_form: {
			read: { where: OWN },
			create: {},
			update: { where: OWN, refuse: 'errors.form_owner' }
		},
		facility_attachment: { read: { where: { form: { is: OWN } } } }
	}
});
