import { policy } from '@norbital-ai/fuselage';

/**
 * Treasury: sees every facility, line, purchase order and supplier, and is the team that changes them: limits and
 * terms, lines through their lifecycle (allocate, advices, settle, cash or convert), charges, banks, fee rules, watch
 * points, letters of offer, sub-limits, which banks finance each supplier, month-end locks, FX rates, and FX hedges
 * (deals, fixing rates, documents and proposals). It also keys
 * invoices against POs and keeps every purchase order as Accounts (edit, cancel or reopen it, file or remove any
 * document, the issued LC included), links POs to the lines that pay them, and removes bank advices not yet
 * submitted.
 */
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
			'bank_document_apply',
			'month_end_lock',
			'month_end_unlock',
			'fx_document_read',
			'fx_proposal_read'
		],
		// pulling the official rates now, ahead of their next read
		syncs: ['fx_rate.mas_rates']
	},
	grants: {
		bank: { read: true, create: {}, update: {} },
		watch_point: { read: true, create: {}, update: {} },
		letter_of_offer: { read: true, create: {}, update: {} },
		facility: { read: true, create: {}, update: {} },
		facility_fee: { read: true },
		sub_limit: { read: true, create: {}, update: {} },
		business_partner: { read: true, create: {}, update: {} },
		supplier_bank: { read: true },
		drawdown: { read: true, create: {}, update: {} },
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
