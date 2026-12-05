import { policy } from '@norbital-ai/fuselage';

const SELF = { user: { eq: { var: 'actor.id' } } } as const;
const OWN = { provider: { is: SELF } } as const;

/**
 * A service provider: their own appointments and the customer details needed to serve them, their
 * own profile, and GPS position updates from My Day.
 */
export default policy({
	description: 'A provider’s own appointments, shift check-ins, completion, and live GPS position.',
	capabilities: {
		apps: ['provider'],
		automations: ['appointments_confirm_shift', 'appointments_decline_shift']
	},
	grants: {
		providers: {
			outputs: { provider: { where: SELF } },
			update: {
				fields: ['last_location'],
				where: SELF,
				refuse: 'errors.own_position'
			}
		},
		provider_time_off: { read: { where: OWN } },
		services: { outputs: { provider: {} } },
		appointments: {
			outputs: {
				provider: {
					where: OWN,
					unavailable_provider: { where: SELF }
				}
			},
			update: {
				fields: ['status', 'shift_check', 'completion_notes'],
				moves: { status: ['scheduled->in_progress', 'in_progress->completed'] },
				where: OWN,
				refuse: 'errors.own_appointments'
			}
		},
		bookings: {
			outputs: { provider: { where: { appointments: { some: OWN } } } }
		},
		customers: {
			outputs: {
				provider: { where: { bookings: { some: { appointments: { some: OWN } } } } }
			}
		}
	}
});
