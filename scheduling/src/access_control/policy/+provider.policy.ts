import { Effect } from 'effect';
import { workingNow } from '../../service/matching/+service.ts';
import { zoneClock } from '../../service/pool/io.ts';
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
		automations: ['appointments_answer_shift']
	},
	grants: {
		scheduling_settings: { queries: { provider: {} } },
		providers: {
			queries: { provider: { where: SELF } },
			update: {
				fields: ['last_location'],
				where: SELF,
				refuse: 'errors.own_position',
				verdict: function* (changes, ctx) {
					const { scheduling_settings, provider_time_off } = yield* Effect.all(
						{
							scheduling_settings: ctx.query.scheduling_settings({ name: 'default', limit: 1 }),
							provider_time_off: ctx.query.provider_time_off({
								name: 'row',
								where: {
									provider: { in: changes.map((c) => c.before.id) },
									period: { overlaps: { from: ctx.today, to: ctx.today } }
								},
								limit: 1
							})
						},
						{ concurrency: 'unbounded' }
					);
					if (
						scheduling_settings.rows[0]?.share_location === false ||
						provider_time_off.rows.length ||
						changes.some((c) => !workingNow(c.before, ctx.now, zoneClock(ctx.tz)))
					)
						return yield* ctx.refuse('app.provider.sharing_paused');
					return ctx.allow();
				}
			}
		},
		provider_time_off: { read: { where: OWN } },
		services: { queries: { provider: {} } },
		appointments: {
			queries: {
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
			queries: { provider: { where: { appointments: { some: OWN } } } }
		},
		customers: {
			queries: {
				provider: { where: { bookings: { some: { appointments: { some: OWN } } } } }
			}
		}
	}
});
