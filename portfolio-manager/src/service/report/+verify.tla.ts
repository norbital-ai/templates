// Direct-import formal verification of Portfolio Manager `src/service/report/+service.ts`.
// Proves per-holding citation isolation (cross-holding indices are undefined/dropped), P&L history
// deduplication and bounded retention, market deduplication, FX pair filtering/ordering, and prompt generation.
import { PlainDate } from '@norbital-ai/fuselage/pure';
import { computeMetrics, dec } from '../book/+service.ts';
import { QUOTE_SOURCE, type Quote } from '../market/+service.ts';
import {
	buildDataLine,
	buildFxUsed,
	buildLeadPrompt,
	buildPositionReportEntry,
	buildPositionsPrompt,
	dedupeMarkets,
	fixedOrNull,
	formatTotalsLine,
	marketRowOf,
	nextPnlHistory,
	signalsOfQuote,
	tradingSummary,
	type AnalysedPosition
} from './+service.ts';

type CiteMode = 'own' | 'cross' | 'missing';
type HistoryDay = 1 | 2 | 3;

let citeMode: CiteMode = 'own';
let dayStep: HistoryDay = 1;
let hasRates = true;
let hasQuotes = true;

export function setReportScenario(c: CiteMode, d: HistoryDay, r: boolean, q: boolean) {
	citeMode = c;
	dayStep = d;
	hasRates = r;
	hasQuotes = q;
}

const SAMPLE_QUOTE: Quote = {
	price: 150.25,
	observedAt: null,
	currency: 'USD',
	change_pct: 1.5,
	volume_ratio: 1.4,
	change_1w_pct: 2.0,
	change_1m_pct: 5.5,
	year: { change_1y_pct: 18.2, from_high_pct: -3.1 },
	trend: 'up',
	flow: { money_flow: 0.25, pressure: 'buying' },
	rsi: 61.5,
	volatility_pct: 22.1
};

/** Citation isolation, history cap/dedupe, FX filtering, and report formatting invariants hold. */
export function reportServiceContractsHold() {
	if (fixedOrNull(null) !== null || fixedOrNull(1.235) !== '1.24') return false;
	const sig = signalsOfQuote(SAMPLE_QUOTE);
	if (sig.trend !== 'up' || sig.pressure !== 'buying' || sig.rsi !== '61.50') return false;
	if (!tradingSummary(SAMPLE_QUOTE).includes('RSI(14) 61.5')) return false;

	const m1 = marketRowOf('aapl', 'Apple', SAMPLE_QUOTE);
	const m2 = marketRowOf('AAPL', 'Apple Dup', SAMPLE_QUOTE);
	const deduped = dedupeMarkets([m1, m2]);
	if (deduped.length !== 1 || deduped[0]?.level !== '150.25') return false;

	const idA = 'hold_a';
	const idB = 'hold_b';
	const posA: AnalysedPosition = {
		id: idA,
		instrument: 'Acme',
		symbol: 'ACME',
		asset_class: 'equity',
		currency: 'USD',
		research_direction: 'Margins',
		quote: hasQuotes ? SAMPLE_QUOTE : null,
		live_change_pct: '1.50',
		value: dec('1000.00'),
		cost: dec('800.00'),
		pnl: dec('200.00'),
		pnl_pct: dec('25.00'),
		pages: [{ label: 'Acme Beat', url: 'https://reuters.com/acme', text: 'Strong quarter.' }]
	};
	const posB: AnalysedPosition = {
		id: idB,
		instrument: 'Beta',
		symbol: 'BETA',
		asset_class: 'equity',
		currency: 'SGD',
		research_direction: null,
		quote: null,
		live_change_pct: null,
		value: dec('500.00'),
		cost: dec('500.00'),
		pnl: dec('0.00'),
		pnl_pct: dec('0.00'),
		pages: [{ label: 'Beta Note', url: 'https://ft.com/beta', text: 'Steady.' }]
	};

	const plan = buildPositionsPrompt({
		today: '2026-04-10',
		base: 'USD',
		reportFocus: 'Risk',
		positions: [posA, posB]
	});
	if (plan === null) return false;
	const allowedA = plan.allowedSourcesById.get(idA) ?? [];
	const allowedB = plan.allowedSourcesById.get(idB) ?? [];
	// [1] is shared QUOTE_SOURCE, [2] belongs only to A, [3] belongs only to B
	if (allowedA[0] !== QUOTE_SOURCE || allowedA[1] === undefined || allowedA[2] !== undefined) {
		return false;
	}
	if (allowedB[0] !== QUOTE_SOURCE || allowedB[1] !== undefined || allowedB[2] === undefined) {
		return false;
	}

	const citeText =
		citeMode === 'own'
			? 'Margins rose per [2].'
			: citeMode === 'cross'
				? 'Margins rose per [3].'
				: 'Margins rose without citation.';
	const reportEntry = buildPositionReportEntry({
		position: posA,
		totalAssets: dec('1500.00'),
		modelSection: {
			line: 'L1',
			headline: 'Acme beats',
			happened: citeText,
			matters: 'Supports book per [1].',
			call: 'hold',
			reason: 'Keep per [2].',
			confidence: '0.80'
		},
		allowedSources: allowedA
	});
	if (citeMode === 'own') {
		if (reportEntry.cited === null || reportEntry.entry.weight !== '66.67') return false;
	} else if (reportEntry.cited !== null) {
		return false;
	}

	const d1 = PlainDate.make('2026-04-08');
	const d2 = PlainDate.make('2026-04-09');
	const d3 = PlainDate.make('2026-04-10');
	const today = dayStep === 1 ? d1 : dayStep === 2 ? d2 : d3;
	const hist = nextPnlHistory(
		[
			{ date: d1, pnl: '10.00', pnl_pct: '1.00' },
			{ date: d2, pnl: '20.00', pnl_pct: '2.00' }
		],
		today,
		dec('30.00'),
		dec('3.00'),
		2
	);
	if (hist === undefined || hist.length !== 2) return false;
	if (hist[0] === undefined || hist[1] === undefined || hist[0].date >= hist[1].date) return false;

	const totals = formatTotalsLine({
		base: 'USD',
		netAssets: dec('1500.00'),
		dayChange: dayStep === 1 ? dec('-25.00') : dec('25.00'),
		previousDate: '2026-04-09'
	});
	if (dayStep === 1 && !totals.includes('(-25.00')) return false;
	if (dayStep !== 1 && !totals.includes('(+25.00')) return false;

	const dataLine = buildDataLine({
		asOf: 'Apr 10, 2026, 08:00 AM UTC',
		latestStatementDate: '2026-04-09',
		hasQuotes,
		hasRates
	});
	if (hasQuotes && !dataLine.includes(QUOTE_SOURCE.publisher)) return false;
	if (!hasQuotes && !dataLine.includes('no quote answered')) return false;

	const metrics = computeMetrics([
		{ asset_class: 'equity', currency: 'USD', value: dec('1500.00'), unrealised_pl: dec('200.00') }
	]);
	const leadPrompt = buildLeadPrompt({
		today: '2026-04-10',
		totals,
		metrics,
		reportFocus: 'Risk',
		markets: deduped,
		sections: [{ symbol: 'ACME', instrument: 'Acme', headline: 'Acme beats' }],
		marketReads: [{ label: 'Wrap', url: 'https://reuters.com/wrap', text: 'Equities up.' }],
		sources: [QUOTE_SOURCE]
	});
	if (!leadPrompt.includes('Today is 2026-04-10')) return false;

	const fx = buildFxUsed(
		new Map([
			['USD', 1],
			['SGD', 0.74],
			['EUR', 1.08],
			['JPY', 0.0065]
		]),
		'USD',
		new Set(['USD', 'SGD', 'EUR'])
	);
	return fx.length === 2 && fx[0]?.pair === 'EUR/USD' && fx[1]?.pair === 'SGD/USD';
}
