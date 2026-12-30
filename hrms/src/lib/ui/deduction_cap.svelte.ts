import { PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import {
	adhocDeducts,
	breachValues,
	firstBreach,
	monthOf,
	parseDeductionCap,
	type DatedDeduction,
	type ProposedDeduction
} from '../../service/deduction_cap/+service.js';
import { addMonths } from '../../service/foundation/+service.js';
import { idOf } from '../../service/reads/io.js';
import { pageLaws } from './law.svelte.js';

/**
 * A stint's deduction cap for a form, live: `breach(proposed, replaced)` is what the server answers for the same inputs
 * (`capBreach` → `firstBreach`): the refusal's values for the first input that takes its month past the cap of the law in
 * force on its day, or undefined when none does or a read is still on its way (the server still decides). `replaced` are
 * the stored rows the inputs stand in for. Call during component initialisation.
 */
type CapPageCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;

export function pageDeductionCap(
	ctx: Pick<CapPageCtx, 'query'>,
	of: () => {
		/** The code of the law the stint's company follows. */
		readonly law: string | undefined;
		readonly employment: string | undefined;
		readonly days: readonly string[];
	}
) {
	const target = $derived(of());
	const code = $derived(target.law);
	const laws = pageLaws(ctx, () => (code === undefined ? [] : [code]));
	const months = $derived([...new Set(target.days.map(monthOf))].toSorted());
	/** The stint, and the months its inputs fall in. */
	const asked = $derived.by(() => {
		const stint = target.employment;
		const first = months[0],
			last = months.at(-1);
		return stint === undefined || first === undefined || last === undefined
			? null
			: {
					stint: { eq: idOf('employment', stint) },
					window: { gte: PlainDate.unsafe(`${first}-01`), lt: addMonths(`${last}-01`, 1) }
				};
	});
	const stints = $derived(
		asked === null
			? null
			: ctx.query.employment({ name: 'kiosk', where: { id: asked.stint }, limit: 1 })
	);
	const terms = $derived(
		asked === null
			? null
			: ctx.query.contract_terms({
					name: 'row',
					where: { employment_id: asked.stint },
					limit: 1000
				})
	);
	const repayments = $derived(
		asked === null
			? null
			: ctx.query.loan_catalog_entry_repayment({
					name: 'owed',
					where: { employment_id: asked.stint, paid_on: asked.window },
					limit: 10000
				})
	);
	const adhoc = $derived(
		asked === null
			? null
			: ctx.query.adhoc_catalog_entry({
					name: 'row',
					where: { employment_id: asked.stint, incurred_on: asked.window },
					limit: 10000
				})
	);
	return {
		/** Whether an ad hoc entry of this code deducts under the law in force on its day, whatever its unit. */
		deducts: (catalog: string, day: string): boolean => {
			const law = code === undefined ? undefined : laws.on(code, day);
			return law !== undefined && adhocDeducts(law, catalog);
		},
		breach: (proposed: readonly DatedDeduction[], replaced: readonly string[]) => {
			const held = {
				stints: stints?.current?.rows,
				terms: terms?.current?.rows,
				repayments: repayments?.current?.rows,
				adhoc: adhoc?.current?.rows
			};
			if (
				code === undefined ||
				held.stints === undefined ||
				held.terms === undefined ||
				held.repayments === undefined ||
				held.adhoc === undefined
			)
				return undefined;
			const gone = new Set(replaced);
			const inputs: ProposedDeduction[] = proposed.flatMap((input, index) => {
				const cap = parseDeductionCap(laws.on(code, input.on)?.settings.deduction_cap ?? null);
				return cap === undefined ? [] : [{ index, cap, input }];
			});
			const deductions: DatedDeduction[] = [
				...held.repayments.flatMap((row) =>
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
				...held.adhoc.flatMap((row) => {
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
				held.terms.map((row) => ({
					employment_id: String(row.employment_id),
					effective_from: String(row.effective_from),
					rate: row.rate,
					clears: row.clears
				})),
				deductions,
				held.stints.map((row) => ({
					employment_id: String(row.id),
					to: row.effective_range.to == null ? null : String(row.effective_range.to)
				}))
			);
			return breach === undefined ? undefined : breachValues(breach);
		}
	};
}
