import { policy } from '@norbital-ai/fuselage';

/**
 * Automated scheduling and dispatch runs: publish openings, compute portal quotes, intake bookings,
 * cache route drive times, monitor shift checks and ETAs, and deliver customer notices.
 */
export default policy({
	audience: 'system',
	description:
		'Dispatch automations: publish openings, book portal requests, rebalance routes, monitor shifts and ETAs, and deliver notices.',
	grants: {
		scheduling_settings: { read: true },
		services: { read: true },
		openings: { crud: true },
		drive_times: { read: true, create: {} },
		providers: {
			read: true,
			update: { fields: ['status', 'inactive_since'], moves: { status: ['active->inactive'] } }
		},
		provider_time_off: { read: true, create: {} },
		customers: { read: true, create: {} },
		availability_requests: { read: true, create: {} },
		booking_requests: {
			read: true,
			update: {
				fields: ['status', 'booking', 'outcome'],
				moves: { status: ['received->booked', 'received->follow_up'] }
			}
		},
		bookings: { read: true, create: {} },
		appointments: {
			read: true,
			update: {
				fields: [
					'provider',
					'shift_check',
					'shift_asked_at',
					'eta_minutes',
					'eta_checked_at',
					'attention',
					'proposed_provider',
					'proposed_slot',
					'unavailable_provider'
				]
			}
		},
		customer_notices: {
			read: true,
			create: {},
			update: { fields: ['whatsapp_message', 'whatsapp_error'] }
		},
		sys_integration: { read: true }
	}
});
