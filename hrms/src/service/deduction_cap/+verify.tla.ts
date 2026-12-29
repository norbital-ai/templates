// Direct-import formal verification of the statutory monthly deduction cap (`capReading`, `firstBreach`,
// `parseDeductionCap`, `breachValues`, `adhocDeducts`, `monthOf`).
import {
	adhocDeducts,
	breachValues,
	capReading,
	firstBreach,
	monthOf,
	parseDeductionCap,
	type AgreedTerms,
	type DatedDeduction,
	type DeductionCap,
	type ProposedDeduction,
	type StintEnd
} from './+service.ts';

type RateKind = 'MONTHLY' | 'DAILY' | 'CLEARED';
type FinalPayRule = 'exempt' | 'capped';
type DeductionCode = 'LOAN' | 'HOUSING' | 'EPF';
type ProposedAmount = 400 | 600 | 800;

let rateKind: RateKind = 'MONTHLY';
let finalPayRule: FinalPayRule = 'exempt';
let isFinalMonth = false;
let code: DeductionCode = 'LOAN';
let proposedAmount: ProposedAmount = 400;

export function setCapScenario(
	nextRate: RateKind,
	nextFinalPay: FinalPayRule,
	finalMonth: boolean
) {
	rateKind = nextRate;
	finalPayRule = nextFinalPay;
	isFinalMonth = finalMonth;
}

export function setDeductionScenario(nextCode: DeductionCode, nextAmount: ProposedAmount) {
	code = nextCode;
	proposedAmount = nextAmount;
}

/** `parseDeductionCap` accepts valid caps and rejects out-of-range shares; `adhocDeducts` matches DEDUCT direction only. */
export function capParsingAndAdhocDirectionSound() {
	const raw = {
		share: 0.5,
		exempt_codes: ['EPF'],
		raised: { share: 0.75, codes: ['HOUSING'] },
		final_pay: finalPayRule
	};
	const parsed = parseDeductionCap(raw);
	if (parsed === undefined || parsed.share !== 0.5 || parsed.final_pay !== finalPayRule)
		return false;
	if (parseDeductionCap({ share: 1.5, exempt_codes: [] }) !== undefined) return false;
	if (parseDeductionCap({ share: -0.1, exempt_codes: [] }) !== undefined) return false;

	const law = {
		rows: {
			adhoc_catalog: [
				{ code: 'LOAN', direction: 'DEDUCT' },
				{ code: 'BONUS', direction: 'ADD' }
			]
		}
	};
	return (
		adhocDeducts(law, 'LOAN') && !adhocDeducts(law, 'BONUS') && monthOf('2026-03-15') === '2026-03'
	);
}

/**
 * Exact BigInt decimal cap reading: exempt codes never count, housing loan raises cap to 75%,
 * non-monthly and exempt final-pay months bypass entry-time cap blocking, and breaches report exact totals.
 */
export function deductionCapEnforcementSound() {
	const cap: DeductionCap = {
		share: 0.5,
		exempt_codes: ['EPF'],
		raised: { share: 0.75, codes: ['HOUSING'] },
		final_pay: finalPayRule
	};
	const wages = 1000;
	const reading = capReading(cap, wages, [
		{ code: 'EPF', amount: 300 },
		{ code, amount: proposedAmount }
	]);

	// Exempt code EPF must contribute 0; HOUSING raises share from 0.50 to 0.75
	const expectedShare = code === 'HOUSING' ? 0.75 : 0.5;
	const expectedLimit = expectedShare * wages;
	const expectedTotal = code === 'EPF' ? 0 : proposedAmount;
	if (reading.share !== expectedShare) return false;
	if (reading.limit !== expectedLimit) return false;
	if (reading.total !== expectedTotal) return false;
	if (reading.over !== expectedTotal > expectedLimit) return false;

	const terms: readonly AgreedTerms[] =
		rateKind === 'CLEARED'
			? [
					{
						employment_id: 'e1',
						effective_from: '2026-01-01',
						rate: { unit: 'MONTHLY', amount: wages }
					},
					{ employment_id: 'e1', effective_from: '2026-03-01', clears: ['rate'] }
				]
			: [
					{
						employment_id: 'e1',
						effective_from: '2026-01-01',
						rate: { unit: rateKind, amount: wages }
					}
				];
	const proposed: readonly ProposedDeduction[] = [
		{
			index: 0,
			cap,
			input: { employment_id: 'e1', on: '2026-03-15', code, amount: proposedAmount }
		}
	];
	const stored: readonly DatedDeduction[] = [
		{ employment_id: 'e1', on: '2026-03-05', code: 'EPF', amount: 300 }
	];
	const ends: readonly StintEnd[] = [
		{ employment_id: 'e1', to: isFinalMonth ? '2026-03-20' : null }
	];

	const breach = firstBreach(proposed, terms, stored, ends);
	const shouldCheck = rateKind === 'MONTHLY' && !(isFinalMonth && finalPayRule === 'exempt');
	const expectedBreach = shouldCheck && expectedTotal > expectedLimit;

	if (expectedBreach) {
		if (breach === undefined) return false;
		const formatted = breachValues(breach);
		return (
			formatted.month === '2026-03' &&
			formatted.total === expectedTotal.toFixed(2) &&
			formatted.limit === expectedLimit.toFixed(2) &&
			formatted.percent === String(expectedShare * 100)
		);
	}
	return breach === undefined;
}
