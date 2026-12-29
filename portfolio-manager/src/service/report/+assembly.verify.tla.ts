// Direct-import formal verification of daily report line evaluation, research patch assembly, and report filing payloads.
import { Instant, PlainDate } from '@norbital-ai/fuselage/pure';
import { computeMetrics, dec } from '../book/+service.ts';
import { QUOTE_SOURCE, type Quote } from '../market/+service.ts';
import {
	assembleDailyReport,
	buildHoldingResearchResult,
	collectLeadSources,
	collectMarkets,
	collectUsedCurrencies,
	computeDayChange,
	evaluateBookLine,
	formatTotalsLine,
	latestStatementDateOf,
	marketRowOf,
	toAnalysedPositions
} from './+service.ts';

type LeadCite = 'cited' | 'uncited' | 'failed';

let hasQuotes = true;
let hasRates = true;
let leadCite: LeadCite = 'cited';

export function setAssemblyCase(q: boolean, r: boolean, l: LeadCite) {
	hasQuotes = q;
	hasRates = r;
	leadCite = l;
}

const SAMPLE_QUOTE: Quote = {
	price: 120.0,
	observedAt: null,
	currency: 'EUR',
	change_pct: 1.2,
	volume_ratio: 1.5,
	change_1w_pct: 2.0,
	change_1m_pct: 4.0,
	year: { change_1y_pct: 15.0, from_high_pct: -2.0 },
	trend: 'up',
	flow: { money_flow: 0.2, pressure: 'buying' },
	rsi: 58.0,
	volatility_pct: 19.5
};

/** Book line valuation, research patch assembly, market/currency rollups, and report payloads stay consistent. */
export function dailyReportAssemblySound() {
	const now = Instant.make('2026-04-10T08:00:00.000Z');
	const today = PlainDate.make('2026-04-10');

	const evaluatedLine = evaluateBookLine({
		row: {
			id: 'h1',
			instrument: 'Acme',
			symbol: 'ACME',
			asset_class: 'equity',
			currency: 'EUR' as const,
			research_direction: null,
			quantity: '10',
			market_value: '1000.00',
			value_base: '1100.00',
			fx_rate: '1.10',
			statement_base_currency: 'USD',
			cost_value: '800.00',
			accrued_interest: null,
			price_date: '2026-04-09',
			live_value_base: null,
			price_updated_at: null,
			quote_basis: null
		},
		ticker: 'ACME',
		quote: hasQuotes ? { ...SAMPLE_QUOTE, source: QUOTE_SOURCE.url } : null,
		rateOf: (code) => (hasRates && code === 'EUR' ? 1.1 : undefined),
		base: 'USD',
		now,
		dateOf: (instant) => instant.slice(0, 10)
	});
	if (hasQuotes && hasRates && evaluatedLine.live === null) return false;
	if (hasQuotes && !hasRates && evaluatedLine.warnings.length === 0) return false;

	const reads = new Map([
		['h1', [{ label: 'Acme Note', url: 'https://reuters.com/acme', text: 'Margins up.' }]]
	]);
	const analysed = toAnalysedPositions([evaluatedLine], reads);
	const pos = analysed[0];
	if (pos === undefined) return false;

	const metrics = computeMetrics([
		{
			asset_class: evaluatedLine.row.asset_class,
			currency: evaluatedLine.row.currency,
			value: evaluatedLine.value,
			unrealised_pl: evaluatedLine.pnl
		}
	]);

	const research = buildHoldingResearchResult({
		instrument: 'Acme',
		symbol: 'ACME',
		existingHistory: null,
		live: evaluatedLine.live,
		position: pos,
		totalAssets: metrics.total_assets,
		lineKey: 'L1',
		batchSections: [
			{
				line: 'L1',
				headline: 'Acme climbs',
				happened: 'Revenue rose per [1].',
				matters: 'Lifts book per [1].',
				call: 'hold',
				reason: 'Stay invested per [1].',
				confidence: '0.75'
			}
		],
		batchFailureMessage: null,
		allowedSources: [QUOTE_SOURCE],
		today,
		now,
		maxPnlDays: 90
	});
	if (research.cited === null) return false;

	const bench = hasQuotes ? marketRowOf('SPY', 'S&P 500', SAMPLE_QUOTE) : null;
	const markets = collectMarkets([bench], [evaluatedLine]);
	if (hasQuotes && markets.length !== 2) return false;
	if (!hasQuotes && markets.length !== 0) return false;

	const currencies = collectUsedCurrencies([evaluatedLine]);
	if (!currencies.has('EUR')) return false;

	const latest = latestStatementDateOf([
		{ price_date: '2026-04-08' },
		{ price_date: '2026-04-09' }
	]);
	if (latest !== '2026-04-09') return false;

	const dayChange = computeDayChange(
		metrics.net_assets,
		{ base_currency: hasRates ? 'USD' : 'EUR', net_assets: '1000.00' },
		'USD'
	);
	if (hasRates && dayChange === null) return false;
	if (!hasRates && dayChange !== null) return false;

	const totals = formatTotalsLine({
		base: 'USD',
		netAssets: metrics.net_assets,
		dayChange,
		previousDate: '2026-04-09'
	});
	const leadSources = collectLeadSources(
		[{ label: 'Wrap', url: 'https://reuters.com/wrap', text: 'Equities up.' }],
		research.cited.sources
	);
	if (leadSources.length < 2) return false;

	const assembled = assembleDailyReport({
		base: 'USD',
		now,
		asOf: 'Apr 10, 2026, 08:00 AM UTC',
		latestStatementDate: latest,
		totals,
		dayChange,
		metrics,
		markets,
		rates: hasRates ? new Map([['EUR', 1.1]]) : new Map(),
		usedCurrencies: currencies,
		sections: [research.cited.entry],
		positions: [research.entry],
		citedSources: research.cited.sources,
		leadSources,
		leadOutput:
			leadCite === 'failed'
				? null
				: {
						lead: leadCite === 'cited' ? 'Book rose per [1].' : 'Uncited lead.',
						market: 'Markets steady per [1].'
					},
		leadFailureMessage: leadCite === 'failed' ? 'timeout' : null,
		warnings: evaluatedLine.warnings
	});
	if (leadCite === 'cited' && !assembled.headline.includes('Book rose')) return false;
	if (leadCite !== 'cited' && !assembled.headline.startsWith('Net assets')) return false;
	return (
		assembled.filed.base_currency === 'USD' &&
		assembled.filed.positions.length === 1 &&
		dec(assembled.filed.net_assets).value >= 0n
	);
}
