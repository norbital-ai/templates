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
 * by `firstBreach` on the stints' terms and the months' loan instalments and ad hoc deductions as the act leaves them
 * (`as_of: 'act'`), each of `rows` (this write's `collection` rows, with their ids) counted once, as proposed. Four
 * reads: the rows' laws (two), then the stints, their terms and the months' inputs, then the instalments' loans.
 */
export const capBreach = Effect.fnUntraced(function* (
	read: Reader,
	collection: 'loan_catalog_entry_repayment' | 'adhoc_catalog_entry',
	rows: readonly JsonObject[],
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
	// what the act leaves: a stint ended, terms agreed or instalments replaced in the same write count as written
	const held = yield* queryRows(read, {
		employment: {
			where: { id: { in: stints } },
			fields: ['id', 'effective_range'],
			limit: 10000,
			as_of: 'act'
		},
		contract_terms: {
			where: { employment_id: { in: stints } },
			fields: ['employment_id', 'effective_from', 'rate', 'clears'],
			limit: 10000,
			as_of: 'act'
		},
		loan_catalog_entry_repayment: {
			where: { employment_id: { in: stints }, paid_on: window },
			fields: ['id', 'employment_id', 'loan_id', 'amount', 'paid_on'],
			limit: 10000,
			as_of: 'act'
		},
		adhoc_catalog_entry: {
			where: { employment_id: { in: stints }, incurred_on: window },
			fields: ['id', 'employment_id', 'catalog_code', 'quantity', 'incurred_on'],
			limit: 10000,
			as_of: 'act'
		}
	});
	// an act's read names no layers: each instalment's code is its loan's, as the act leaves the loan
	const { loan_catalog_entry: loans } = yield* queryRows(read, {
		loan_catalog_entry: {
			where: {
				id: {
					in: idsOf(
						'loan_catalog_entry',
						held.loan_catalog_entry_repayment.map((row) => row.loan_id)
					)
				}
			},
			fields: ['id', 'catalog_code'],
			limit: 10000,
			as_of: 'act'
		}
	});
	const codeOf = new Map(loans.map((loan) => [String(loan.id), loan.catalog_code]));
	// the act's read holds the proposed rows too: they count as proposed, not again
	const own = new Set(rows.map((row) => String(row.id)));
	const proposedHere = (model: typeof collection, id: unknown) =>
		model === collection && own.has(String(id));
	// an ad hoc row deducts under the law of its stint's inputs: one company's law within a month
	const lawOf = new Map(proposed.map(({ input, law }) => [input.employment_id, law]));
	const deductions: DatedDeduction[] = [
		...held.loan_catalog_entry_repayment.flatMap((row) => {
			const code = codeOf.get(String(row.loan_id));
			return proposedHere('loan_catalog_entry_repayment', row.id) ||
				row.paid_on == null ||
				code === undefined
				? []
				: [
						{
							employment_id: String(row.employment_id),
							on: String(row.paid_on),
							code,
							amount: row.amount
						}
					];
		}),
		...held.adhoc_catalog_entry.flatMap((row) => {
			const law = lawOf.get(String(row.employment_id));
			return proposedHere('adhoc_catalog_entry', row.id) ||
				law === undefined ||
				!adhocDeducts(law, row.catalog_code)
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
		held.contract_terms.map((row) => ({
			employment_id: String(row.employment_id),
			effective_from: String(row.effective_from),
			rate: row.rate,
			clears: row.clears
		})),
		deductions,
		held.employment.map((row) => ({
			employment_id: String(row.id),
			to: row.effective_range.to == null ? null : String(row.effective_range.to)
		}))
	);
	return breach === undefined ? undefined : { index: breach.index, values: breachValues(breach) };
});
