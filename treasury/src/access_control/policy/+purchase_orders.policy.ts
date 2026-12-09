import { policy } from '@norbital-ai/fuselage';
/**
 * What the PO reader holds: the orders and their documents, the supplier list it matches against, and the teams, to
 * tell whether a person starting it keeps every order.
 */
export default policy({
	description: 'PO reader: fill purchase orders from their PO documents.',
	grants: {
		purchase_order: { read: true, update: {} },
		po_document: { read: true, update: { fields: ['read_status', 'read_note', 'printed'] } },
		business_partner: { read: true },
		sys_team: { read: true }
	}
});
