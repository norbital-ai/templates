import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description: 'Close convertible trade bills in cash or convert them into a new financing line.',
	grants: {
		business_partner: { read: true },
		facility: { read: true },
		drawdown: { read: true, create: {}, update: {} },
		drawdown_charge: { read: true },
		invoice: { read: true },
		po_financing: { read: true, create: {} },
		purchase_order: {
			read: true,
			update: { fields: [], invoices: { fields: ['drawdown'] } }
		}
	}
});
