// Direct-import formal verification of `./+service.ts` (proration conservation, non-overlap timeline, gap/plan rules, rollups).
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id
} from '@norbital-ai/fuselage/pure';
import {
	DEFAULT_COMMISSION_EXPRESSION,
	beforeCommissionPlan,
	commissionRows,
	commissionRule,
	commissionTimeline,
	commissionTotals,
	commissionVersions,
	findCommissionRuleFault,
	inCommissionGap,
	invoiceOf,
	lastDayToPay,
	receiptPortions,
	type CommissionRule
} from './+service.ts';

type SplitCase = 'single' | 'three_way' | 'overpay_refund';
type SecondStart = '2026-03-01' | '2026-04-01' | '2026-04-10';
type QueryDay = '2025-12-01' | '2026-02-15' | '2026-04-05' | '2026-05-01';

let splitCase: SplitCase = 'three_way';
let secondStart: SecondStart = '2026-04-10';
let queryDay: QueryDay = '2026-04-05';

export function setCommissionCase(sp: SplitCase, ss: SecondStart, qd: QueryDay) {
	splitCase = sp;
	secondStart = ss;
	queryDay = qd;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Split receipts conserve total earned commission down to the exact cent, never overpaying beyond gross. */
export function receiptProrationConservesCents() {
	const receipts =
		splitCase === 'single'
			? ['300.00']
			: splitCase === 'three_way'
				? ['100.00', '100.00', '100.00']
				: ['200.00', '200.00', '-100.00'];
	const portions = receiptPortions('10.00', '300.00', receipts, 2);
	let sum = DECIMAL_ZERO;
	for (const p of portions) sum = addDecimal(sum, p);
	return cmpDecimal(sum, parseDecimalUnsafe('10.00')) === 0;
}

/** Rule non-overlap, timeline gaps, plan start detection, due dates, and monthly rollups are mutually consistent. */
export function ruleTimelineGapsAndRollupsSound() {
	const r1: CommissionRule & {
		readonly id: Id<'commission_rules'>;
		readonly effective_until: PlainDate | null;
	} = {
		id: testId<'commission_rules'>('r1'),
		currency: 'CNY',
		effective_on: PlainDate.make('2026-01-01'),
		effective_until: PlainDate.make('2026-03-31'),
		active: true,
		eligibility_expression: 'true',
		amount_expression: DEFAULT_COMMISSION_EXPRESSION,
		parameters: [],
		basis_unit: 't',
		fixed_rate: '10',
		spread_pct: '0',
		paid_by: 'thirty_days'
	};
	const r2: typeof r1 = {
		...r1,
		id: testId<'commission_rules'>('r2'),
		effective_on: PlainDate.make(secondStart),
		effective_until: null,
		paid_by: 'payment_terms'
	};
	const fault = findCommissionRuleFault([r1, r2]);
	if (secondStart === '2026-03-01') {
		if (fault?.kind !== 'overlap') return false;
	} else if (fault !== null) {
		return false;
	}

	const qd = PlainDate.make(queryDay);
	const tl = commissionTimeline([r1, r2], PlainDate.make('2026-04-05'));
	const hasGapEntry = tl.some((e) => e.kind === 'gap');
	if (secondStart === '2026-04-10' && !hasGapEntry) return false;
	if (secondStart === '2026-04-01' && hasGapEntry) return false;

	const vers = commissionVersions([r1, r2], PlainDate.make('2026-05-01'));
	if (vers.length !== 2) return false;

	const before = beforeCommissionPlan({ currency: 'CNY', ordered_on: qd }, [r1, r2]);
	if (before !== (queryDay === '2025-12-01')) return false;

	const matched = commissionRule([r1, r2], { currency: 'CNY', ordered_on: qd });
	const gap = inCommissionGap([r1, r2], { currency: 'CNY', ordered_on: qd });
	if (secondStart === '2026-04-10' && queryDay === '2026-04-05') {
		if (matched !== undefined || !gap) return false;
	}

	const due30 = lastDayToPay(r1, { issued_on: PlainDate.make('2026-06-01'), due_on: null });
	if (due30 !== PlainDate.make('2026-07-01')) return false;
	if (invoiceOf('IV:100:1') !== 'IV:100') return false;

	const u1 = testId<'sys_user'>('u1');
	const o1 = testId<'orders'>('o1');
	const items = [
		{
			owner: u1,
			currency: 'CNY' as const,
			status: 'earned' as const,
			subject: 'IV:100:1',
			order: o1,
			reference: 'INV-1',
			amount: '10.00'
		}
	];
	const totals = commissionTotals(items);
	const rows = commissionRows(items, [{ id: u1, name: 'Alice' }]);
	return totals.length === 1 && rows.length === 1 && rows[0]?.amount === '10.00';
}
