import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import {
	applyRegisteredEffects,
	validateRegistered
} from '../../../jurisdiction/service/registrations.js';
import { jsonObject } from '../../../../../lib/foundation.js';
import { repaymentProblem } from '../service/loan_schedule.js';
import { capBreach } from '../../service/deduction_cap.js';
import type { Id, WriteCtx } from '@norbital-ai/fuselage';
import { refusing } from '../../../payroll_run/service/refusals.js';

type Repayment = {
	readonly loan_id: Id<'loan_catalog_entry'>;
	readonly employment_id: unknown;
	readonly entity_id: unknown;
};
/**
 * Each repayment against its loan as this act leaves it: a loan moved in the same act is read where it now stands. The
 * loans read, for the code each instalment is deducted under.
 */
const assertOfLoan = function* (
	ctx: WriteCtx<'loan_catalog_entry_repayment'>,
	rows: readonly Repayment[]
) {
	const { loan_catalog_entry: loans } = yield* ctx.query({
		loan_catalog_entry: {
			where: { id: { in: rows.map((row) => row.loan_id) } },
			fields: ['employment_id', 'entity_id', 'catalog_code'],
			as_of: 'act',
			limit: 10000
		}
	});
	for (const [index, row] of rows.entries()) {
		const problem = repaymentProblem(
			row,
			loans.rows.find((loan) => loan.id === row.loan_id)
		);
		if (problem !== undefined)
			return yield* ctx.refuse('errors.payroll_refused', {
				row: index,
				values: { message: problem }
			});
	}
	return loans.rows;
};
/** No instalment takes its month past the jurisdiction's deduction cap (`capBreach`), as the act leaves the month. */
const assertWithinCap = function* (
	ctx: WriteCtx<'loan_catalog_entry_repayment'>,
	rows: readonly {
		readonly id: Id<'loan_catalog_entry_repayment'>;
		readonly loan_id: Id<'loan_catalog_entry'>;
		readonly employment_id: string;
		readonly paid_on?: string | null | undefined;
		readonly amount: string;
	}[],
	loans: readonly { readonly id: Id<'loan_catalog_entry'>; readonly catalog_code: string }[]
) {
	const breach = yield* capBreach(
		ctx.query,
		'loan_catalog_entry_repayment',
		rows.map((row) => jsonObject(row)),
		(index) => {
			const row = rows[index];
			const loan = loans.find((held) => held.id === row?.loan_id);
			return row === undefined || row.paid_on == null || loan === undefined
				? undefined
				: {
						employment_id: row.employment_id,
						on: row.paid_on,
						code: loan.catalog_code,
						amount: row.amount
					};
		}
	).pipe(refusing(ctx));
	if (breach !== undefined)
		return yield* ctx.refuse('errors.deduction_cap_exceeded', {
			row: breach.index,
			field: 'amount',
			values: breach.values
		});
};

export default model('loan_catalog_entry_repayment', {
	description: 'models.loan_catalog_entry_repayment.description',
	record_label:
		"record.employment_id.employee_number + ' · ' + string(record.amount) + (record.paid_on != null ? ' · ' + string(record.paid_on) : '')",
	fields: {
		entity_id: { kind: 'ref', to: 'entity' },
		employment_id: {
			kind: 'ref',
			to: 'employment',
			inverse: 'loan_catalog_entry_repayment'
		},
		loan_id: {
			kind: 'ref',
			to: 'loan_catalog_entry',
			inverse: 'repayments',
			on_delete: 'cascade'
		},
		// the closed run that took it, for people to see: no calculation reads it
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			inverse: 'repayment',
			optional: true,
			on_delete: 'set_null'
		},
		amount: { kind: 'decimal', scale: 12, min: 0 },
		paid_on: { kind: 'date', optional: true },
		payment_reference: { kind: 'text', optional: true },
		// an instalment, or what its stint's last day takes of the loan whole: the stint's own write makes that one
		kind: { kind: 'enum', values: ['INSTALMENT', 'FINAL_SETTLEMENT'], default: 'INSTALMENT' }
	},
	outputs: {
		default: {
			fields: 'all',
			employment_id: { fields: 'all' },
			loan_id: { fields: 'all' },
			payroll_run_id: { fields: 'all' }
		}
	},
	create: {
		fields: ['entity_id', 'employment_id', 'loan_id', 'amount', 'paid_on', 'payment_reference'],
		transform: function* (changes, ctx) {
			const rows = changes.map((c) => c.after);
			// every check reads beside the others; a registered rule refuses first, then the loan and the cap
			const [, checked] = yield* Effect.all(
				[
					validateRegistered(
						ctx.query,
						'loan_catalog_entry_repayment',
						'create',
						rows.map((row) => jsonObject(row))
					).pipe(refusing(ctx)),
					Effect.exit(
						Effect.gen(function* () {
							yield* assertWithinCap(ctx, rows, yield* assertOfLoan(ctx, rows));
						})
					)
				],
				{ concurrency: 'unbounded' }
			);
			yield* checked;
			return changes.map((c) => c.set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'loan_catalog_entry_repayment', changes);
		}
	},
	update: {
		fields: ['amount', 'paid_on', 'payment_reference', 'entity_id', 'employment_id'],
		transform: function* (changes, ctx) {
			const proposed = changes.map((change) => jsonObject(change.after));
			const after = changes.map((change) => change.after);
			// every check reads beside the others; a registered rule refuses first, then the loan and the cap
			const [, checked] = yield* Effect.all(
				[
					validateRegistered(ctx.query, 'loan_catalog_entry_repayment', 'update', proposed).pipe(
						refusing(ctx)
					),
					Effect.exit(
						Effect.gen(function* () {
							yield* assertWithinCap(ctx, after, yield* assertOfLoan(ctx, after));
						})
					)
				],
				{ concurrency: 'unbounded' }
			);
			yield* checked;
			return changes.map((c) => c.set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'update', 'loan_catalog_entry_repayment', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			yield* validateRegistered(
				ctx.query,
				'loan_catalog_entry_repayment',
				'delete',
				changes.map((change) => jsonObject(change.before))
			).pipe(refusing(ctx));
		}
	}
});
