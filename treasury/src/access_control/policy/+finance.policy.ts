import { policy } from '@norbital-ai/fuselage';

const EARMARK_UPDATE_FIELDS = [
	'supplier',
	'product',
	'currency',
	'amount',
	'expected_draw_date',
	'earliest_invoice_date',
	'purpose',
	'notes'
] as const;

const EARMARK_CREATE_FIELDS = ['status', ...EARMARK_UPDATE_FIELDS] as const;

export default policy({
	audience: 'member',
	description: 'Finance: plan earmarks, keep suppliers, record invoices; read everything else.',
	grants: {
		bank: { read: true },
		watch_point: { read: true },
		letter_of_offer: { read: true },
		facility: { read: true },
		facility_fee: { read: true },
		sub_limit: { read: true },
		business_partner: {
			read: true,
			create: {
				fields: ['name', 'role', 'aliases', 'country', 'payment_terms', 'products', 'notes']
			},
			update: {
				fields: ['name', 'role', 'aliases', 'country', 'payment_terms', 'products', 'notes']
			}
		},
		supplier_bank: { read: true },
		drawdown: {
			read: true,
			create: {
				fields: [...EARMARK_CREATE_FIELDS],
				where: { status: { eq: 'earmarked' } },
				refuse: 'errors.finance_earmarks_only'
			},
			update: {
				fields: [...EARMARK_UPDATE_FIELDS],
				where: { status: { eq: 'earmarked' } },
				refuse: 'errors.finance_earmarks_only'
			}
		},
		drawdown_charge: { read: true },
		bank_document: { read: true },
		month_end: { read: true },
		month_end_line: { read: true },
		fx_rate: { read: true },
		fx_deal: { read: true },
		fx_fixing: { read: true },
		fx_document: { read: true },
		fx_proposal: { read: true },
		purchase_order: {
			read: true,
			update: {
				fields: [],
				invoices: {
					fields: [
						'invoice_number',
						'invoice_date',
						'currency',
						'amount',
						'bank_bill_number',
						'drawdown',
						'notes'
					],
					lines: { fields: ['po_line', 'quantity', 'amount'] }
				}
			}
		},
		po_line: { read: true },
		invoice: { read: true },
		invoice_line: { read: true },
		po_document: { crud: true, update: { fields: ['kind', 'file'] } },
		po_financing: { read: true },
		facility_form: { read: true },
		facility_attachment: { read: true }
	}
});
