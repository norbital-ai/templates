import { model } from '@norbital-ai/fuselage';

/**
 * Customer directory record keyed by unique mobile number for portal recognition and outbound
 * WhatsApp/email notifications. A person's own data: it opts into erasure for PDPA requests
 * (`customers_erase`).
 */
export default model('customers', {
	description: 'models.customers.description',
	icon: 'lucide:user-round',
	record_label: 'record.name',
	fields: {
		name: { kind: 'text', max: 160 },
		phone: { kind: 'text', format: 'phone' },
		email: { kind: 'text', format: 'email', optional: true },
		address: { kind: 'text', max: 500 },
		location: { kind: 'point', optional: true },
		notes: { kind: 'text', max: 2000, optional: true }
	},
	constraints: { phone: { unique: ['phone'] } },
	indexes: { find: { text: ['name', 'phone', 'email', 'address'] } },
	queries: {
		default: 'all',
		customer: { fields: { exclude: ['notes'] } },
		provider: { fields: { exclude: ['location', 'notes'] } },
		/** Where a customer's appointments are. */
		matching: { fields: ['phone', 'address', 'location'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' },
	delete: {},
	erase: { fields: ['name', 'phone', 'email', 'address', 'location', 'notes'] }
});
