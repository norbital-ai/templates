import { policy } from '@norbital-ai/fuselage';
/** What Earmark it holds: read an order, its supplier and financing request, earmark it and link the two. */
export default policy({
	audience: 'system',
	description: 'Earmark it: earmark a purchase order and link it to the earmark.',
	grants: {
		purchase_order: { read: true },
		business_partner: { read: true },
		facility_form: { read: true },
		fx_rate: { read: true },
		drawdown: { read: true, create: {} },
		po_financing: { read: true, create: {} }
	}
});
