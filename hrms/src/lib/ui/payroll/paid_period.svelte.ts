import type { PageContext } from '@norbital-ai/fuselage/page';
import type { FormProps } from '@norbital-ai/ui';
import { observe_once } from '@norbital-ai/ui/effect';
import { stableJson } from '../../../service/foundation/+service.js';

type FormConfirm = NonNullable<FormProps['confirm']>;
/** A changed day; with `onwards`, a fact that holds from it and so reaches every later period too. */
type Change = { readonly day: unknown; readonly entity?: unknown; readonly onwards?: true };
type Run = {
	readonly entity_id: unknown;
	readonly salary_coverage: { readonly from: string; readonly to: string | null };
};

/** A reference as its id: a record holds the row it points at, a form its id. */
const keyOf = (value: unknown): string =>
	value !== null && typeof value === 'object' && 'id' in value ? String(value.id) : String(value);

/** Check both sides of a moved date. Never infer an unpaid period from a missing or incomplete page. */
export function paidCoverage(changes: readonly Change[], runs: readonly Run[], complete: boolean) {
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
			if ((change.onwards || from <= day) && (to === null || day <= to))
				periods.add(from + ' – ' + (to ?? '…'));
		}
	}
	if (!complete && dates.size > 0) return { kind: 'incomplete', dates: [...dates].sort() } as const;
	if (periods.size > 0) return { kind: 'paid', periods: [...periods].sort() } as const;
	return { kind: 'unpaid' } as const;
}

/** What a change of a stored record's undated facts reaches: every month of these companies from its `true_as_of`. */
export const undatedChanges = (
	{ values, before }: Parameters<FormConfirm>[0],
	fields: readonly string[],
	entities: readonly unknown[]
): readonly Change[] =>
	['true_as_of', ...fields].some(
		(name) => stableJson(values[name] ?? null) !== stableJson(before[name] ?? null)
	)
		? entities.flatMap((entity) =>
				[values, before].map((row) => ({ day: row['true_as_of'], entity, onwards: true as const }))
			)
		: [];

type PaidPageCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;
type PaidSource =
	| Pick<PaidPageCtx, 'query' | 't'>
	| {
			readonly t: PageContext['t'];
			readonly query: () => Pick<PaidPageCtx, 'query'>['query'] | null;
	  };

/** Advisory only. Payroll still determines corrections at calculation time. */
export const paidPeriods = (ctx: PaidSource) => {
	const runs = observe_once(() => {
		const query = typeof ctx.query === 'function' ? ctx.query() : ctx.query;
		return query === null
			? null
			: query.payroll_run({
					name: 'payroll',
					where: { state: { eq: 'CLOSED' }, kind: { eq: 'ON_CYCLE' } },
					limit: 1000,
					// a run whose reopening waits for approval is closed until that is decided
					as_of: 'approved',
					omit: [
						'pay_group_id',
						'period',
						'pay_date',
						'run_number',
						'updated_at',
						'entity_id.settings_code'
					]
				});
	});
	const question = (changes: readonly Change[]) => {
		if (typeof ctx.query === 'function' && ctx.query() === null) return null;
		const page = runs.current;
		const result = paidCoverage(
			changes,
			page?.rows ?? [],
			page !== undefined && !page.next && !runs.error
		);
		if (result.kind === 'unpaid') return null;
		const unverified = result.kind === 'incomplete';
		const named = result.kind === 'paid' ? result.periods : result.dates;
		// a fact that holds from a day may reach years of closed months: the first and the last say it
		const dates = named.length > 3 ? `${named[0]} … ${named.at(-1)}` : named.join(', ');
		const title = unverified ? ctx.t('paid_period.check') : ctx.t('paid_period.title');
		const body = unverified ? ctx.t('paid_period.unknown') : ctx.t('paid_period.note');
		return {
			title,
			body: dates ? dates + ' · ' + body : body,
			confirm_label: unverified ? ctx.t('paid_period.proceed') : ctx.t('paid_period.confirm')
		};
	};
	const confirm =
		(
			dates: readonly string[],
			companyOf: (row: Parameters<FormConfirm>[0]['values']) => unknown = () => undefined
		): FormConfirm =>
		({ values, before }) =>
			question(
				dates.flatMap((name) => [
					{ day: values[name], entity: companyOf({ ...before, ...values }) },
					{ day: before[name], entity: companyOf(before) }
				])
			);
	return { question, confirm };
};
