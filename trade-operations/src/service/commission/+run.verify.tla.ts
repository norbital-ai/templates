// Direct-import formal verification of `./+service.ts` run settlement (`sameLines`, `monthLines`, `correctionLines`, `settled`, `validateCommissionRuleBatch`).
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id
} from '@norbital-ai/fuselage/pure';
import {
	correctionLines,
	monthLines,
	sameLines,
	settled,
	validateCommissionRuleBatch,
	type CommissionLine
} from './+service.ts';

type BalanceMode = 'positive' | 'negative_active' | 'negative_left';
type CorrMode = 'none' | 'clawback' | 'unresolved_blocks';

const PERIOD = PlainDate.unsafe('2026-06-01');

let balanceMode: BalanceMode = 'positive';
let corrMode: CorrMode = 'clawback';

export function setRunCase(b: BalanceMode, c: CorrMode) {
	balanceMode = b;
	corrMode = c;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Statement settlement never pays negative, splits deficit strictly into carried_out (active) or to_recover (left), and correctionLines computes exact net delta while blocking unresolved subjects. */
export function runReconciliationAndSettlementSound() {
	const u1 = testId<'sys_user'>('u1');
	const o1 = testId<'orders'>('o1');
	const ov1 = testId<'commission_overrides'>('ov1');

	const active = balanceMode !== 'negative_left';
	const earned = balanceMode === 'positive' ? '100.00' : '20.00';
	const adjustments = balanceMode === 'positive' ? '0.00' : '-50.00';
	const result = settled({ currency: 'CNY', earned, adjustments, carried_in: '0.00' }, active);
	const amt = parseDecimalUnsafe(result.amount);
	const carriedOut = parseDecimalUnsafe(result.carried_out);
	const toRecover = parseDecimalUnsafe(result.to_recover);
	// Balance conservation: earned + adjustments === amount + carried_out - to_recover, and amount >= 0.
	if (cmpDecimal(amt, DECIMAL_ZERO) < 0) return false;
	const expectedNet = addDecimal(parseDecimalUnsafe(earned), parseDecimalUnsafe(adjustments));
	const reconciled = subDecimal(addDecimal(amt, carriedOut), toRecover);
	if (cmpDecimal(expectedNet, reconciled) !== 0) return false;
	if (balanceMode === 'negative_active' && result.carried_out !== '-30.00') return false;
	if (balanceMode === 'negative_left' && result.to_recover !== '30.00') return false;

	const receipt: CommissionLine = {
		owner: u1,
		currency: 'CNY',
		period: PERIOD,
		status: corrMode === 'unresolved_blocks' ? 'unresolved' : 'earned',
		reason: corrMode === 'unresolved_blocks' ? 'floor_missing' : null,
		subject: 'IV:1:1',
		order: o1,
		reference: 'INV-1',
		invoiced_on: PERIOD,
		product: 'Resin A',
		quantity: '1000',
		unit: 'kg',
		floor_net: '10.00',
		spread: '2.00000000',
		basis_unit: 't',
		receipt: 'REC-1',
		due_on: PlainDate.unsafe('2026-07-01'),
		received_on: PERIOD,
		days_to_pay: 0,
		received: '100.00',
		amount: corrMode === 'unresolved_blocks' ? null : corrMode === 'clawback' ? '60.00' : '100.00'
	};
	const overrides = [
		{ id: ov1, owner: u1, currency: 'CNY' as const, amount: '10.00', order: o1, reason: 'Bonus' }
	];
	const monthly = monthLines(PERIOD, [receipt], overrides);
	if (monthly.length !== 2) return false;
	if (
		!sameLines(
			monthly.map((m) => m.line),
			[...monthly].reverse().map((m) => m.line)
		)
	)
		return false;

	const corr = correctionLines(
		PERIOD,
		[receipt],
		[],
		[
			{
				owner: u1,
				currency: 'CNY',
				subject: 'IV:1:1',
				order: o1,
				reference: 'INV-1',
				product: 'Resin A',
				amount: '100.00'
			}
		]
	);
	if (corrMode === 'none' && corr.length !== 0) return false;
	if (corrMode === 'clawback' && (corr.length !== 1 || corr[0]?.line.amount !== '-40.00'))
		return false;
	if (
		corrMode === 'unresolved_blocks' &&
		(corr.length !== 1 || corr[0]?.line.status !== 'unresolved')
	)
		return false;

	const r1 = testId<'commission_rules'>('r1');
	const fault = validateCommissionRuleBatch(
		[],
		[
			{
				row: 0,
				rule: {
					id: r1,
					currency: 'CNY',
					effective_on: PlainDate.unsafe('2026-06-10'),
					effective_until: balanceMode === 'negative_left' ? PlainDate.unsafe('2026-06-01') : null,
					active: true
				}
			}
		]
	);
	return balanceMode === 'negative_left' ? fault?.fault.kind === 'date_order' : fault === null;
}
