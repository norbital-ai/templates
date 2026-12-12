import type { PageContext } from '@norbital-ai/fuselage/page';
import type { FormProps } from '@norbital-ai/ui';
import { observe_once } from '@norbital-ai/ui/effect';

type FormConfirm = NonNullable<FormProps['confirm']>;
type Change = { readonly day: unknown; readonly entity?: unknown };
type Run = {
	readonly entity_id: unknown;
	readonly salary_coverage: { readonly from: string; readonly to: string | null };
};

/** A reference as its id: a record holds the row it points at, a form its id. */
const keyOf = (value: unknown): string =>
	value !== null && typeof value === 'object' && 'id' in value ? String(value.id) : String(value);

/** Check both sides of a moved date. Never infer an unpaid period from a missing or incomplete page. */
export function paidCoverage(
	changes: readonly Change[],
	runs: readonly Run[],
	complete: boolean,
	priced: boolean
) {
	const periods = new Set<string>();
	const dates = new Set<string>();
	for (const change of changes) {
		if (change.day == null) continue;
		const day = String(change.day).slice(0, 10);
		if (!day) continue;
		dates.add(day);
		for (const run of runs) {
			if (change.entity != null && keyOf(run.entity_id) !== keyOf(change.entity)) continue;
			const { from, to } = run.salary_coverage;
			if (from <= day && (to === null || day <= to)) periods.add(from + ' – ' + (to ?? '…'));
		}
	}
	if (!complete && dates.size > 0) return { kind: 'incomplete', dates: [...dates].sort() } as const;
	if (periods.size > 0) return { kind: 'paid', periods: [...periods].sort() } as const;
	if (priced) return { kind: 'linked', dates: [...dates].sort() } as const;
	return { kind: 'unpaid' } as const;
}

/** Advisory only. Payroll still determines corrections at calculation time. */
export const paidPeriods = (ctx: Pick<PageContext, 'query' | 't'>) => {
	const runs = observe_once(() =>
		ctx.query({
			payroll_run: {
				where: { state: { eq: 'PAID' }, kind: { eq: 'ON_CYCLE' } },
				fields: ['salary_coverage', 'entity_id'],
				limit: 1000
			}
		})
	);
	const question = (changes: readonly Change[], priced = false) => {
		const page = runs.current?.payroll_run;
		const result = paidCoverage(
			changes,
			page?.rows ?? [],
			page !== undefined && !page.next && !runs.error,
			priced
		);
		if (result.kind === 'unpaid') return null;
		const unverified = result.kind === 'incomplete';
		const dates = (result.kind === 'paid' ? result.periods : result.dates).join(', ');
		const title = unverified ? ctx.t('paid_period.check') : ctx.t('paid_period.title');
		const body = unverified ? ctx.t('paid_period.unknown') : ctx.t('paid_period.note');
		return {
			title,
			body: dates ? dates + ' · ' + body : body,
			confirm_label: unverified ? ctx.t('paid_period.proceed') : ctx.t('paid_period.confirm')
		};
	};
	const confirm =
		(priced: () => boolean, dates: readonly string[], company?: string): FormConfirm =>
		({ values, before }) =>
			question(
				dates.flatMap((name) => [
					{
						day: values[name],
						entity: company === undefined ? undefined : (values[company] ?? before[company])
					},
					{ day: before[name], entity: company === undefined ? undefined : before[company] }
				]),
				priced()
			);
	return { question, confirm };
};
