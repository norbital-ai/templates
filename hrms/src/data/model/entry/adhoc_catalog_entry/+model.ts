import { model } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { entryDelete, entryWrite } from '../service/entries.js';
import {
	applyRegisteredEffects,
	refuseIneligible
} from '../../jurisdiction/service/registrations.js';
import { refusing } from '../../payroll_run/service/refusals.js';
import { jsonObject } from '../../../../lib/foundation.js';
import { capBreach } from '../service/deduction_cap.js';
import { adhocDeducts } from '../../../../lib/deduction_cap.js';
import type { Id, WriteCtx } from '@norbital-ai/fuselage';

/** No ad hoc deduction takes its month past the jurisdiction's deduction cap (`capBreach`), as the act leaves the month. */
const assertWithinCap = function* (
	ctx: WriteCtx<'adhoc_catalog_entry'>,
	rows: readonly {
		readonly id: Id<'adhoc_catalog_entry'>;
		readonly employment_id: string;
		readonly catalog_code: string;
		readonly quantity: string;
		readonly incurred_on: string;
	}[]
) {
	const breach = yield* capBreach(
		ctx.query,
		'adhoc_catalog_entry',
		rows.map((row) => jsonObject(row)),
		(index, law) => {
			const row = rows[index];
			return row === undefined || !adhocDeducts(law, row.catalog_code)
				? undefined
				: {
						employment_id: row.employment_id,
						on: row.incurred_on,
						code: row.catalog_code,
						amount: row.quantity
					};
		}
	).pipe(refusing(ctx));
	if (breach !== undefined)
		return yield* ctx.refuse('errors.deduction_cap_exceeded', {
			row: breach.index,
			field: 'quantity',
			values: breach.values
		});
};

export default model('adhoc_catalog_entry', {
	description: 'models.adhoc_catalog_entry.description',
	record_label:
		"record.employment_id.employee_number + ' · ' + record.catalog_code + ' · ' + string(record.quantity)",
	fields: {
		entity_id: { kind: 'ref', to: 'entity' },
		employment_id: { kind: 'ref', to: 'employment', inverse: 'adhoc_catalog_entry' },
		catalog_code: { kind: 'text' },
		// the off-cycle run HR named to pay it, or the closed run that paid it
		payroll_run_id: {
			kind: 'ref',
			to: 'payroll_run',
			inverse: 'adhoc',
			optional: true,
			on_delete: 'set_null'
		},
		description: { kind: 'text' },
		quantity: { kind: 'decimal', scale: 12, min: 0 },
		unit: {
			kind: 'enum',
			values: ['DAY', 'CALENDAR_DAY', 'HOUR', 'MONEY', 'COUNT'],
			default: 'MONEY'
		},
		incurred_on: { kind: 'date' },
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
			employment_id: { fields: 'all', employee_id: { fields: ['name'] } },
			payroll_run_id: { fields: 'all' }
		}
	},
	create: {
		fields: [
			'entity_id',
			'employment_id',
			'catalog_code',
			'description',
			'quantity',
			'unit',
			'incurred_on',
			'evidence_file'
		],
		transform: function* (changes, ctx) {
			// the cap refuses first, then the entry's own checks, then its row's eligibility; their reads cross beside each
			// other
			const [, entry, eligible] = yield* Effect.all(
				[
					Effect.gen(function* () {
						yield* assertWithinCap(
							ctx,
							changes.map((change) => change.after)
						);
					}),
					Effect.exit(entryWrite(ctx, 'adhoc_catalog_entry', 'create', changes)),
					Effect.exit(
						refuseIneligible(
							ctx.query,
							'adhoc_catalog_entry',
							changes.map((change) => jsonObject(change.after))
						).pipe(refusing(ctx))
					)
				],
				{ concurrency: 'unbounded' }
			);
			const written = yield* entry;
			yield* eligible;
			return written;
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'create', 'adhoc_catalog_entry', changes);
		}
	},
	update: {
		fields: [
			'payroll_run_id',
			'catalog_code',
			'description',
			'quantity',
			'unit',
			'incurred_on',
			'evidence_file'
		],
		transform: function* (changes, ctx) {
			// an off-cycle run names its entries; what a closed run paid stays shown on it, as does what one paid or would
			// pay while its closing or reopening waits for approval
			const moved = changes.filter((change) => change.changed('payroll_run_id'));
			if (moved.length > 0) {
				const { payroll_run } = yield* ctx.query({
					payroll_run: {
						where: {
							id: {
								in: moved.flatMap(({ before, after }) => [
									...(before.payroll_run_id == null ? [] : [before.payroll_run_id]),
									...(after.payroll_run_id == null ? [] : [after.payroll_run_id])
								])
							}
						},
						fields: ['state'],
						limit: 10000
					}
				});
				if (payroll_run.rows.some((run) => run.state === 'CLOSED' || run.$approval != null))
					return yield* ctx.refuse('errors.adhoc_entry_paid_by', { field: 'payroll_run_id' });
			}
			// the cap refuses first, then the entry's own checks, then its row's eligibility; their reads cross beside each
			// other. A run that names an entry leaves it as its row judged it
			const [, entry, eligible] = yield* Effect.all(
				[
					Effect.gen(function* () {
						yield* assertWithinCap(
							ctx,
							changes.map((change) => change.after)
						);
					}),
					Effect.exit(entryWrite(ctx, 'adhoc_catalog_entry', 'update', changes)),
					Effect.exit(
						refuseIneligible(
							ctx.query,
							'adhoc_catalog_entry',
							changes
								.filter((change) => !change.changed('payroll_run_id'))
								.map((change) => jsonObject(change.after))
						).pipe(refusing(ctx))
					)
				],
				{ concurrency: 'unbounded' }
			);
			const written = yield* entry;
			yield* eligible;
			return written;
		},
		effect: function* (changes, ctx) {
			yield* applyRegisteredEffects(ctx, 'update', 'adhoc_catalog_entry', changes);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			return yield* entryDelete(ctx, 'adhoc_catalog_entry', changes);
		}
	}
});
