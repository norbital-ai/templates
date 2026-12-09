import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { guardSeal } from '../service/entries.js';
import { amendmentsFor, refusing } from '../../payroll_run/service/amendments.js';
import {
	refuseIneligible,
	tap,
	validateRegistered
} from '../../jurisdiction/service/registrations.js';
import { jsonObject } from '../../../../lib/foundation.js';
import { capBreach } from '../service/deduction_cap.js';
import type { Id, WriteCtx } from '@norbital-ai/fuselage';

/** The periods these dated instalments fall in: each is worked out again where a run has paid it. */
const touchedBy = (
	instalments: readonly {
		readonly employment_id: string;
		readonly paid_on?: string | null | undefined;
		readonly payroll_run_id?: string | null | undefined;
	}[]
) =>
	instalments.flatMap((row) =>
		row.paid_on == null
			? []
			: [
					{
						employment: row.employment_id,
						from: row.paid_on,
						run: row.payroll_run_id ?? null,
						attendance: true
					}
				]
	);
/** The amendment rows of the paid periods these loans' dated instalments fall in. */
const instalmentAmendments = Effect.fnUntraced(function* (
	read: WriteCtx<'loan_catalog_entry'>['query'],
	loans: readonly Id<'loan_catalog_entry'>[]
) {
	if (loans.length === 0) return yield* amendmentsFor(read, []);
	const { loan_catalog_entry_repayment: instalments } = yield* read({
		loan_catalog_entry_repayment: {
			where: { loan_id: { in: loans } },
			fields: ['employment_id', 'paid_on', 'payroll_run_id'],
			limit: 10000
		}
	});
	return yield* amendmentsFor(read, touchedBy(instalments.rows));
});

export default model('loan_catalog_entry', {
	description: 'One employee loan advance and its repayment period.',
	record_label: "record.employment_id.employee_number + ' · ' + record.catalog_code",
	fields: {
		entity_id: { kind: 'ref', to: 'entity' },
		employment_id: { kind: 'ref', to: 'employment', inverse: 'loan_catalog_entry' },
		catalog_code: { kind: 'text' },
		payroll_run_id: { kind: 'ref', to: 'payroll_run', optional: true, on_delete: 'set_null' },
		quantity: { kind: 'decimal', scale: 12, min: 0 },
		recovered: {
			kind: 'sum',
			of: 'repayments.amount',
			hidden: true
		},
		repayment_period: { kind: 'period', of: 'date' },
		evidence_file: {
			kind: 'file',
			accept: ['application/pdf', 'image/*'],
			max: '20MiB',
			optional: true
		}
	},
	// found by the employment's search text: its number or the person's name
	indexes: { search: { text: ['employment_id'] } },
	outputs: {
		// the payroll run's named read: this model through the stint a run finds it by
		run: {
			fields: 'all',
			repayments: { fields: ['id', 'entity_id', 'payroll_run_id', 'paid_on'] }
		},
		default: {
			fields: 'all',
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } },
			payroll_run_id: { fields: 'all' }
		}
	},
	create: {
		fields: [
			'entity_id',
			'employment_id',
			'catalog_code',
			'quantity',
			'repayment_period',
			'evidence_file'
		],
		// a loan arrives with its schedule: one write, so none is left without instalments
		repayments: {
			fields: ['entity_id', 'employment_id', 'amount', 'paid_on', 'payment_reference']
		},
		transform: function* (changes, ctx) {
			const rows = changes.map((c) => jsonObject(c.after));
			// both read beside each other; a registered rule refuses first
			const [, eligible] = yield* Effect.all(
				[
					validateRegistered(ctx.query, 'loan_catalog_entry', 'create', rows).pipe(refusing(ctx)),
					Effect.exit(refuseIneligible(ctx.query, 'loan_catalog_entry', rows).pipe(refusing(ctx)))
				],
				{ concurrency: 'unbounded' }
			);
			yield* eligible;
			return changes.map((c) => c.set);
		},
		effect: function* (changes, ctx) {
			yield* tap(
				ctx,
				'create',
				'loan_catalog_entry',
				changes.map(({ after }) => ({ after }))
			);
		}
	},
	update: {
		fields: [
			'payroll_run_id',
			'catalog_code',
			'quantity',
			'repayment_period',
			'evidence_file',
			'entity_id',
			'employment_id'
		],
		transform: function* (changes, ctx) {
			if (yield* guardSeal(ctx, changes)) return changes.map((change) => change.set);
			const proposed = changes.map((change) => jsonObject(change.after));
			// the loan's catalogue row says where each instalment lands on a payslip and which cap it meets: another row
			// amends every period that took one
			const moved = changes.filter((c) => c.changed('catalog_code'));
			// a loan moved to another stint or company (a transfer) takes the instalments no run has taken, in this same
			// write: a repayment stands where its loan does; one a run took keeps the stint and company that paid it
			const relocated = changes.filter((c) => c.changed('employment_id') || c.changed('entity_id'));
			// either way each instalment, as the act leaves it, takes its month no further than the cap: under its loan's
			// code, where it will stand
			const rechecked = [...new Set([...moved, ...relocated])];
			// the instalments read beside the law's checks; a registered rule refuses first, then eligibility
			const [, eligible, [open, held]] = yield* Effect.all(
				[
					validateRegistered(ctx.query, 'loan_catalog_entry', 'update', proposed).pipe(
						refusing(ctx)
					),
					Effect.exit(
						refuseIneligible(ctx.query, 'loan_catalog_entry', proposed).pipe(refusing(ctx))
					),
					Effect.all(
						[
							relocated.length === 0
								? Effect.succeed([])
								: ctx
										.query({
											loan_catalog_entry_repayment: {
												where: {
													loan_id: { in: relocated.map((c) => c.before.id) },
													payroll_run_id: { is_null: true }
												},
												fields: ['id', 'revision', 'loan_id'],
												limit: 10000
											}
										})
										.pipe(Effect.map((got) => got.loan_catalog_entry_repayment.rows)),
							rechecked.length === 0
								? Effect.succeed([])
								: ctx
										.query({
											loan_catalog_entry_repayment: {
												where: { loan_id: { in: rechecked.map((c) => c.before.id) } },
												fields: [
													'id',
													'loan_id',
													'entity_id',
													'employment_id',
													'amount',
													'paid_on',
													'payroll_run_id'
												],
												as_of: 'act',
												limit: 10000
											}
										})
										.pipe(Effect.map((got) => got.loan_catalog_entry_repayment.rows))
						],
						{ concurrency: 'unbounded' }
					)
				],
				{ concurrency: 'unbounded' }
			);
			yield* eligible;
			const follow = open.flatMap((row) => {
				const loan = relocated.find((c) => c.before.id === row.loan_id)?.after;
				return loan === undefined
					? []
					: [
							{
								target: { id: row.id, revision: row.revision },
								set: { entity_id: loan.entity_id, employment_id: loan.employment_id }
							}
						];
			});
			const instalments = held.map((row) => ({
				...row,
				...follow.find((moving) => moving.target.id === row.id)?.set
			}));
			const loanOf = (row: (typeof instalments)[number] | undefined) =>
				rechecked.find((c) => c.before.id === row?.loan_id);
			// the cap refuses first; the amended periods read beside it
			const [breach, carried] = yield* Effect.all(
				[
					capBreach(
						ctx.query,
						'loan_catalog_entry_repayment',
						instalments.map((row) => jsonObject(row)),
						(index) => {
							const row = instalments[index];
							const loan = loanOf(row)?.after;
							return row === undefined || row.paid_on == null || loan === undefined
								? undefined
								: {
										employment_id: row.employment_id,
										on: row.paid_on,
										code: loan.catalog_code,
										amount: row.amount
									};
						}
					).pipe(refusing(ctx)),
					Effect.exit(
						amendmentsFor(
							ctx.query,
							touchedBy(held.filter((row) => moved.some((c) => c.before.id === row.loan_id)))
						).pipe(refusing(ctx))
					)
				],
				{ concurrency: 'unbounded' }
			);
			if (breach !== undefined) {
				const loan = loanOf(instalments[breach.index]);
				return yield* ctx.refuse('errors.deduction_cap_exceeded', {
					...(loan === undefined ? {} : { row: changes.indexOf(loan) }),
					values: breach.values
				});
			}
			return {
				sets: changes.map((c) => c.set),
				...(follow.length === 0
					? {}
					: { with: { loan_catalog_entry_repayment: { update: follow } } }),
				on_approved: yield* carried
			};
		},
		effect: function* (changes, ctx) {
			yield* tap(ctx, 'update', 'loan_catalog_entry', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			// a loan goes with its instalments: each period that took one is worked out again without it. A registered
			// rule refuses first
			const [, carried] = yield* Effect.all(
				[
					validateRegistered(
						ctx.query,
						'loan_catalog_entry',
						'delete',
						changes.map((change) => jsonObject(change.before))
					).pipe(refusing(ctx)),
					Effect.exit(
						instalmentAmendments(
							ctx.query,
							changes.map((change) => change.before.id)
						).pipe(refusing(ctx))
					)
				],
				{ concurrency: 'unbounded' }
			);
			return { on_approved: yield* carried };
		}
	}
});
