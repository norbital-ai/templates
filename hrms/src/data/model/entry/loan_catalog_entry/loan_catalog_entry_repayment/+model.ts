import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { guardSeal } from '../../service/entries.js';
import { tap, validateRegistered } from '../../../jurisdiction/service/registrations.js';
import { jsonObject } from '../../../../../lib/foundation.js';
import { repaymentProblem } from '../service/loan_schedule.js';
import { capBreach } from '../../service/deduction_cap.js';
import type { Id, WriteCtx } from '@norbital-ai/fuselage';
import { amendmentsFor, refusing } from '../../../payroll_run/service/amendments.js';

/** An instalment is deducted by the run whose attendance holds its date: a paid period holding it is worked out again. */
const touched = (
	rows: readonly {
		readonly employment_id: string;
		readonly paid_on?: string | null | undefined;
		readonly payroll_run_id?: string | null | undefined;
	}[]
) =>
	rows.flatMap(({ employment_id, paid_on, payroll_run_id }) =>
		paid_on == null
			? []
			: [
					{
						employment: employment_id,
						from: paid_on,
						run: payroll_run_id ?? null,
						attendance: true
					}
				]
	);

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
			// a loan deleted takes its instalments: its own delete carries their amendment rows
			on_delete: 'cascade'
		},
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			inverse: 'repayment',
			optional: true,
			on_delete: 'set_null'
		},
		amount: { kind: 'decimal', scale: 12, min: 0 },
		paid_on: { kind: 'date', optional: true },
		payment_reference: { kind: 'text', optional: true }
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
			const [, checked, carried] = yield* Effect.all(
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
					),
					Effect.exit(amendmentsFor(ctx.query, touched(rows)).pipe(refusing(ctx)))
				],
				{ concurrency: 'unbounded' }
			);
			yield* checked;
			return { sets: changes.map((c) => c.set), on_approved: yield* carried };
		},
		effect: function* (changes, ctx) {
			yield* tap(
				ctx,
				'create',
				'loan_catalog_entry_repayment',
				changes.map(({ after }) => ({ after }))
			);
		}
	},
	update: {
		fields: [
			'payroll_run_id',
			'amount',
			'paid_on',
			'payment_reference',
			'entity_id',
			'employment_id'
		],
		transform: function* (changes, ctx) {
			if (yield* guardSeal(ctx, changes)) return changes.map((change) => change.set);
			const proposed = changes.map((change) => jsonObject(change.after));
			const after = changes.map((change) => change.after);
			// every check reads beside the others; a registered rule refuses first, then the loan and the cap
			const [, checked, carried] = yield* Effect.all(
				[
					validateRegistered(ctx.query, 'loan_catalog_entry_repayment', 'update', proposed).pipe(
						refusing(ctx)
					),
					Effect.exit(
						Effect.gen(function* () {
							yield* assertWithinCap(ctx, after, yield* assertOfLoan(ctx, after));
						})
					),
					Effect.exit(
						amendmentsFor(ctx.query, [
							...touched(changes.map((c) => c.before)),
							...touched(changes.map((c) => c.after))
						]).pipe(refusing(ctx))
					)
				],
				{ concurrency: 'unbounded' }
			);
			yield* checked;
			return {
				// a date that moves leaves the run that priced it: the period it joins prices it, and seals it
				sets: changes.map((c) =>
					c.before.payroll_run_id != null && c.changed('paid_on')
						? { ...c.set, payroll_run_id: null }
						: c.set
				),
				on_approved: yield* carried
			};
		},
		effect: function* (changes, ctx) {
			yield* tap(ctx, 'update', 'loan_catalog_entry_repayment', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const rows = changes.map((change) => change.before);
			const [, carried] = yield* Effect.all(
				[
					validateRegistered(
						ctx.query,
						'loan_catalog_entry_repayment',
						'delete',
						rows.map((row) => jsonObject(row))
					).pipe(refusing(ctx)),
					Effect.exit(amendmentsFor(ctx.query, touched(rows)).pipe(refusing(ctx)))
				],
				{ concurrency: 'unbounded' }
			);
			return { on_approved: yield* carried };
		}
	}
});
