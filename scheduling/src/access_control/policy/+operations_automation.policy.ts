import { policy } from '@norbital-ai/fuselage';

/**
 * Background automation authority for operations RPCs and jobs: booking creation/cancellation,
 * appointment cancellation/rebooking/recommendations, portal request conversion, provider
 * deactivation, and customer PDPA erasure.
 */
export default policy({
	audience: 'system',
	description:
		'Operations automations: book, cancel, rebook, recommend, convert requests, deactivate providers, and erase customer personal data.',
	grants: {
		scheduling_settings: { queries: { default: {}, provider: {} }, create: {}, update: {} },
		services: { crud: true },
		openings: { read: true },
		drive_times: { read: true },
		customers: { crud: true, erase: {} },
		providers: {
			queries: { default: {}, provider: {} },
			create: {},
			update: {
				fields: { exclude: ['inactive_since'] },
				moves: { status: ['inactive->active'] }
			}
		},
		provider_time_off: { crud: true },
		availability_requests: { read: true, erase: {} },
		booking_requests: { read: true, update: { moves: 'all' }, erase: {} },
		bookings: { read: true, create: {}, update: { moves: 'all' }, erase: {} },
		booking_providers: { read: true },
		appointments: {
			queries: { default: {}, provider: {} },
			update: {
				fields: [
					'provider',
					'unavailable_provider',
					'proposed_provider',
					'slot',
					'status',
					'shift_check',
					'shift_asked_at',
					'eta_minutes',
					'eta_checked_at',
					'attention',
					'proposed_slot',
					'completion_notes',
					'late_cancellation'
				],
				moves: 'all'
			},
			erase: {}
		},
		customer_notices: { read: true, create: {}, erase: {} },
		sys_message: { queries: { default: { where: { customer_notices: { some: {} } } } } },
		sys_user: { read: true },
		sys_integration: { read: true }
	}
});
