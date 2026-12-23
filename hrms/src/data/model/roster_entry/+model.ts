import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { jsonObject } from '../../../lib/foundation.js';
import {
	applyRegisteredEffects,
	validateRegistered
} from '../jurisdiction/service/registrations.js';
import { rosterFindings } from './service/roster_warnings.js';
import { refusing } from '../payroll_run/service/refusals.js';

/** A day's findings: the registered rules it sits outside, then the caps it crosses. */
const found = (
	warned: readonly { readonly index: number; readonly code: string; readonly message: string }[],
	findings: readonly (readonly { readonly code: string; readonly message: string }[])[],
	index: number
) => [
	...warned.filter((row) => row.index === index).map(({ code, message }) => ({ code, message })),
	...(findings[index] ?? [])
];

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
	outputs: {
		default: {
			fields: 'all',
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } },
			shift_definition_id: { fields: 'all' }
		},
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
			const rows = changes.map(({ set }) => set);
			// independent reads: they cross together
			const [warned, findings] = yield* Effect.all(
				[
					validateRegistered(
						ctx.query,
						'roster_entry',
						'create',
						rows.map((row) => jsonObject(row))
					).pipe(refusing(ctx)),
					rosterFindings(
						ctx.query,
						rows.map((row) => jsonObject(row))
					).pipe(refusing(ctx))
				],
				{ concurrency: 'unbounded' }
			);
			return rows.map((row, index) => ({ ...row, findings: found(warned, findings, index) }));
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'roster_entry', changes);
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
			// independent reads: they cross together
			const [warned, findings] = yield* Effect.all(
				[
					validateRegistered(
						ctx.query,
						'roster_entry',
						'update',
						changes.map((change) => jsonObject(change.after))
					).pipe(refusing(ctx)),
					rosterFindings(
						ctx.query,
						changes.map((change) => jsonObject(change.after))
					).pipe(refusing(ctx))
				],
				{ concurrency: 'unbounded' }
			);
			return changes.map((change, index) => ({
				...change.set,
				findings: found(warned, findings, index)
			}));
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'update', 'roster_entry', changes);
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
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'delete', 'roster_entry', changes);
		}
	}
});
