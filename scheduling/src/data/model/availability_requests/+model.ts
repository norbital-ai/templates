import { model } from '@norbital-ai/fuselage';
import { REPEATS } from '../../../service/matching/+service.ts';

/**
 * The open start times `portal_quote` offered a customer for a service at their address; a booking takes one of them.
 * It carries the customer's number and address, so it opts into erasure (`customers_erase`).
 */
export default model('availability_requests', {
	description: 'models.availability_requests.description',
	icon: 'lucide:calendar-search',
	record_label: 'record.address',
	fields: {
		phone: { kind: 'text', format: 'phone' },
		address: { kind: 'text', max: 500 },
		service: { kind: 'ref', to: 'services' },
		/** The provider the customer asked for, when they did. */
		provider: { kind: 'ref', to: 'providers', optional: true },
		repeat: { kind: 'enum', values: REPEATS, default: 'once' },
		location: { kind: 'point', optional: true },
		starts: { kind: 'text', many: true, default: [], hidden: true }
	},
	queries: {
		default: { fields: 'all', service: { fields: ['name'] }, provider: { fields: ['name'] } },
		row: { fields: 'all' },
		customer: { fields: { exclude: ['location'] } }
	},
	create: { fields: 'all' },
	erase: { fields: ['phone', 'address', 'location'] }
});
