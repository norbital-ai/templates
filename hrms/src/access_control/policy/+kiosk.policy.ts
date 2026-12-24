import { policy } from '@norbital-ai/fuselage';

/** A stint in force today at a company the kiosk may stand in. */
const currentEmployment = {
	entity_id: { is: { confidential: { eq: false } } },
	effective_range: { contains: { var: 'today' } }
} as const;
/**
 * The attendance-kiosk device: the attendance kiosk (opening it and running inside it) and its one call,
 * `kiosk_punch`. It reads the non-confidential companies it may stand in and their people of today, to recognise a
 * face or find a name, and writes nothing: the call records a punch under its own policy, and a face is enrolled in
 * self-service or by HR.
 */
export default policy({
	description:
		'Attendance-kiosk device access: the attendance kiosk only. It reads the people of non-confidential companies to recognise them and asks the server to record a punch; it writes nothing and enrols no face.',
	capabilities: { apps: ['attendance'], automations: ['kiosk_punch'] },
	grants: {
		employee_profile: {
			outputs: {
				faces: {
					where: {
						face_enrollment_status: { eq: 'APPROVED' },
						employment: { some: currentEmployment }
					},
					employment: { where: currentEmployment }
				},
				kiosk: {
					where: { employment: { some: currentEmployment } },
					employment: { where: currentEmployment }
				}
			}
		},
		entity: { outputs: { kiosk: { where: { confidential: { eq: false } } } } }
	}
});
