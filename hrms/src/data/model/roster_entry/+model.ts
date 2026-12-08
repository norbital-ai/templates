import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { RUN_STINT } from '../../../lib/run_output.js';
import { guardSeal } from '../entry/service/entries.js';
import { jsonObject } from '../../../lib/foundation.js';
import { tap, validateRegistered } from '../jurisdiction/service/registrations.js';
import { rosterFindings } from './service/roster_warnings.js';
import { amendmentsFor, refusing } from '../payroll_run/service/amendments.js';

/** The day a roster entry prices, and the run that priced it: a paid period holding it is worked out again. */
const touched = (
	rows: readonly {
		readonly employment_id: string;
		readonly work_date: string;
		readonly payroll_run_id?: string | null | undefined;
	}[]
) =>
	rows.map((row) => ({
		employment: row.employment_id,
		from: row.work_date,
		run: row.payroll_run_id ?? null,
		attendance: true
	}));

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
	description:
		'One roster day: its planned overtime, whether that overtime is taken as time off, and actual worked intervals. It is priced under the contract version in force on its date; the run that priced it is on the entry.',
	record_label:
		"(has(record.employment_id.employee_number) ? record.employment_id.employee_number + ' · ' : '') + string(record.work_date)",
	fields: {
		employment_id: { kind: 'ref', to: 'employment', inverse: 'roster_entry' },
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			// the run that priced the day links it through this layer
			inverse: 'roster_entry',
			optional: true,
			on_delete: 'set_null'
		},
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
		// the payroll run's named read: this model through the stint a run finds it by
		run: { fields: 'all', employment_id: RUN_STINT },
		default: {
			fields: 'all',
			employment_id: { fields: 'all' },
			shift_definition_id: { fields: 'all' },
			payroll_run_id: { fields: 'all' }
		},
		kiosk: {
			fields: [
				'employment_id',
				'work_date',
				'shift_definition_id',
				'planned_overtime_intervals',
				'actual_worked_intervals',
				'payroll_run_id'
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
				'actual_worked_intervals',
				'findings',
				'consent',
				'payroll_run_id'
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
			const [warned, findings, on_approved] = yield* Effect.all(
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
					).pipe(refusing(ctx)),
					amendmentsFor(ctx.query, touched(rows)).pipe(refusing(ctx))
				],
				{ concurrency: 'unbounded' }
			);
			return {
				sets: rows.map((row, index) => ({ ...row, findings: found(warned, findings, index) })),
				on_approved
			};
		},
		effect: function* (changes, ctx) {
			yield* tap(
				ctx,
				'create',
				'roster_entry',
				changes.map(({ after }) => ({ after }))
			);
		}
	},
	update: {
		fields: [
			'payroll_run_id',
			'work_date',
			'shift_definition_id',
			'planned_overtime_intervals',
			'overtime_as_time_off',
			'actual_worked_intervals',
			'consent'
		],
		transform: function* (changes, ctx) {
			if (yield* guardSeal(ctx, changes)) return changes.map((change) => change.set);
			// independent reads: they cross together
			const [warned, findings, on_approved] = yield* Effect.all(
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
					).pipe(refusing(ctx)),
					// a day that moves touches the period it left and the period it joined
					amendmentsFor(ctx.query, [
						...touched(changes.map((change) => change.before)),
						...touched(changes.map((change) => change.after))
					]).pipe(refusing(ctx))
				],
				{ concurrency: 'unbounded' }
			);
			return {
				sets: changes.map((change, index) => ({
					...change.set,
					// a day that moves leaves the run that priced it: the period it joins prices it, and seals it
					...(change.before.payroll_run_id != null && change.changed('work_date')
						? { payroll_run_id: null }
						: {}),
					findings: found(warned, findings, index)
				})),
				on_approved
			};
		},
		effect: function* (changes, ctx) {
			yield* tap(ctx, 'update', 'roster_entry', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const rows = changes.map(({ before }) => before);
			// a deleted day is not a day off: the shift pattern takes over, and a paid period is worked out again
			const [, on_approved] = yield* Effect.all(
				[
					validateRegistered(
						ctx.query,
						'roster_entry',
						'delete',
						rows.map((row) => jsonObject(row))
					).pipe(refusing(ctx)),
					amendmentsFor(ctx.query, touched(rows)).pipe(refusing(ctx))
				],
				{ concurrency: 'unbounded' }
			);
			return { on_approved };
		},
		effect: function* (changes, ctx) {
			yield* tap(
				ctx,
				'delete',
				'roster_entry',
				changes.map(({ before }) => ({ before }))
			);
		}
	}
});
