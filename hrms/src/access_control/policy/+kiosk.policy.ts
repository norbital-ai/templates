import { policy } from '@norbital-ai/fuselage';

/** The kiosk reads and clocks only non-confidential companies' stints. */
const NON_CONFIDENTIAL_STINT = {
	employment_id: { is: { entity_id: { is: { confidential: { eq: false } } } } }
} as const;

/**
 * The attendance-kiosk device: the attendance kiosk (opening it and running inside it) and punches for people of
 * non-confidential companies. It reads enrolled faces to recognise them and writes none: a face is enrolled in
 * self-service or by HR.
 */
export default policy({
	description:
		'Attendance-kiosk device access: the attendance kiosk only, and time entries for people of non-confidential companies. It enrols no face.',
	capabilities: { apps: ['attendance'] },
	grants: {
		employee_profile: {
			outputs: {
				kiosk: {
					where: {
						or: [
							{ employment: { some: { entity_id: { is: { confidential: { eq: false } } } } } },
							{ employment: { none: {} } }
						]
					}
				}
			}
		},
		employment: {
			outputs: { kiosk: { where: { entity_id: { is: { confidential: { eq: false } } } } } }
		},
		// the kiosk reads non-confidential schedule metadata to verify today's shift before recording a punch
		entity: { outputs: { kiosk: { where: { confidential: { eq: false } } } } },
		jurisdiction: { outputs: { kiosk: {} } },
		contract_terms: { outputs: { kiosk: { where: NON_CONFIDENTIAL_STINT } } },
		shift_pattern: {
			outputs: { kiosk: { where: { entity_id: { is: { confidential: { eq: false } } } } } }
		},
		shift_definition: {
			outputs: { kiosk: { where: { entity_id: { is: { confidential: { eq: false } } } } } }
		},
		holiday: {
			outputs: { kiosk: { where: { entity_id: { is: { confidential: { eq: false } } } } } }
		},
		leave_catalog_entry: {
			outputs: { kiosk: { where: { entity_id: { is: { confidential: { eq: false } } } } } }
		},
		roster_entry: {
			outputs: { kiosk: { where: NON_CONFIDENTIAL_STINT } },
			create: {
				fields: ['employment_id', 'work_date', 'shift_definition_id', 'actual_worked_intervals'],
				where: NON_CONFIDENTIAL_STINT
			},
			update: { fields: ['actual_worked_intervals'], where: NON_CONFIDENTIAL_STINT }
		}
	}
});
