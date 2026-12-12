import { Effect } from 'effect';
import { policy, type PolicyCtx, type Id } from '@norbital-ai/fuselage';

// A saved link to a former worker must not let the station post a backdated punch.
const punch = Effect.fnUntraced(function* <M, V extends 'create' | 'update'>(
	ctx: PolicyCtx<M, V>,
	ids: readonly Id<'employment'>[]
) {
	const stints = [...new Set(ids)];
	const { employment } = yield* ctx.query({
		employment: {
			where: {
				id: { in: stints },
				entity_id: { is: { confidential: { eq: false } } },
				effective_range: { contains: ctx.today }
			},
			fields: ['id'],
			limit: 10000
		}
	});
	return employment.next === null && employment.rows.length === stints.length
		? ctx.allow()
		: yield* ctx.refuse('errors.entity_not_assigned');
});

/**
 * The attendance-kiosk device: the attendance kiosk (opening it and running inside it) and punches for people of
 * non-confidential companies. It reads enrolled faces to recognise them and writes none: a face is enrolled in
 * self-service or by HR.
 */
const currentEmployment = {
	entity_id: { is: { confidential: { eq: false } } },
	effective_range: { contains: { var: 'today' } }
} as const;
export default policy({
	description:
		'Attendance-kiosk device access: the attendance kiosk only, and time entries for people of non-confidential companies. It enrols no face.',
	capabilities: { apps: ['attendance'] },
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
		employment: {
			outputs: { kiosk: { where: currentEmployment } }
		},
		// the kiosk reads non-confidential schedule metadata to verify today's shift before recording a punch
		entity: { outputs: { kiosk: { where: { confidential: { eq: false } } } } },
		jurisdiction: { outputs: { kiosk: {} } },
		contract_terms: { outputs: { kiosk: { where: { employment_id: { is: currentEmployment } } } } },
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
			outputs: {
				kiosk: {
					where: {
						employment_id: { is: currentEmployment },
						entity_id: { is: { confidential: { eq: false } } },
						encashment: { eq: false }
					}
				}
			}
		},
		roster_entry: {
			outputs: { kiosk: { where: { employment_id: { is: currentEmployment } } } },
			create: {
				fields: ['employment_id', 'work_date', 'shift_definition_id', 'actual_worked_intervals'],
				verdict: function* (changes, ctx) {
					return yield* punch(
						ctx,
						changes.map(({ after }) => after.employment_id)
					);
				}
			},
			update: {
				fields: ['actual_worked_intervals'],
				verdict: function* (changes, ctx) {
					return yield* punch(
						ctx,
						changes.map(({ before }) => before.employment_id)
					);
				}
			}
		}
	}
});
