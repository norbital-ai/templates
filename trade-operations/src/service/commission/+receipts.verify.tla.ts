// Direct-import formal verification of `./+service.ts` (`computeBasisQuantity`, `computeCommissionSpread`, `commissionExpressionLengthFault`, `commissionLines`, `settledLines`, `commissionReceipts`, `matchedPaymentsWhere`, `sellersOf`, `orderFloorScope`).
import { PlainDate, cmpDecimal, parseDecimalUnsafe, type Id } from '@norbital-ai/fuselage/pure';
import {
	DEFAULT_COMMISSION_EXPRESSION,
	commissionExpressionLengthFault,
	commissionLines,
	commissionReceipts,
	computeBasisQuantity,
	computeCommissionSpread,
	matchedPaymentsWhere,
	orderFloorScope,
	sellersOf,
	settledLines,
	type CommissionEvaluator,
	type CommissionRule
} from './+service.ts';

type EvalScenario = 'earned' | 'paid_late' | 'unmatched_alloc' | 'owner_unverified';

const PERIOD = PlainDate.unsafe('2026-06-01');
const ORDER_DAY = PlainDate.unsafe('2026-06-05');
const DUE_DAY = PlainDate.unsafe('2026-06-20');
const LATE_DAY = PlainDate.unsafe('2026-06-25');

let scenario: EvalScenario = 'earned';
let negativeRefund = false;

export function setReceiptsCase(s: EvalScenario, refund: boolean) {
	scenario = s;
	negativeRefund = refund;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

const pureEvaluator: CommissionEvaluator = (_elig, _amt, facts) => {
	const basis = computeBasisQuantity(facts.quantity, facts.factor);
	const spread = computeCommissionSpread(
		facts.net,
		facts.quantity,
		facts.floor_net,
		facts.factor,
		18
	);
	if (basis === null || spread === null) {
		return { ok: false, phase: 'amount_eval', error: 'missing basis or spread' };
	}
	return { ok: true, eligible: true, amount: parseDecimalUnsafe('50.00') };
};

/** Commission spread math, allocation reconciliation, seller resolution, late-payment ineligibility, and refund negation hold. */
export function commissionReceiptsAndExpressionMathSound() {
	if (commissionExpressionLengthFault('   ') === null) return false;
	if (commissionExpressionLengthFault('true') !== null) return false;

	const basis = computeBasisQuantity('2000', '0.001');
	if (basis === null || cmpDecimal(basis, parseDecimalUnsafe('2')) !== 0) return false;
	const spread = computeCommissionSpread('22000', '2000', '10', '0.001', 8);
	// (22000 / 2000 - 10) / 0.001 = 1000 per tonne.
	if (spread === null || cmpDecimal(spread, parseDecimalUnsafe('1000')) !== 0) return false;

	const u1 = testId<'sys_user'>('u1');
	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const p1 = testId<'products'>('p1');
	const w1 = testId<'warehouses'>('w1');
	const inv1 = testId<'transactions'>('inv1');
	const pay1 = testId<'source_payments'>('pay1');
	const tl1 = testId<'trade_lines'>('tl1');

	const matchedWhere = matchedPaymentsWhere(PERIOD);
	if (matchedWhere.settled_on.gte !== PERIOD) return false;

	const sellers = sellersOf([
		{
			id: testId<'user_profiles'>('up1'),
			revision: 1,
			kingdee_employee_id: 'EMP1',
			user_id: { id: u1, revision: 1, active: true }
		}
	]);
	if (sellers.get('EMP1') !== u1) return false;

	const rule: CommissionRule = {
		currency: 'CNY',
		effective_on: PlainDate.unsafe('2026-01-01'),
		effective_until: null,
		active: true,
		eligibility_expression: 'true',
		amount_expression: DEFAULT_COMMISSION_EXPRESSION,
		parameters: [],
		basis_unit: 't',
		fixed_rate: '10',
		spread_pct: '0',
		paid_by: 'payment_terms'
	};
	const order = {
		id: o1,
		number: 'SO-1',
		direction: 'sales' as const,
		linked: true,
		owner: u1,
		warehouse: w1,
		currency: 'CNY' as const,
		ordered_on: ORDER_DAY,
		kingdee: {
			fid: '10',
			reference: 'SO-1',
			exchange_rate: '1',
			version: '1',
			status: 'issued' as const,
			closed: false,
			owner_verified: true
		},
		party: { external_code: 'C1' },
		lines: [
			{
				id: l1,
				product: p1,
				product_code: 'P1',
				product_name: 'Resin A',
				unit: 'kg',
				quantity: '2000',
				net: '22000.00',
				floor_net: '10.00'
			}
		]
	};
	const book = {
		rules: [rule],
		warehouses: [{ id: w1, group_code: 'EAST' }],
		floors: [
			{
				product: p1,
				currency: 'CNY' as const,
				group_code: 'EAST',
				effective_on: PlainDate.unsafe('2026-01-01'),
				unit: 't',
				floor_net: '10000.00'
			}
		]
	};

	const floorScope = orderFloorScope([order], book.warehouses);
	if (!floorScope || floorScope.latest !== ORDER_DAY || floorScope.groups[0] !== 'EAST')
		return false;

	const directLines = commissionLines(order, book, pureEvaluator);
	if (directLines.length !== 1 || directLines[0]?.reason !== 'resolved') return false;

	const fact = {
		id: tl1,
		order: o1,
		order_line: l1,
		external_code: 'IV:10:1',
		reference: 'INV-1',
		dated_on: ORDER_DAY,
		unit: 'kg',
		quantity: negativeRefund ? '-2000' : '2000',
		currency: 'CNY' as const,
		net: negativeRefund ? '-22000.00' : '22000.00',
		tax: negativeRefund ? '-2860.00' : '2860.00'
	};
	const invoice = {
		id: inv1,
		order: o1,
		erp_id: 'IV:10',
		reference: 'INV-1',
		currency: 'CNY' as const,
		employee: scenario === 'owner_unverified' ? null : 'EMP1',
		due_on: DUE_DAY
	};
	const gross = negativeRefund ? '-24860.00' : '24860.00';
	const payment = {
		id: pay1,
		order: o1,
		invoice: inv1,
		kind: negativeRefund ? ('refund' as const) : ('receipt' as const),
		reference: 'REC-1',
		amount: scenario === 'unmatched_alloc' ? '1.00' : gross,
		settled_on: ORDER_DAY,
		received_on: scenario === 'paid_late' && !negativeRefund ? LATE_DAY : ORDER_DAY,
		active: true,
		allocations: [{ line: 'IV:10:1', gross, amount: gross }]
	};

	const reconciled = settledLines(invoice, 'IV:10', payment, new Map([[`${o1}:IV:10:1`, fact]]));
	if ((reconciled === null) !== (scenario === 'unmatched_alloc')) return false;

	const receipts = commissionReceipts(
		{
			invoices: [invoice],
			payments: [payment],
			facts: [fact],
			orders: [order],
			sellers,
			book
		},
		pureEvaluator
	);
	if (receipts.length !== 1) return false;
	const rec = receipts[0];
	if (!rec) return false;
	if (scenario === 'unmatched_alloc') return rec.reason === 'receipt_unmatched';
	if (scenario === 'paid_late' && !negativeRefund) return rec.reason === 'paid_late';
	if (scenario === 'owner_unverified') return rec.reason === 'owner_unverified';
	return rec.status === 'earned' && rec.amount === (negativeRefund ? '-50.00' : '50.00');
}
