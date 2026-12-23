/**
 * The declared boundary of a catalog row's program: the only context roots it may read. A family absent here keeps the
 * full calculation roots until it is migrated.
 */
type Program = { readonly roots: readonly string[] };

/** What a period's day, hour and month are worth. */
const RATES = ['calendar_days', 'working_days', 'month_wage', 'day_rate', 'hour_rate'];
const PROGRAMS: Readonly<Record<string, Program>> = {
	overtime_catalog: {
		roots: [
			'work_events',
			'entry',
			'subject',
			'lookup',
			'base_pay',
			'subtotals',
			...RATES,
			'work',
			'run',
			'as_of'
		]
	},
	allowance_catalog: {
		roots: ['work_events', 'subject', 'lookup', 'subtotals', ...RATES, 'paid_share', 'run', 'as_of']
	},
	statutory_contribution_catalog: {
		roots: [
			'work_events',
			'subject',
			'lookup',
			'base_pay',
			'subtotals',
			'back_pay',
			...RATES,
			'balances',
			'statutory',
			'posted',
			'encashment',
			'allowance',
			'overtime',
			'work',
			'leave',
			'run',
			'as_of'
		]
	},
	leave_catalog: {
		// a `paid_share` slot also reads its date as `as_of`, the `event` that opened the row and the days `used` before it
		roots: [
			'work_events',
			'entry',
			'subject',
			'lookup',
			...RATES,
			'work',
			'run',
			'as_of',
			'event',
			'used'
		]
	},
	claim_catalog: {
		roots: [
			'work_events',
			'entry',
			'subject',
			'lookup',
			'month_wage',
			'day_rate',
			'hour_rate',
			'run'
		]
	},
	adhoc_catalog: {
		roots: [
			'work_events',
			'entry',
			'subject',
			'lookup',
			'base_pay',
			'subtotals',
			...RATES,
			'balances',
			'run',
			'as_of'
		]
	},
	loan_catalog: {
		roots: ['work_events', 'entry', 'subject', 'lookup']
	}
};

export const programOf = (model: string): Program | undefined => PROGRAMS[model];
