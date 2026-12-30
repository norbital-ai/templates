import { policy } from '@norbital-ai/fuselage';
/** What the facility-form reader holds: the forms, their attachments, and the purchase orders it links them to. */
export default policy({
	audience: 'system',
	description:
		'Facility-form reader: fill forms from their attachments and link their purchase orders.',
	grants: {
		facility_form: { read: true, update: {} },
		facility_attachment: { read: true, update: { fields: ['kind', 'title', 'printed'] } },
		purchase_order: { read: true }
	}
});
