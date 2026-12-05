import { policy } from '@norbital-ai/fuselage';
/** View: every treasury and purchasing page, read only. */
export default policy({
	description: 'View: read every treasury and purchasing record; change nothing.',
	capabilities: {
		apps: ['treasury', 'hedging', 'purchasing', 'configuration'],
		automations: ['facility_form_pack']
	},
	grants: {
		bank: { read: true },
		watch_point: { read: true },
		letter_of_offer: { read: true },
		facility: { read: true },
		facility_fee: { read: true },
		sub_limit: { read: true },
		business_partner: { read: true },
		supplier_bank: { read: true },
		drawdown: { read: true },
		drawdown_charge: { read: true },
		bank_document: { read: true },
		month_end: { read: true },
		month_end_line: { read: true },
		fx_rate: { read: true },
		fx_deal: { read: true },
		fx_fixing: { read: true },
		fx_document: { read: true },
		fx_proposal: { read: true },
		purchase_order: { read: true },
		po_line: { read: true },
		invoice: { read: true },
		invoice_line: { read: true },
		po_document: { read: true },
		po_financing: { read: true },
		facility_form: { read: true },
		facility_attachment: { read: true }
	}
});
