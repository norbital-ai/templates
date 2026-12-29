import { model } from '@norbital-ai/fuselage';
import { REPEATS } from '../../../service/matching/+service.ts';

/**
 * Customer service booking: one-off or recurring series with optional preferred providers. Each
 * scheduled occurrence is an owned child row in `appointments`.
 */
export default model('bookings', {
	description: 'models.bookings.description',
	icon: 'lucide:calendar-check',
	record_label: 'record.number',
	fields: {
		number: { kind: 'seq', pattern: 'BK-{yyyy}-{0000}' },
		customer: { kind: 'ref', to: 'customers', inverse: 'bookings' },
		service: { kind: 'ref', to: 'services', inverse: 'bookings' },
		address: { kind: 'text', max: 500 },
		location: { kind: 'point', optional: true },
		preference: { kind: 'enum', values: ['any', 'preferred'] },
		repeat: { kind: 'enum', values: REPEATS },
		status: {
			kind: 'state',
			initial: 'active',
			states: { active: { to: ['cancelled'] }, cancelled: {} }
		},
		notes: { kind: 'text', max: 2000, optional: true },
		appointment_count: { kind: 'count', of: 'appointments' }
	},
	constraints: {
		cancelled: { locked: { status: { eq: 'cancelled' } }, except: ['appointments'] }
	},
	indexes: {
		status: { on: ['status'] },
		find: { text: ['number', 'customer', 'service'] }
	},
	queries: {
		default: {
			fields: 'all',
			customer: { fields: ['name', 'phone', 'email', 'address'] },
			service: { fields: ['name'] },
			appointments: { fields: ['slot', 'status'] }
		},
		row: { fields: 'all' },
		/** Whom a day's appointments are for, and what. */
		board: {
			fields: ['number'],
			customer: { fields: ['name'] },
			service: { fields: ['name'] },
			appointments: { fields: ['slot', 'status'] }
		},
		customer: {
			fields: ['number', 'customer', 'service', 'repeat', 'status', 'appointment_count'],
			customer: { fields: ['name', 'phone', 'email', 'address'] },
			service: { fields: ['name'] }
		},
		provider: {
			fields: ['number', 'service', 'customer', 'notes'],
			customer: { fields: ['name', 'phone', 'email', 'address'] },
			service: { fields: ['name'] }
		}
	},
	create: {
		fields: { exclude: ['status'] },
		preferred_providers: { fields: ['provider', 'rank'] },
		appointments: { fields: ['slot', 'address', 'location', 'skill', 'provider', 'attention'] }
	},
	update: {
		fields: ['notes', 'status'],
		preferred_providers: { fields: ['provider', 'rank'] }
	},
	erase: { fields: ['address', 'location', 'notes'] }
});
