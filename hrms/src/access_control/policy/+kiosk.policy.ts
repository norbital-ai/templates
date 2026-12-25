import { policy } from '@norbital-ai/fuselage';

/**
 * A stint a kiosk may punch for, at a company it may stand in: one in force today, or one a shift of which is still
 * open. The roster day says so itself (`open_clock`, the day of the clock-in and the next), so the morning after a
 * last day the night shift begun on it can still be clocked out, and a clock nobody closes drops off a day later.
 */
const punchable = {
	entity_id: { is: { confidential: { eq: false } } },
	or: [
		{ effective_range: { contains: { var: 'today' } } },
		{ roster_entry: { some: { open_clock: { contains: { var: 'today' } } } } }
	]
} as const;
/**
 * The attendance-kiosk device: the attendance kiosk (opening it and running inside it) and its one call,
 * `kiosk_punch`. It reads the non-confidential companies it may stand in and the people it may punch for, to recognise
 * a face or find a name, and writes nothing: the call records a punch under its own policy, and a face is enrolled in
 * self-service or by HR.
 */
export default policy({
	description:
		'Attendance-kiosk device access: the attendance kiosk only. It reads the people of non-confidential companies to recognise them and asks the server to record a punch; it writes nothing and enrols no face.',
	capabilities: { apps: ['attendance'], automations: ['kiosk_punch'] },
	grants: {
		employee_profile: {
			queries: {
				faces: {
					where: {
						face_enrollment_status: { eq: 'APPROVED' },
						employment: { some: punchable }
					},
					employment: { where: punchable }
				},
				kiosk: {
					where: { employment: { some: punchable } },
					employment: { where: punchable }
				}
			}
		},
		entity: { queries: { kiosk: { where: { confidential: { eq: false } } } } }
	}
});
