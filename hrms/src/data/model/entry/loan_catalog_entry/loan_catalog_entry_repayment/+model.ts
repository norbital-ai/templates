import { model, type Id, type WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import {
	applyRegisteredEffects,
	validateRegistered
} from '../../../jurisdiction/service/registrations.js';
import { jsonObject } from '../../../../../service/foundation/+service.js';
import { repaymentProblem } from '../service/loan_schedule.js';
import { capBreach } from '../../service/deduction_cap.js';
import { refusing } from '../../../payroll_run/service/refusals.js';

type Repayment = {
	readonly id: Id<'loan_catalog_entry_repayment'>;
	readonly loan_id: Id<'loan_catalog_entry'>;
	readonly employment_id: string;
	readonly paid_on?: string | null | undefined;
	readonly amount: string;
};
/**
 * Each repayment against its loan as this act leaves it (a loan moved in the same act is read where it now stands), and
 * no instalment takes its month past the jurisdiction's deduction cap (`capBreach`), as the act leaves the month.
 */
const assertInstalments = Effect.fnUntraced(function* (
	ctx: WriteCtx<'loan_catalog_entry_repayment'>,
	rows: readonly Repayment[]
) {
	const loans = yield* ctx.query.loan_catalog_entry({
		name: 'row',
		where: { id: { in: rows.map((row) => row.loan_id) } },
		as_of: 'write',
		limit: 10000
	});
	const loanOf = (row: Repayment | undefined) => loans.rows.find(({ id }) => id === row?.loan_id);
	for (const [index, row] of rows.entries()) {
		const message = repaymentProblem(row, loanOf(row));
		if (message !== undefined)
			return yield* ctx.refuse('errors.payroll_refused', { row: index, values: { message } });
	}
	const breach = yield* capBreach(
		ctx.query,
		'loan_catalog_entry_repayment',
		rows.map((row) => jsonObject(row)),
		(index) => {
			const row = rows[index];
			const loan = loanOf(row);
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
});
/** Every check of a create or an update reads beside the others; a registered rule refuses first, then the loan and the cap. */
const checked = Effect.fnUntraced(function* (
	ctx: WriteCtx<'loan_catalog_entry_repayment'>,
	verb: 'create' | 'update',
	rows: readonly Repayment[]
) {
	const [, instalments] = yield* Effect.all(
		[
			validateRegistered(
				ctx.query,
				'loan_catalog_entry_repayment',
				verb,
				rows.map((row) => jsonObject(row))
			).pipe(refusing(ctx)),
			Effect.exit(assertInstalments(ctx, rows))
		],
		{ concurrency: 'unbounded' }
	);
	yield* instalments;
});

export default model('loan_catalog_entry_repayment', {
	description: 'models.loan_catalog_entry_repayment.description',
	record_label:
		"record.employment_id.employee_number + ' · ' + string(record.amount) + (record.paid_on != null ? ' · ' + string(record.paid_on) : '')",
	fields: {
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
	queries: {
		default: {
			fields: 'all',
			employment_id: { fields: 'all' },
			loan_id: { fields: 'all' },
			payroll_run_id: { fields: 'all' }
		},
		row: { fields: 'all' },
		payroll: {
			fields: ['loan_id', 'paid_on', 'amount', 'payroll_run_id'],
			employment_id: { fields: ['employee_id'] }
		},
		// which run it is shown on
		paid: { fields: ['payroll_run_id'], payroll_run_id: { fields: ['state'] } },
		// what a loan still takes, found by the loan's stint or the instalment's own
		owed: {
			fields: ['employment_id', 'amount', 'paid_on'],
			loan_id: { fields: ['employment_id', 'catalog_code'] }
		}
	},
	create: {
		fields: ['employment_id', 'loan_id', 'amount', 'paid_on', 'payment_reference'],
		transform: function* (changes, ctx) {
			yield* checked(
				ctx,
				'create',
				changes.map((c) => c.after)
			);
			return changes.map((c) => c.set);
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'loan_catalog_entry_repayment', changes);
		}
	},
	update: {
		fields: ['amount', 'paid_on', 'payment_reference', 'employment_id'],
		transform: function* (changes, ctx) {
			yield* checked(
				ctx,
				'update',
				changes.map((c) => c.after)
			);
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
