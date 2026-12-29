// Direct-import formal verification of Treasury month-end reporting, cost trends, and bank comparison (`./+service.ts`).
import {
	bankSummary,
	chargesSummary,
	compareInvoice,
	costOfFundsTrend,
	monthEndExportRow,
	monthEndFrom,
	monthEndLines,
	monthEndReport,
	periodCost,
	rateByMonth,
	type FacilityRow
} from './+service.ts';

let lineRate: '4.50' | '5.50' = '4.50';
let askAmount: '200.00' | '1200.00' = '200.00';

export function setReportCase(rate: '4.50' | '5.50', amt: '200.00' | '1200.00') {
	lineRate = rate;
	askAmount = amt;
}

/**
 * Month-end balances (`total_utilised + available === credit_line`), cost-of-funds trend, period interest,
 * monthly rate matrix, charge percentages, bank ranking, and quote room checks hold with exact semantic values.
 */
export function treasuryReportsAndCostsSound() {
	const fac: FacilityRow = {
		id: 'f1',
		name: 'DBS Trade',
		status: 'active',
		limit: '1000.00',
		max_tenor_days: 90,
		day_count_basis: 'actual_360',
		interest_rounding: 'nearest_cent',
		margin_pct: '1.50',
		bank: { code: 'DBS' }
	};
	const line = {
		id: 'l1',
		status: 'active' as const,
		product: 'if' as const,
		currency: 'USD' as const,
		amount: '400.00',
		amount_usd: '400.00',
		interest_rate_pct: lineRate,
		day_count_basis: 'actual_360' as const,
		start_date: '2026-06-01',
		due_date: '2026-07-31',
		application_date: '2026-06-01',
		settlement_date: null,
		facility: 'f1',
		bank_reference: 'REF-1',
		fx_rate_to_usd: '1',
		supplier: { name: 'Acme' },
		charge_rate_pct: null,
		charges: [
			{ amount: '20.00', fx_rate_to_usd: '1', charge_type: 'swift', stage: 'drawdown' as const }
		]
	};

	const meFrom = monthEndFrom('2026-06-01', [line], [fac], []);
	const meDirect = monthEndReport(
		'2026-06-01',
		[{ ...line, supplier_name: 'Acme', rounding: 'nearest_cent', charges_usd: '20.00' }],
		[fac],
		[]
	);
	if (meFrom.figures.total_utilised !== meDirect.figures.total_utilised) return false;
	if (meFrom.figures.total_utilised !== '400.00' || meFrom.figures.available !== '600.00')
		return false;
	if (
		Math.abs(
			Number(meFrom.figures.total_utilised) +
				Number(meFrom.figures.available) -
				Number(meFrom.figures.credit_line)
		) > 1e-6
	) {
		return false;
	}
	const firstLine = meFrom.lines[0];
	if (firstLine === undefined) return false;
	const expRow = monthEndExportRow(firstLine);
	if (expRow.bank !== 'DBS' || expRow.charges_usd !== '20.00') return false;
	if (monthEndLines('2026-06-01').or.length !== 2) return false;

	const banks = new Map([['f1', 'DBS']]);
	const expectedRate4 = `${lineRate}00`;
	const expectedRateNum = Number(lineRate);

	// `costOfFundsTrend`: May 2026 has 0 live lines, June 2026 has 1 live line @ 400.00 with 100% rate coverage.
	const trend = costOfFundsTrend([line], '2026-06-15', 2);
	const mayTrend = trend[0];
	const junTrend = trend[1];
	if (
		trend.length !== 2 ||
		mayTrend?.month !== '2026-05' ||
		mayTrend?.lines !== 0 ||
		mayTrend?.outstanding !== '0.00' ||
		mayTrend?.weighted !== null ||
		junTrend?.month !== '2026-06' ||
		junTrend?.lines !== 1 ||
		junTrend?.outstanding !== '400.00' ||
		junTrend?.weighted !== expectedRateNum ||
		junTrend?.simple !== expectedRateNum ||
		junTrend?.coverage !== '100.00'
	) {
		return false;
	}

	// `periodCost` for June (30 days): 400 * rate% * 30/360 -> 1.50 at 4.50% or 1.83 at 5.50%.
	const pCost = periodCost([line], banks, '2026-06-01', '2026-06-30');
	const expectedInterest = lineRate === '4.50' ? '1.50' : '1.83';
	const pAll = pCost.find((p) => p.bank === 'all');
	const pDbs = pCost.find((p) => p.bank === 'DBS');
	if (
		pCost.length !== 2 ||
		pAll?.lines !== 1 ||
		pAll?.rate !== expectedRate4 ||
		pAll?.average_balance !== '400.00' ||
		pAll?.interest !== expectedInterest ||
		pDbs?.interest !== expectedInterest ||
		pDbs?.rate !== expectedRate4
	) {
		return false;
	}

	// `rateByMonth`: May cell is null; June cell equals `expectedRate4` for both `'DBS'` and `'all'`.
	const rByMonth = rateByMonth([line], banks, '2026-06-15', 2);
	const rDbs = rByMonth.find((r) => r.bank === 'DBS');
	const rAll = rByMonth.find((r) => r.bank === 'all');
	if (rByMonth.length !== 2 || rDbs === undefined || rAll === undefined) return false;
	const rDbsMap = new Map<string, unknown>(Object.entries(rDbs));
	const rAllMap = new Map<string, unknown>(Object.entries(rAll));
	if (
		rDbsMap.get('2026-05') !== null ||
		rDbsMap.get('2026-06') !== expectedRate4 ||
		rAllMap.get('2026-05') !== null ||
		rAllMap.get('2026-06') !== expectedRate4
	) {
		return false;
	}

	// `chargesSummary`: 20 / 400 = 5.0000% of amount over 60d tenor -> 30.0000% per annum.
	const cSum = chargesSummary([line], banks, [], [], '2026-06-15');
	const cDbs = cSum.find((c) => c.bank === 'DBS');
	const cAll = cSum.find((c) => c.bank === 'all');
	if (
		cSum.length !== 2 ||
		cDbs?.lines !== 1 ||
		cDbs?.financed !== '400.00' ||
		cDbs?.recorded !== '20.00' ||
		cDbs?.estimated !== '0.00' ||
		cDbs?.charges !== '20.00' ||
		cDbs?.per_line !== '20.00' ||
		cDbs?.by_type.swift !== '20.00' ||
		cDbs?.pct_of_amount !== '5.0000' ||
		cDbs?.average_tenor_days !== '60' ||
		cDbs?.pct_per_annum !== '30.0000' ||
		cAll?.charges !== '20.00'
	) {
		return false;
	}

	// `bankSummary`: combines rate + 30.0000% charges_pa into exact `all_in_pct` and rank 1.
	const bSum = bankSummary([fac], [line], '2026-06-15', cSum);
	const b0 = bSum[0];
	const expectedAllIn = lineRate === '4.50' ? '34.5000' : '35.5000';
	if (
		bSum.length !== 1 ||
		b0?.facility !== 'f1' ||
		b0?.bank !== 'DBS' ||
		b0?.latest_rate !== lineRate ||
		b0?.recent_rate !== expectedRate4 ||
		b0?.spread_bps !== 0 ||
		b0?.book_rate !== expectedRate4 ||
		b0?.available !== '600.00' ||
		b0?.charges_pct !== '5.0000' ||
		b0?.charges_pa !== '30.0000' ||
		b0?.all_in_pct !== expectedAllIn ||
		b0?.rank !== 1
	) {
		return false;
	}

	const quotes = compareInvoice(
		{
			amount: askAmount,
			tenor: 30,
			product: 'if',
			eligible: new Set(['DBS']),
			supplier: null,
			as_of: '2026-06-15'
		},
		[fac],
		[{ ...line, supplier: null }],
		[],
		[],
		[]
	);
	const q0 = quotes[0];
	if (q0 === undefined) return false;
	if (askAmount === '1200.00' && (q0.ok || !q0.notes.includes('room'))) return false;
	if (askAmount === '200.00' && !q0.ok) return false;
	return true;
}
