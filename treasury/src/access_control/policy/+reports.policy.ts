import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description: 'Read-only access for server-side treasury and hedging report calls.',
	grants: {
		bank: { read: true },
		business_partner: { read: true },
		supplier_bank: { read: true },
		facility: { read: true },
		facility_fee: { read: true },
		sub_limit: { read: true },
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
		po_financing: { read: true },
		facility_form: { read: true },
		facility_attachment: { read: true }
	}
});
