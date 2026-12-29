import { policy } from '@norbital-ai/fuselage';
import { SCHEDULE_READ_GRANTS } from '../../service/policy_grants/+service.js';
import { openDays, scheduleReview } from '../../service/policy_grants/io.js';

const SCHEDULE_CREATE_FIELDS = [
	'employment_id',
	'work_date',
	'shift_definition_id',
	'planned_overtime_intervals',
	'overtime_as_time_off'
] as const;

const SCHEDULE_UPDATE_FIELDS = [
	'shift_definition_id',
	'planned_overtime_intervals',
	'overtime_as_time_off'
] as const;

export default policy({
	description:
		'Upload, edit and delete shift schedules for the member’s own non-confidential company, held for supervisor / production manager approval; a day of a closed month is HR’s to correct. Zero access to HR Controller, other employees’ profiles, salaries, or payroll.',
	capabilities: { apps: ['hr_employee', 'work'] },
	grants: {
		...SCHEDULE_READ_GRANTS,
		roster_entry: {
			...SCHEDULE_READ_GRANTS.roster_entry,
			create: {
				fields: SCHEDULE_CREATE_FIELDS,
				verdict: function* (changes, ctx) {
					const days = changes.map(({ after }) => after);
					yield* openDays(ctx, days);
					const employmentIds = days.map((day) => day.employment_id);
					return yield* scheduleReview(ctx, employmentIds);
				}
			},
			update: {
				fields: SCHEDULE_UPDATE_FIELDS,
				verdict: function* (changes, ctx) {
					const days = changes.map(({ before }) => before);
					yield* openDays(ctx, days);
					const employmentIds = days.map((day) => day.employment_id);
					return yield* scheduleReview(ctx, employmentIds);
				}
			},
			delete: {
				verdict: function* (changes, ctx) {
					const days = changes.map(({ before }) => before);
					yield* openDays(ctx, days);
					const employmentIds = days.map((day) => day.employment_id);
					return yield* scheduleReview(ctx, employmentIds);
				}
			}
		}
	}
});
