// Direct-import formal verification of Treasury FX deal valuation, scenarios, scheduling, odds, and watch signals (`./+service.ts`).
import { addDays } from '../calculations/+service.ts';
import {
	businessDays,
	dealFrom,
	dealView,
	fixingBaseUsd,
	fxState,
	gainIn,
	gainUsd,
	odds,
	pairHistory,
	play,
	pointsToWeigh,
	refKey,
	remainingNotionalUsd,
	scenarios,
	schedule,
	toFxDealRow,
	watch,
	workOut
} from './+service.ts';

type SpotCase = '1.10' | '1.15' | '1.25';
type FreqCase = 'weekly' | 'monthly';

let spotCase: SpotCase = '1.15';
let freq: FreqCase = 'monthly';

export function setSpot(spot: SpotCase) {
	spotCase = spot;
}

export function setFreq(nextFreq: FreqCase) {
	freq = nextFreq;
}

const DEAL = toFxDealRow({
	id: 'fx1',
	status: 'live',
	structure: 'trf',
	pair: 'EURUSD',
	side: 'sell',
	notional_currency: 'EUR',
	notional: '100000.00',
	leveraged_notional: '200000.00',
	strike: '1.20',
	knock_out: '1.12',
	knock_out_type: 'continuous',
	target: '0.20',
	target_rule: 'prorata',
	fixings: [
		{ id: 'f1', fixing_date: '2026-06-15', firm: true },
		{ id: 'f2', fixing_date: '2026-07-15', firm: true }
	]
});

const HISTORY_45: readonly [string, number][] = Array.from({ length: 45 }, (_, i) => [
	addDays('2026-04-01', i),
	1.18 + (i % 5) * 0.005
]);

/**
 * Across knock-out (`1.10`), ITM (`1.15`), and OTM/leveraged (`1.25`) spots, `play` payoffs & KO states,
 * `watch` alerts, `scenarios` monotonicity, and USD/SGD `gainIn` conversions remain exact and deterministic.
 */
export function fxAnalyticsContractsHold() {
	const today = '2026-06-01';
	const rates = [
		{ currency: 'EUR', rate_date: '2026-06-01', usd_per_unit: spotCase },
		{ currency: 'SGD', rate_date: '2026-06-01', usd_per_unit: '0.75' }
	];
	const hist = pairHistory('EURUSD', rates);
	if (hist.length !== 1 || Math.abs((hist[0]?.[1] ?? 0) - Number(spotCase)) > 1e-9) return false;

	const deal = DEAL;

	const view = dealView(deal, rates, today);
	if (view.state !== fxState('live', workOut(deal, deal.fixings), deal, deal.fixings, today)) {
		return false;
	}
	const f0 = deal.fixings[0];
	if (f0 === undefined) return false;
	const baseUsd = fixingBaseUsd(deal, f0, today, rates);
	const remUsd = remainingNotionalUsd(deal, view.open, today, rates);
	if (baseUsd === null || remUsd === null || Math.abs(remUsd - 2 * baseUsd) > 1e-6) return false;

	// USD and non-USD (`SGD` at 0.75 USD/SGD -> 600 USD = 800 SGD) gain conversions, plus missing-rate null.
	if (gainUsd('EURUSD', '600', today, rates) !== '600') return false;
	if (gainIn('EURUSD', '600', today, rates, 'USD') !== '600') return false;
	if (gainIn('EURUSD', '600', today, rates, 'SGD') !== '800') return false;
	if (gainIn('EURUSD', '600', today, rates, 'JPY') !== null) return false;

	const spotNum = Number(spotCase);
	const played = play(deal, view.open, () => spotNum, '0', 1);
	if (played.of !== 2 || played.unknown) return false;

	const watches = watch(deal, view, today);
	const watchKeys = new Set(watches.map((w) => w.key));

	if (spotCase === '1.10') {
		// Spot <= 1.12 triggers continuous knock-out on first fixing with zero USD payoff and `fx.watch.past_ko`.
		if (!played.knocked_out || !played.ended_early || played.settled !== 0 || played.usd !== 0) {
			return false;
		}
		if (!watchKeys.has('fx.watch.past_ko') || watchKeys.has('fx.watch.out')) return false;
	} else if (spotCase === '1.15') {
		// Sell EUR @ 1.20 vs spot 1.15 -> ITM (+0.05 * 100k * 2 = +10,000 USD), within 3% of KO 1.12 (`fx.watch.ko`).
		if (
			played.knocked_out ||
			played.ended_early ||
			played.settled !== 2 ||
			played.usd === null ||
			Math.abs(played.usd - 10000) > 1e-4
		) {
			return false;
		}
		if (view.position?.money !== 'in') return false;
		if (
			!watchKeys.has('fx.watch.ko') ||
			watchKeys.has('fx.watch.past_ko') ||
			watchKeys.has('fx.watch.out')
		) {
			return false;
		}
	} else {
		// Sell EUR @ 1.20 vs spot 1.25 -> OTM leveraged (-0.05 * 200k * 2 = -20,000 USD) and `fx.watch.out`.
		if (
			played.knocked_out ||
			played.ended_early ||
			played.settled !== 2 ||
			played.usd === null ||
			Math.abs(played.usd - -20000) > 1e-4
		) {
			return false;
		}
		if (view.position?.money !== 'out') return false;
		if (
			!watchKeys.has('fx.watch.out') ||
			watchKeys.has('fx.watch.past_ko') ||
			watchKeys.has('fx.watch.ko')
		) {
			return false;
		}
	}

	// Scenarios are strictly ascending in rate, KO at or below 1.12, and non-increasing in USD above KO for sell-side.
	const scens = scenarios(deal, view.open, spotNum, '0', 1);
	if (scens.length < 7) return false;
	let prevNonKoUsd: number | null = null;
	for (let i = 0; i < scens.length; i += 1) {
		const curr = scens[i];
		const prev = i > 0 ? scens[i - 1] : undefined;
		if (curr === undefined) return false;
		if (prev !== undefined && prev.rate >= curr.rate) return false;
		if (curr.rate <= 1.12) {
			if (!curr.knocked_out || curr.usd !== 0) return false;
		} else {
			if (curr.knocked_out || curr.usd === null) return false;
			if (curr.rate < 1.2 && curr.usd <= 0) return false;
			if (curr.rate > 1.2 && curr.usd >= 0) return false;
			if (prevNonKoUsd !== null && curr.usd > prevNonKoUsd + 1e-6) return false;
			prevNonKoUsd = curr.usd;
		}
	}

	const sched = schedule(freq, today, null, null, 3);
	if (sched.length !== 3) return false;
	if (freq === 'weekly' && sched[0] !== '2026-06-08') return false;
	if (freq === 'monthly' && sched[0] !== '2026-07-01') return false;
	if (businessDays('2026-06-01', '2026-06-08').length !== 5) return false;

	const sim = odds(deal, view.open, HISTORY_45, spotNum, today, '0', 1, 'seed', {
		paths: 8,
		windows: ['calm']
	});
	if (!sim.ok || sim.odds.length !== 1) return false;

	const pts = pointsToWeigh(deal, view.open, spotNum, sim.odds, remUsd, today);
	const parsed = dealFrom({ pair: 'eur/usd', structure: 'fwd', bank_reference: 'FX-01' });
	return (
		pts.some((p) => p.key === 'fx.point.leverage' && p.warn) &&
		parsed.pair === 'EURUSD' &&
		refKey('fx-01') === 'FX01'
	);
}
