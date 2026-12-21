import { policy } from '@norbital-ai/fuselage';

/**
 * Operations staff: scheduling, bookings, dispatch recovery, providers, customers, and configuration. They answer a
 * customer's PDPA request to erase their personal data (`customers_erase`).
 */
export default policy({
	description:
		'Operations: scheduling rules, services, customers, bookings, portal requests, appointments, providers, time off, and notices; erases a customer’s personal data on request.',
	capabilities: {
		apps: ['scheduling', 'configuration', 'provider'],
		automations: [
			'providers_deactivate',
			'bookings_book',
			'bookings_cancel',
			'appointments_cancel',
			'appointments_confirm_shift',
			'appointments_decline_shift',
			'appointments_mark_shift_confirmed',
			'appointments_accept_proposal',
			'appointments_recommend',
			'appointments_rebook',
			'appointments_report_unavailable',
			'booking_requests_convert',
			'customers_erase'
		]
	},
	grants: {
		scheduling_settings: { outputs: { default: {}, provider: {} }, create: {}, update: {} },
		services: { crud: true },
		openings: { read: true },
		drive_times: { read: true },
		customers: { crud: true, erase: {} },
		providers: {
			outputs: { default: {}, provider: {} },
			create: {},
			update: { moves: 'all' }
		},
		provider_time_off: { crud: true },
		availability_requests: { read: true, erase: {} },
		booking_requests: { read: true, update: { moves: 'all' }, erase: {} },
		bookings: { read: true, create: {}, update: { moves: 'all' } },
		booking_providers: { read: true },
		appointments: {
			outputs: { default: {}, provider: {} },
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
			}
		},
		customer_notices: { read: true, create: {}, erase: {} },
		// a notice's own WhatsApp message, for its status: never another conversation's
		sys_message: { outputs: { default: { where: { customer_notices: { some: {} } } } } },
		sys_user: { read: true },
		sys_integration: { read: true }
	}
});
