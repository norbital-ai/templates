import { PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { Option } from 'effect';
import {
	adhocDeducts,
	breachValues,
	decodeDeductionCap,
	firstBreach,
	monthOf,
	type DatedDeduction,
	type ProposedDeduction
} from '../deduction_cap.js';
import { addMonths } from '../foundation.js';
import { idOf } from '../reads.js';
import { pageLaws } from './law.svelte.js';

/**
 * A stint's deduction cap for a form, live: `breach(proposed, replaced)` is what the server answers for the same inputs
 * (`capBreach` → `firstBreach`): the refusal's values for the first input that takes its month past the cap of the law in
 * force on its day, or undefined when none does or a read is still on its way (the server still decides). `replaced` are
 * the stored rows the inputs stand in for. Call during component initialisation.
 */
export function pageDeductionCap(
	ctx: Pick<PageContext, 'query'>,
	of: () => {
		readonly entity: string | undefined;
		readonly employment: string | undefined;
		readonly days: readonly string[];
	}
) {
	const target = $derived(of());
	const company = $derived(
		target.entity !== undefined
			? ctx.query({
					entity: {
						output: 'self_service',
						where: { id: { eq: idOf('entity', target.entity) } },
						fields: ['settings_code'],
						limit: 1
					}
				})
			: target.employment !== undefined
				? ctx.query({
						entity: {
							where: {
								employment: { some: { id: { eq: idOf('employment', target.employment) } } }
							},
							fields: ['settings_code'],
							limit: 1
						}
					})
				: null
	);
	const code = $derived(company?.current?.entity.rows[0]?.settings_code);
	const laws = pageLaws(ctx, () => (code === undefined ? [] : [code]));
	const months = $derived([...new Set(target.days.map(monthOf))].toSorted());
	const stored = $derived.by(() => {
		const stint = target.employment;
		const first = months[0],
			last = months.at(-1);
		if (stint === undefined || first === undefined || last === undefined) return null;
		const window = {
			gte: PlainDate.unsafe(`${first}-01`),
			lt: addMonths(`${last}-01`, 1)
		};
		const employment = { eq: idOf('employment', stint) };
		return ctx.query({
			employment: {
				where: { id: { eq: idOf('employment', stint) } },
				fields: ['id', 'effective_range'],
				limit: 1
			},
			contract_terms: {
				where: { employment_id: employment },
				fields: ['employment_id', 'effective_from', 'rate', 'clears'],
				limit: 1000
			},
			loan_catalog_entry_repayment: {
				where: { employment_id: employment, paid_on: window },
				fields: ['id', 'employment_id', 'amount', 'paid_on'],
				loan_id: { fields: ['catalog_code'] },
				limit: 10000
			},
			adhoc_catalog_entry: {
				where: { employment_id: employment, incurred_on: window },
				fields: ['id', 'employment_id', 'catalog_code', 'quantity', 'incurred_on'],
				limit: 10000
			}
		});
	});
	return {
		/** Whether an ad hoc entry of this code deducts under the law in force on its day, whatever its unit. */
		deducts: (catalog: string, day: string): boolean => {
			const law = code === undefined ? undefined : laws.on(code, day);
			return law !== undefined && adhocDeducts(law, catalog);
		},
		breach: (proposed: readonly DatedDeduction[], replaced: readonly string[]) => {
			const rows = stored?.current;
			if (code === undefined || rows === undefined) return undefined;
			const gone = new Set(replaced);
			const inputs: ProposedDeduction[] = proposed.flatMap((input, index) =>
				Option.match(decodeDeductionCap(laws.on(code, input.on)?.settings.deduction_cap ?? null), {
					onNone: () => [],
					onSome: (cap) => [{ index, cap, input }]
				})
			);
			const deductions: DatedDeduction[] = [
				...rows.loan_catalog_entry_repayment.rows.flatMap((row) =>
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
				...rows.adhoc_catalog_entry.rows.flatMap((row) => {
					const law = laws.on(code, String(row.incurred_on));
					return gone.has(String(row.id)) ||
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
				inputs,
				rows.contract_terms.rows.map((row) => ({
					employment_id: String(row.employment_id),
					effective_from: String(row.effective_from),
					rate: row.rate,
					clears: row.clears
				})),
				deductions,
				rows.employment.rows.map((row) => ({
					employment_id: String(row.id),
					to: row.effective_range.to == null ? null : String(row.effective_range.to)
				}))
			);
			return breach === undefined ? undefined : breachValues(breach);
		}
	};
}
