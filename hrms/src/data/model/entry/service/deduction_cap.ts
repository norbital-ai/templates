import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import {
	adhocDeducts,
	breachValues,
	firstBreach,
	monthOf,
	parseDeductionCap,
	type DatedDeduction,
	type ProposedDeduction
} from '../../../../service/deduction_cap/+service.js';
import { addMonths, type JsonObject } from '../../../../service/foundation/+service.js';
import { idsOf, queryRows, type Reader } from '../../../../service/reads/io.js';
import type { Law } from '../../jurisdiction/service/law.js';
import { lawsFor } from '../../jurisdiction/service/registration_context.js';

/**
 * The first input of a write that takes its month past its jurisdiction's deduction cap (`law.deduction_cap`), decided
 * by `firstBreach` on the stints' terms and the months' loan instalments and ad hoc deductions as the act leaves them
 * (`as_of: 'write'`), each of `rows` (this write's `collection` rows, with their ids) counted once, as proposed. Four
 * reads: the rows' laws (two), then the stints, their terms and the months' inputs, then the instalments' loans.
 */
export const capBreach = Effect.fnUntraced(function* (
	read: Reader,
	collection: 'loan_catalog_entry_repayment' | 'adhoc_catalog_entry',
	rows: readonly JsonObject[],
	deduction: (index: number, law: Law) => DatedDeduction | undefined
) {
	if (rows.length === 0) return undefined;
	const { laws } = yield* lawsFor(read, collection, 'create', rows);
	const proposed: (ProposedDeduction & { readonly law: Law })[] = laws.flatMap(({ law, at }) => {
		const cap = parseDeductionCap(law.settings.deduction_cap ?? null);
		return cap === undefined
			? []
			: at.flatMap((index) => {
					const input = deduction(index, law);
					return input === undefined ? [] : [{ index, cap, input, law }];
				});
	});
	if (proposed.length === 0) return undefined;
	const months = [...new Set(proposed.map(({ input }) => monthOf(input.on)))].toSorted();
	const first = months[0] ?? '',
		last = months.at(-1) ?? first;
	const window = {
		gte: PlainDate.unsafe(`${first}-01`),
		lt: addMonths(`${last}-01`, 1)
	};
	const stints = idsOf('employment', new Set(proposed.map(({ input }) => input.employment_id)));
	// what the act leaves: a stint ended, terms agreed or instalments replaced in the same write count as written
	const held = yield* queryRows({
		employment: read.employment({
			name: 'kiosk',
			where: { id: { in: stints } },
			limit: 10000,
			as_of: 'write'
		}),
		contract_terms: read.contract_terms({
			name: 'row',
			where: { employment_id: { in: stints } },
			limit: 10000,
			as_of: 'write'
		}),
		loan_catalog_entry_repayment: read.loan_catalog_entry_repayment({
			name: 'row',
			where: { employment_id: { in: stints }, paid_on: window },
			limit: 10000,
			as_of: 'write'
		}),
		adhoc_catalog_entry: read.adhoc_catalog_entry({
			name: 'row',
			where: { employment_id: { in: stints }, incurred_on: window },
			limit: 10000,
			as_of: 'write'
		})
	});
	// an act's read joins nothing: each instalment's code is its loan's, as the act leaves the loan
	const { loan_catalog_entry: loans } = yield* queryRows({
		loan_catalog_entry: read.loan_catalog_entry({
			name: 'row',
			where: {
				id: {
					in: idsOf(
						'loan_catalog_entry',
						held.loan_catalog_entry_repayment.map((row) => row.loan_id)
					)
				}
			},
			limit: 10000,
			as_of: 'write'
		})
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
