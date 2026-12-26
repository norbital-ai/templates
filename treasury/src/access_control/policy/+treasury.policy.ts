import { policy } from '@norbital-ai/fuselage';

export default policy({
	description: 'Treasury: change banks, facilities, lines, charges, month-ends; link POs to lines.',
	capabilities: {
		apps: ['treasury', 'hedging', 'purchasing', 'configuration'],
		automations: [
			'facility_form_read',
			'facility_form_pack',
			'purchase_order_read',
			'drawdown_allocate',
			'drawdown_earmark_po',
			'drawdown_cancel',
			'drawdown_record_advice',
			'drawdown_settle',
			'drawdown_close_bill',
			'bank_document_read',
			'month_end_lock',
			'month_end_unlock',
			'fx_document_read',
			'fx_proposal_read',
			'treasury_overview',
			'treasury_costs',
			'month_end_preview',
			'drawdown_analysis',
			'hedging_snapshot'
		],
		syncs: ['fx_rate.mas_rates']
	},
	grants: {
		bank: { read: true, create: {}, update: {} },
		watch_point: { read: true, create: {}, update: {} },
		letter_of_offer: { read: true, create: {}, update: {}, delete: {} },
		facility: { read: true, create: {}, update: {} },
		facility_fee: { read: true },
		sub_limit: { read: true, create: {}, update: {} },
		business_partner: { read: true, create: {}, update: {} },
		supplier_bank: { read: true },
		drawdown: {
			read: true,
			create: {},
			update: {
				fields: { exclude: ['settlement_date', 'settled_interest', 'settled_by'] },
				charges: {
					fields: ['charge_type', 'stage', 'description', 'currency', 'amount', 'fx_rate_to_usd']
				},
				verdict: function* (changes, ctx) {
					const bypass = changes.findIndex(
						({ before, after }) =>
							before.status !== after.status &&
							(after.status === 'active' || after.status === 'settled')
					);
					return bypass < 0
						? ctx.allow()
						: yield* ctx.refuse('errors.advice_approval_required', { row: bypass });
				}
			}
		},
		drawdown_charge: { read: true },
		bank_document: { crud: true },
		month_end: { read: true, update: { fields: ['notes'] } },
		month_end_line: { read: true },
		fx_rate: { read: true, create: {}, update: {} },
		fx_deal: { crud: true },
		fx_fixing: { read: true },
		fx_document: { crud: true },
		fx_proposal: { crud: true },
		purchase_order: { read: true, update: {} },
		po_line: { read: true },
		invoice: { read: true },
		invoice_line: { read: true },
		po_document: { crud: true, update: { fields: ['kind', 'file'] } },
		po_financing: { read: true, create: {}, delete: {} },
		facility_form: { read: true },
		facility_attachment: { read: true }
	}
});
