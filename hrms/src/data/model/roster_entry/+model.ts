import { model, type Instant, type PlainDate, type WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { addDays, jsonObject } from '../../../service/foundation/+service.js';
import { validateRegistered } from '../jurisdiction/service/registrations.js';
import { rosterFindings } from './service/roster_warnings.js';
import { refusing } from '../payroll_run/service/refusals.js';

/** Each day's findings: the registered rules it sits outside, then the caps it crosses. The reads cross together. */
const findingsOf = (
	ctx: WriteCtx<'roster_entry'>,
	operation: 'create' | 'update',
	days: Parameters<typeof rosterFindings>[1]
) =>
	Effect.all(
		[
			validateRegistered(
				ctx.query,
				'roster_entry',
				operation,
				days.map((day) => jsonObject(day))
			),
			rosterFindings(ctx.query, days)
		],
		{ concurrency: 'unbounded' }
	).pipe(
		refusing(ctx),
		Effect.map(([warned, findings]) =>
			days.map((_, index) => [
				...warned.flatMap((row) =>
					row.index === index ? [{ code: row.code, message: row.message }] : []
				),
				...(findings[index] ?? [])
			])
		)
	);

/** A day's `open_clock`: its own date and the next while an interval of its clock has no end, else none. */
const openClock = (day: {
	readonly work_date: PlainDate;
	readonly actual_worked_intervals?: readonly { readonly end?: Instant | null }[] | null;
}) =>
	(day.actual_worked_intervals ?? []).some((interval) => interval.end == null)
		? { from: day.work_date, to: addDays(day.work_date, 1) }
		: null;

export default model('roster_entry', {
	description: 'models.roster_entry.description',
	record_label:
		"(has(record.employment_id.employee_number) ? record.employment_id.employee_number + ' · ' : '') + string(record.work_date)",
	fields: {
		employment_id: { kind: 'ref', to: 'employment', inverse: 'roster_entry' },
		work_date: { kind: 'date' },
		shift_definition_id: {
			kind: 'ref',
			to: 'shift_definition',
			optional: true,
			on_delete: 'restrict'
		},
		planned_overtime_intervals: {
			kind: 'object',
			many: true,
			optional: true,
			fields: {
				start: { kind: 'instant' },
				end: { kind: 'instant' },
				break_minutes: { kind: 'number', min: 0, optional: true },
				breaks: {
					kind: 'object',
					many: true,
					optional: true,
					fields: { start: { kind: 'instant' }, end: { kind: 'instant' } }
				}
			}
		},
		overtime_as_time_off: { kind: 'bool', default: false },
		findings: { kind: 'json', default: [] },
		/**
		 * The days a clock still open on this day counts for: the day itself and the next, where a night shift ends. The
		 * day's own write derives it from `actual_worked_intervals` and no writer sets it; a day with no open clock holds
		 * none. A kiosk keeps a person on its lists while it holds today.
		 */
		open_clock: { kind: 'period', of: 'date', optional: true },
		// Labour Code art.137(1): pregnancy has no consent exception; an infant under 12 months needs the day's consent.
		consent: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				fields: {
					night_work: { kind: 'bool' },
					overtime: { kind: 'bool' },
					reference: { kind: 'text' }
				}
			}
		},
		actual_worked_intervals: {
			kind: 'object',
			many: true,
			optional: true,
			fields: {
				start: { kind: 'instant' },
				end: { kind: 'instant', optional: true },
				break_minutes: { kind: 'number', min: 0, optional: true },
				breaks: {
					kind: 'object',
					many: true,
					optional: true,
					fields: { start: { kind: 'instant' }, end: { kind: 'instant' } }
				}
			}
		}
	},
	constraints: { one_day: { unique: ['employment_id', 'work_date'], import_key: true } },
	queries: {
		default: {
			fields: 'all',
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } },
			shift_definition_id: { fields: 'all' }
		},
		row: { fields: 'all' },
		kiosk: {
			fields: [
				'employment_id',
				'work_date',
				'shift_definition_id',
				'planned_overtime_intervals',
				'actual_worked_intervals'
			]
		},
		// team-leader & supervisor scheduling board: roster day + shift + minimal employee number/name only (zero PII, zero payroll)
		schedule: {
			fields: [
				'employment_id',
				'work_date',
				'shift_definition_id',
				'planned_overtime_intervals',
				'overtime_as_time_off',
				'actual_worked_intervals'
			],
			employment_id: {
				fields: ['employee_id', 'entity_id', 'employee_number', 'effective_range'],
				employee_id: { fields: ['name'] }
			},
			shift_definition_id: { fields: ['code', 'name', 'entity_id', 'effective_range', 'variant'] }
		},
		payroll: {
			fields: [
				'work_date',
				'shift_definition_id',
				'actual_worked_intervals',
				'planned_overtime_intervals',
				'overtime_as_time_off'
			],
			employment_id: { fields: ['employee_id'] }
		},
		// what a law's rules read, found by the stint's person or company
		facts: { fields: 'all', employment_id: { fields: ['employee_id', 'entity_id'] } },
		// the plan sheet as HR writes it out, with the day's signed consent
		plan: {
			fields: ['work_date', 'planned_overtime_intervals', 'overtime_as_time_off', 'consent'],
			employment_id: { fields: ['entity_id', 'employee_number'] },
			shift_definition_id: { fields: ['code'] }
		},
		// a day of the month board, or of the sheet uploaded over it, as a team leader reads it
		day: {
			fields: [
				'employment_id',
				'work_date',
				'shift_definition_id',
				'planned_overtime_intervals',
				'overtime_as_time_off',
				'actual_worked_intervals'
			],
			employment_id: { fields: ['entity_id'] }
		},
		// the same day as HR reads it, with its findings
		board: {
			fields: [
				'employment_id',
				'work_date',
				'shift_definition_id',
				'planned_overtime_intervals',
				'overtime_as_time_off',
				'actual_worked_intervals',
				'findings'
			],
			employment_id: { fields: ['entity_id'] }
		}
	},
	create: {
		fields: [
			'employment_id',
			'work_date',
			'shift_definition_id',
			'planned_overtime_intervals',
			'overtime_as_time_off',
			'actual_worked_intervals',
			'consent'
		],
		transform: function* (changes, ctx) {
			const findings = yield* findingsOf(
				ctx,
				'create',
				changes.map(({ set }) => set)
			);
			return changes.map(({ set, after }, index) => ({
				...set,
				findings: findings[index] ?? [],
				open_clock: openClock(after)
			}));
		}
	},
	update: {
		fields: [
			'work_date',
			'shift_definition_id',
			'planned_overtime_intervals',
			'overtime_as_time_off',
			'actual_worked_intervals',
			'consent'
		],
		transform: function* (changes, ctx) {
			const findings = yield* findingsOf(
				ctx,
				'update',
				changes.map(({ after }) => after)
			);
			return changes.map(({ set, after }, index) => ({
				...set,
				findings: findings[index] ?? [],
				open_clock: openClock(after)
			}));
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			yield* validateRegistered(
				ctx.query,
				'roster_entry',
				'delete',
				changes.map(({ before }) => jsonObject(before))
			).pipe(refusing(ctx));
		}
	}
});
