import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { exitsReached, manualAdjustments, syncLate, writesLedger } from '../service/service.js';
import { jsonObject, type JsonObject } from '../../../../../lib/foundation.js';
import { amendmentsFor, refusing } from '../../../payroll_run/service/amendments.js';

export default model('ledger_entry', {
	description:
		'One immutable movement of an employee balance: an amount added to or deducted from one account key.',
	record_label: "record.code + ' · ' + string(record.effective_on)",
	fields: {
		balance_id: { kind: 'ref', to: 'employee_balance', inverse: 'entries' },
		operation: { kind: 'enum', values: ['ADD', 'DEDUCT'] },
		account: { kind: 'text' },
		code: { kind: 'text' },
		period: { kind: 'text', optional: true },
		measure: {
			kind: 'enum',
			values: ['total', 'used', 'entitled', 'carried', 'limit', 'paid'],
			optional: true
		},
		amount: { kind: 'decimal', scale: 12, min: 0, optional: true },
		unit: {
			kind: 'enum',
			values: ['DAY', 'CALENDAR_DAY', 'HOUR', 'MONEY', 'COUNT'],
			optional: true
		},
		effective_on: { kind: 'date' },
		source: { kind: 'text', optional: true },
		note: { kind: 'text', optional: true }
	},
	constraints: {
		// optional on the way in, because a manual adjustment's period and source are worked out in its write
		names_its_movement: {
			check: {
				source: { is_null: false },
				period: { is_null: false },
				measure: { is_null: false },
				amount: { is_null: false }
			},
			message: 'errors.ledger_entry_names_its_movement'
		}
	},
	// a person's ledger rows are found through their balance
	outputs: { default: { fields: 'all', balance_id: { fields: ['employee_id'] } } },
	create: {
		fields: [
			'balance_id',
			'operation',
			'account',
			'code',
			'amount',
			'unit',
			'effective_on',
			'period',
			'measure',
			'source',
			'note'
		],
		transform: function* (changes, ctx) {
			const rows = changes.map(({ set }) => set);
			// a manual row's source names its own id, which the created row (not the set) carries
			const created = changes.map(({ after }) => jsonObject(after));
			/** The amendment rows of the paid periods these movements reach: an exit's last payslip settled its leave. */
			const amended = (movements: readonly JsonObject[]) =>
				exitsReached(ctx.query, movements, ctx.today).pipe(
					Effect.flatMap((touched) => amendmentsFor(ctx.query, touched)),
					refusing(ctx)
				);
			if (writesLedger(ctx)) return { sets: rows, on_approved: yield* amended(created) };
			// HR's manual adjustment is the one write by hand, and only of its own shape
			if (!ctx.policies.includes('hr_controller') && !ctx.policies.includes('entity_hr_controller'))
				return yield* ctx.refuse('errors.ledger_entry_posting_only');
			const { keys, onApproved } = yield* manualAdjustments(ctx.query, created).pipe(refusing(ctx));
			const adjusted = created.map((row, index) => ({ ...row, ...keys[index] }));
			return {
				sets: rows.map((row, index) => ({ ...row, ...keys[index] })),
				on_approved: { ...onApproved, ...(yield* amended(adjusted)) }
			};
		},
		effect: function* (changes, ctx) {
			const rows = changes.map(({ after }) => after);
			yield* syncLate(ctx, rows.map(jsonObject));
		}
	}
});
