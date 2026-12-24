import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { refusing } from '../../payroll_run/service/refusals.js';
import {
	refuseIneligible,
	applyRegisteredEffects,
	validateRegistered
} from '../../jurisdiction/service/registrations.js';
import { jsonObject } from '../../../../lib/foundation.js';
import { capBreach } from '../service/deduction_cap.js';

export default model('loan_catalog_entry', {
	description: 'models.loan_catalog_entry.description',
	record_label: "record.employment_id.employee_number + ' · ' + record.catalog_code",
	fields: {
		entity_id: { kind: 'ref', to: 'entity' },
		employment_id: { kind: 'ref', to: 'employment', inverse: 'loan_catalog_entry' },
		catalog_code: { kind: 'text' },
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
		default: {
			fields: 'all',
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } }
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
			yield* applyRegisteredEffects(ctx, 'create', 'loan_catalog_entry', changes);
		}
	},
	update: {
		fields: [
			'catalog_code',
			'quantity',
			'repayment_period',
			'evidence_file',
			'entity_id',
			'employment_id'
		],
		// a stint's last day takes away the schedule its final settlement replaces (`loansOnLastDay`)
		repayments: { fields: [] },
		transform: function* (changes, ctx) {
			const proposed = changes.map((change) => jsonObject(change.after));
			// the loan's catalogue row says which cap each instalment meets
			const moved = changes.filter((c) => c.changed('catalog_code'));
			// a loan moved to another stint or company (a transfer) takes the instalments no closed run has taken, in this
			// same write: a repayment stands where its loan does; one taken keeps the stint and company that took it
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
													'paid_on'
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
			const breach = yield* capBreach(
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
			).pipe(refusing(ctx));
			if (breach !== undefined) {
				const loan = loanOf(instalments[breach.index]);
				return yield* ctx.refuse('errors.deduction_cap_exceeded', {
					...(loan === undefined ? {} : { row: changes.indexOf(loan) }),
					values: breach.values
				});
			}
			const sets = changes.map((c) => c.set);
			return follow.length === 0
				? sets
				: { sets, with: { loan_catalog_entry_repayment: { update: follow } } };
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'update', 'loan_catalog_entry', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			yield* validateRegistered(
				ctx.query,
				'loan_catalog_entry',
				'delete',
				changes.map((change) => jsonObject(change.before))
			).pipe(refusing(ctx));
		}
	}
});
