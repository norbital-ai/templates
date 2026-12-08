import { policy } from '@norbital-ai/fuselage';

/**
 * The attendance-kiosk device: the attendance kiosk (opening it and running inside it), punches for people, and enrolments that land PENDING for HR. The update
 * check keeps APPROVED out of kiosk reach: it may enrol NONE → APPROVED or refresh an APPROVED face, never undo one.
 */
export default policy({
	description:
		'Attendance-kiosk device access: the attendance kiosk only, time entries for people, and kiosk enrollments that always land pending HR review.',
	capabilities: { apps: ['attendance'] },
	grants: {
		sys_file: {
			outputs: { meta: { where: { field: { eq: 'employee_profile.face_photo' } } } }
		},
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
			},
			update: {
				fields: [
					'face_embedding',
					'face_templates',
					'face_photo',
					'face_enrollment_status',
					'face_consent_at',
					'face_enrolled_at'
				],
				verdict: function* (changes, ctx) {
					const undone = changes.findIndex(
						({ before, after }) =>
							(before.face_enrollment_status !== 'NONE' &&
								before.face_enrollment_status !== 'APPROVED') ||
							after.face_enrollment_status !== 'APPROVED'
					);
					return undone < 0
						? ctx.allow()
						: yield* ctx.refuse('errors.kiosk_face_enrollment_undo', {
								row: undone,
								field: 'face_enrollment_status'
							});
				}
			}
		},
		employment: {
			outputs: { kiosk: { where: { entity_id: { is: { confidential: { eq: false } } } } } }
		},
		// the kiosk reads non-confidential schedule metadata to verify today's shift before recording a punch
		entity: { outputs: { kiosk: { where: { confidential: { eq: false } } } } },
		jurisdiction: { outputs: { kiosk: {} } },
		contract_terms: {
			outputs: {
				kiosk: {
					where: { employment_id: { is: { entity_id: { is: { confidential: { eq: false } } } } } }
				}
			}
		},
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
			outputs: {
				kiosk: {
					where: { employment_id: { is: { entity_id: { is: { confidential: { eq: false } } } } } }
				}
			},
			create: {
				fields: ['employment_id', 'work_date', 'shift_definition_id', 'actual_worked_intervals']
			},
			update: { fields: ['actual_worked_intervals'] }
		}
	}
});
