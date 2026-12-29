// Direct-import formal verification of production Treasury `src/service/calculations/+service.ts`
// (FX anchor lookup, day-count interest rounding, percent-fee minimum floor, calendar dates, decimals, and FX state).
import {
	accruedDays,
	addDays,
	addMonths,
	daysBetween,
	decimal,
	feeAmountKernel,
	formatMoney,
	fxStateKernel,
	interest,
	money,
	monthEnd,
	monthStart,
	ratio,
	sum,
	tenorDays,
	text,
	usdOn,
	type DayBasis,
	type FxRateRow
} from './+service.ts';

let basis: DayBasis = 'actual_360';
let asOfDay: '2026-06-05' | '2026-06-15' = '2026-06-15';
let fxStatus: 'proposal' | 'draft' | 'live' = 'live';
let fxWorkedEnded = false;

export function configureRatesAndFx(
	nextBasis: DayBasis,
	nextAsOf: '2026-06-05' | '2026-06-15',
	nextFx: 'proposal' | 'draft' | 'live',
	ended: boolean
) {
	basis = nextBasis;
	asOfDay = nextAsOf;
	fxStatus = nextFx;
	fxWorkedEnded = ended;
}

/** Interest rounding (`down_to_cent <= nearest_cent`), FX lookup, fee floor, calendar dates, and FX state hold. */
export function interestFeeAndCalendarLawsHold() {
	const rates: readonly FxRateRow[] = [
		{ currency: 'EUR', rate_date: '2026-06-01', usd_per_unit: '1.10' },
		{ currency: 'EUR', rate_date: '2026-06-10', usd_per_unit: '1.12' }
	];
	const expectedEur = asOfDay === '2026-06-05' ? '1.10' : '1.12';
	if (usdOn('USD', asOfDay, rates) !== '1' || usdOn('EUR', asOfDay, rates) !== expectedEur) {
		return false;
	}
	const days = accruedDays('2026-06-01', '2026-06-30', asOfDay);
	if (days < 0 || days > 29) return false;
	if (tenorDays('2026-06-01', '2026-06-30') !== 29) return false;
	if (daysBetween('2026-06-01', addDays('2026-06-01', 10)) !== 10) return false;
	if (monthStart(asOfDay) !== '2026-06-01' || monthEnd(asOfDay) !== '2026-06-30') return false;
	if (addMonths(asOfDay, 1) !== '2026-07-01') return false;

	const near = interest('10000.00', '5.25', days, basis, 'nearest_cent');
	const down = interest('10000.00', '5.25', days, basis, 'down_to_cent');
	if (near === null || down === null || Number(down) > Number(near) || Number(down) < 0) {
		return false;
	}
	const total = sum([decimal(near), decimal(down)]);
	const half = ratio(total, decimal(2));
	if (
		half === null ||
		formatMoney(money(half, 'nearest_cent')) !== text(money(half, 'nearest_cent'))
	) {
		return false;
	}

	const fee = feeAmountKernel(
		{
			facility: 'f1',
			fee_type: 'commission',
			product: 'lc',
			stage: 'drawdown',
			currency: 'USD',
			include_in_estimates: true,
			method: 'percent',
			rate_pct: '0.1',
			minimum_amount: '50.00',
			minimum_currency: 'USD'
		},
		'1000.00',
		asOfDay,
		rates
	);
	if (fee !== '50.00') return false;

	const st = fxStateKernel(
		fxStatus,
		{ ended: fxWorkedEnded },
		{ ended_on: null },
		[{ fixing_date: '2026-06-10' }],
		asOfDay
	);
	if (fxStatus !== 'live') return st === fxStatus;
	if (fxWorkedEnded) return st === 'terminated';
	return st === (asOfDay === '2026-06-15' ? 'ended' : 'live');
}
