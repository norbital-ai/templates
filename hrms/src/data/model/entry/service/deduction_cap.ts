import { PlainDate } from '@norbital-ai/fuselage';
import { Effect, Option } from 'effect';
import {
	adhocDeducts,
	breachValues,
	decodeDeductionCap,
	firstBreach,
	monthOf,
	nextMonth,
	type DatedDeduction,
	type ProposedDeduction
} from '../../../../lib/deduction_cap.js';
import type { JsonObject } from '../../../../lib/foundation.js';
import { idsOf, queryRows, type Reader } from '../../../../lib/reads.js';
import type { Law } from '../../jurisdiction/service/law.js';
import { lawsFor, type SubjectCache } from '../../jurisdiction/service/registration_context.js';

/**
 * The first input of a write that takes its month past its jurisdiction's deduction cap (`law.deduction_cap`), decided
 * by `firstBreach` on the stints' terms and the months' loan instalments and ad hoc deductions as they are stored, the
 * rows the write replaces left out. Three reads: the rows' laws (two), then the stints, their terms and the months'
 * other inputs.
 */
export const capBreach = Effect.fnUntraced(function* (
	read: Reader,
	collection: 'loan_catalog_entry_repayment' | 'adhoc_catalog_entry',
	rows: readonly JsonObject[],
	replaced: readonly string[],
	deduction: (index: number, law: Law) => DatedDeduction | undefined
) {
	if (rows.length === 0) return undefined;
	const cache: SubjectCache = { stints: new Map(), employers: new Map(), employees: new Map() };
	const { laws } = yield* lawsFor(read, collection, 'create', rows, cache);
	const proposed: (ProposedDeduction & { readonly law: Law })[] = laws.flatMap(({ law, at }) =>
		Option.match(decodeDeductionCap(law.settings.deduction_cap ?? null), {
			onNone: () => [],
			onSome: (cap) =>
				at.flatMap((index) => {
					const input = deduction(index, law);
					return input === undefined ? [] : [{ index, cap, input, law }];
				})
		})
	);
	if (proposed.length === 0) return undefined;
	const months = [...new Set(proposed.map(({ input }) => monthOf(input.on)))].toSorted();
	const first = months[0] ?? '',
		last = months.at(-1) ?? first;
	const window = {
		gte: PlainDate.unsafe(`${first}-01`),
		lt: PlainDate.unsafe(`${nextMonth(last)}-01`)
	};
	const stints = idsOf('employment', new Set(proposed.map(({ input }) => input.employment_id)));
	const stored = yield* queryRows(read, {
		employment: {
			where: { id: { in: stints } },
			fields: ['id', 'effective_range'],
			limit: 10000
		},
		contract_terms: {
			where: { employment_id: { in: stints } },
			fields: ['employment_id', 'effective_from', 'rate'],
			limit: 10000
		},
		loan_catalog_entry_repayment: {
			where: { employment_id: { in: stints }, paid_on: window },
			fields: ['id', 'employment_id', 'amount', 'paid_on'],
			loan_id: { fields: ['catalog_code'] },
			limit: 10000
		},
		adhoc_catalog_entry: {
			where: { employment_id: { in: stints }, incurred_on: window },
			fields: ['id', 'employment_id', 'catalog_code', 'quantity', 'unit', 'incurred_on'],
			limit: 10000
		}
	});
	const gone = new Set(replaced);
	// an ad hoc row deducts under the law of its stint's inputs: one company's law within a month
	const lawOf = new Map(proposed.map(({ input, law }) => [input.employment_id, law]));
	const deductions: DatedDeduction[] = [
		...stored.loan_catalog_entry_repayment.flatMap((row) =>
			gone.has(String(row.id)) || row.paid_on == null || row.loan_id == null
				? []
				: [
						{
							employment_id: String(row.employment_id),
							on: String(row.paid_on),
							code: row.loan_id.catalog_code,
							amount: row.amount
						}
					]
		),
		...stored.adhoc_catalog_entry.flatMap((row) => {
			const law = lawOf.get(String(row.employment_id));
			return gone.has(String(row.id)) ||
				law === undefined ||
				!adhocDeducts(law, row.catalog_code, row.unit)
				? []
				: [
						{
							employment_id: String(row.employment_id),
							on: String(row.incurred_on),
							code: row.catalog_code,
							amount: row.quantity
						}
					];
		})
	];
	const breach = firstBreach(
		proposed,
		stored.contract_terms.map((row) => ({
			employment_id: String(row.employment_id),
			effective_from: String(row.effective_from),
			rate: row.rate
		})),
		deductions,
		stored.employment.map((row) => ({
			employment_id: String(row.id),
			to: row.effective_range.to == null ? null : String(row.effective_range.to)
		}))
	);
	return breach === undefined ? undefined : { index: breach.index, values: breachValues(breach) };
});
