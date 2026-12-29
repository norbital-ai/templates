// Direct-import formal verification of Treasury utilisation, headroom, rates, warnings, and advice checks (`./+service.ts`).
import { PlainDate } from '@norbital-ai/fuselage/pure';
import {
	adviceChecks,
	chargesUsd,
	decodeFeeRow,
	estimateCharges,
	feeAmount,
	headroom,
	lineFigures,
	lineWarnings,
	maturities,
	maturityLadder,
	openOn,
	rateDates,
	ratesRead,
	simpleRate,
	subLimitUsage,
	utilisation,
	weightedRate,
	type FacilityRow,
	type LineRow
} from './+service.ts';

let lineAmount: '500.00' | '900.00' = '500.00';
let lineStatus: 'active' | 'earmarked' = 'active';
let adviceMismatch = false;

export function setTreasuryCase(
	amt: '500.00' | '900.00',
	st: 'active' | 'earmarked',
	mismatch: boolean
) {
	lineAmount = amt;
	lineStatus = st;
	adviceMismatch = mismatch;
}

/**
 * Utilisation conservation (`used + available === limit`), headroom, sub-limit usage, fee estimates,
 * maturity buckets/ladder, FX rate queries, and both valid and mismatched bank advice checks hold.
 */
export function treasuryCoreInvariantsHold() {
	const today = PlainDate.make('2026-06-15');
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
	const line: LineRow & {
		readonly supplier: string | null;
		readonly fx_rate_to_usd: string;
		readonly lc_expiry_date: string | null;
		readonly earliest_invoice_date: string | null;
		readonly charge_rate_pct: string | null;
	} = {
		id: 'l1',
		status: lineStatus,
		product: 'if',
		currency: 'USD',
		amount: lineAmount,
		amount_usd: lineAmount,
		interest_rate_pct: '5.00',
		day_count_basis: 'actual_360',
		start_date: '2026-06-01',
		due_date: '2026-06-30',
		application_date: '2026-06-01',
		settlement_date: null,
		facility: 'f1',
		supplier: 's1',
		fx_rate_to_usd: '1',
		lc_expiry_date: null,
		earliest_invoice_date: '2026-05-01',
		charge_rate_pct: '0.10'
	};
	const peerLine: LineRow & { readonly supplier: string | null } = {
		id: 'l2',
		status: 'active',
		product: 'if',
		currency: 'USD',
		amount: '150.00',
		amount_usd: '150.00',
		interest_rate_pct: '5.00',
		day_count_basis: 'actual_360',
		start_date: '2026-06-01',
		due_date: '2026-06-30',
		application_date: '2026-06-01',
		settlement_date: null,
		facility: 'f1',
		supplier: 's1'
	};

	const util = utilisation([fac], [line]);
	if (Math.abs(Number(util.total.used) + Number(util.total.available) - 1000) > 1e-6) return false;
	if (lineStatus === 'active' && lineAmount === '900.00' && !util.total.high) return false;
	if (lineStatus === 'earmarked' && util.total.high) return false;

	const expectedUsed = lineStatus === 'active' ? lineAmount : '0.00';
	const expectedEarmarked = lineStatus === 'earmarked' ? lineAmount : '0.00';
	const expectedAvail = lineAmount === '500.00' ? '500.00' : '100.00';
	const hr = headroom([fac], [line]);
	if (
		hr.length !== 1 ||
		hr[0]?.facility !== 'f1' ||
		hr[0]?.limit !== '1000.00' ||
		hr[0]?.used !== expectedUsed ||
		hr[0]?.earmarked !== expectedEarmarked ||
		hr[0]?.available !== expectedAvail
	) {
		return false;
	}
	const hrExcept = headroom([fac], [line], 'l1');
	if (
		hrExcept[0]?.used !== '0.00' ||
		hrExcept[0]?.earmarked !== '0.00' ||
		hrExcept[0]?.available !== '1000.00'
	) {
		return false;
	}

	const open = openOn([line], { as_of: today, today });
	if (open.length !== (lineStatus === 'active' ? 1 : 0)) return false;

	const figs = lineFigures(line, fac);
	if (figs.tenor_days !== 29) return false;
	if (weightedRate([line]) !== simpleRate([line])) return false;

	// `subLimitUsage` excludes `line.id` itself and sums active matching peer lines (`l2` = 150.00).
	const subs = subLimitUsage(
		line,
		[{ facility: 'f1', name: 'IF Cap', product: 'if', supplier: 's1', limit: '800.00' }],
		[line, peerLine]
	);
	if (
		subs.length !== 1 ||
		subs[0]?.name !== 'IF Cap' ||
		subs[0]?.limit !== '800.00' ||
		subs[0]?.used !== '150.00'
	) {
		return false;
	}

	const fee = decodeFeeRow({
		facility: 'f1',
		fee_type: 'swift',
		product: null,
		stage: 'drawdown',
		currency: 'USD',
		include_in_estimates: true,
		method: 'flat',
		rate_pct: null,
		amount: '25.00',
		minimum_amount: null,
		minimum_currency: 'USD'
	});
	if (fee === null || feeAmount(fee, lineAmount, today, []) !== '25.00') return false;
	const est = estimateCharges(line, [fee], [], [], today);
	const expectedComm = lineAmount === '500.00' ? '0.50' : '0.90';
	if (
		est.length !== 2 ||
		est[0]?.stage !== 'drawdown' ||
		est[0]?.charge_type !== 'swift' ||
		est[0]?.amount !== '25.00' ||
		est[1]?.stage !== 'drawdown' ||
		est[1]?.charge_type !== 'commission' ||
		est[1]?.amount !== expectedComm
	) {
		return false;
	}
	if (estimateCharges(line, [fee], ['drawdown'], [], today).length !== 0) return false;
	if (chargesUsd([{ amount: '25.00', fx_rate_to_usd: '1' }]) !== '25.00') return false;

	// `due_date = 2026-06-30` is 15 days after `2026-06-15` -> falls in `d30` bucket and `2026-06` ladder slot when active.
	const mats = maturities([line], today, today);
	const d30 = mats.find((m) => m.key === 'd30');
	const past = mats.find((m) => m.key === 'past');
	if (
		mats.length !== 4 ||
		past?.count !== 0 ||
		d30?.count !== (lineStatus === 'active' ? 1 : 0) ||
		d30?.amount !== expectedUsed
	) {
		return false;
	}

	const ladder = maturityLadder([line], today, 3, today);
	if (
		ladder.length !== 3 ||
		ladder[0]?.month !== '2026-06' ||
		ladder[0]?.count !== (lineStatus === 'active' ? 1 : 0) ||
		ladder[0]?.amount !== expectedUsed ||
		ladder[1]?.month !== '2026-07' ||
		ladder[1]?.count !== 0 ||
		ladder[2]?.month !== '2026-08' ||
		ladder[2]?.count !== 0
	) {
		return false;
	}

	const rd = rateDates(today);
	const rr = ratesRead([{ key: { currency: 'EUR' }, max: { rate_date: today } }], {
		day: today,
		currencies: ['SGD']
	});
	if (
		rd.where.rate_date.lte !== today ||
		ratesRead([]) !== null ||
		rr === null ||
		rr.limit !== 10000 ||
		rr.where.or.length !== 2
	) {
		return false;
	}

	const warns = lineWarnings(line, {
		facility: fac,
		offered: ['if'],
		lines: [line],
		eligible_banks: ['DBS'],
		sub_limits: subs,
		today
	});
	// 150 (peer) + 500 = 650 <= 800 (no over_cap); 150 + 900 = 1050 > 800 (over_cap).
	if (lineAmount === '900.00' && !warns.some((w) => w.key === 'warning.over_cap')) return false;
	if (lineAmount === '500.00' && warns.some((w) => w.key === 'warning.over_cap')) return false;

	const expectedTotal = (Number(lineAmount) + Number(figs.interest_to_maturity ?? '0')).toFixed(2);
	const checks = adviceChecks(
		{
			doc_type: 'settlement_advice',
			principal: lineAmount,
			interest_rate_pct: '5.00',
			interest_amount: adviceMismatch ? '99.99' : figs.interest_to_maturity,
			interest_days: adviceMismatch ? 31 : 29,
			start_date: '2026-06-01',
			due_date: '2026-06-30',
			total_debited: adviceMismatch ? '9999.00' : expectedTotal,
			charges: []
		},
		'actual_360',
		'nearest_cent'
	);
	if (checks.length !== 3) return false;
	if (!adviceMismatch) return checks.every((c) => c.ok);
	const daysCheck = checks.find((c) => c.key === 'check.days');
	const intCheck = checks.find((c) => c.key === 'check.interest');
	const totCheck = checks.find((c) => c.key === 'check.total');
	return daysCheck?.ok === false && intCheck?.ok === false && totCheck?.ok === false;
}
