import { policy } from '@norbital-ai/fuselage';
import { ownsEntityEmployments, SCHEDULE_READ_GRANTS, scheduleReview } from './grants.js';

const SCHEDULE_CREATE_FIELDS = [
	'employment_id',
	'work_date',
	'shift_definition_id',
	'planned_overtime_intervals',
	'overtime_as_time_off',
	'consent'
] as const;

const SCHEDULE_UPDATE_FIELDS = [
	'shift_definition_id',
	'planned_overtime_intervals',
	'overtime_as_time_off',
	'consent'
] as const;

export default policy({
	description:
		'Upload and edit shift schedules for the member’s own non-confidential company, held for supervisor / production manager approval. Zero access to HR Controller, other employees’ profiles, salaries, or payroll.',
	capabilities: { apps: ['hr_employee', 'team_schedule'] },
	grants: {
		...SCHEDULE_READ_GRANTS,
		roster_entry: {
			...SCHEDULE_READ_GRANTS.roster_entry,
			create: {
				fields: SCHEDULE_CREATE_FIELDS,
				verdict: function* (changes, ctx) {
					const employmentIds = changes.map(({ after }) => after.employment_id);
					if (!(yield* ownsEntityEmployments(ctx, employmentIds)))
						return yield* ctx.refuse('errors.entity_not_assigned');
					return yield* scheduleReview(ctx, employmentIds);
				}
			},
			update: {
				fields: SCHEDULE_UPDATE_FIELDS,
				verdict: function* (changes, ctx) {
					if (changes.some(({ before }) => before.payroll_run_id != null))
						return yield* ctx.refuse('errors.entity_not_assigned');
					const employmentIds = changes.map(({ before }) => before.employment_id);
					if (!(yield* ownsEntityEmployments(ctx, employmentIds)))
						return yield* ctx.refuse('errors.entity_not_assigned');
					return yield* scheduleReview(ctx, employmentIds);
				}
			}
		}
	}
});
