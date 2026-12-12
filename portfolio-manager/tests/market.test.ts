import { expect, it } from '@effect/vitest';
import {
	cite,
	parseHeadlines,
	parseQuote,
	parseRates,
	quoteSymbol,
	signalsOf
} from '../src/lib/portfolio/market.ts';
import { BigDecimal, Result } from 'effect';
import { computeMetrics, costInBase, lineValue } from '../src/lib/portfolio/book.ts';

it('reads tickers, a quote, a rate answer and a headline feed', () => {
	expect(quoteSymbol('ACME UW')).toBe('ACME');
	expect(quoteSymbol('700 HK')).toBe('0700.HK');
	expect(quoteSymbol('0700.HK')).toBe('0700.HK');
	expect(quoteSymbol('ACME ZZ')).toBeNull();

	const chart = {
		chart: {
			result: [
				{
					meta: { regularMarketPrice: 500, previousClose: 490 },
					indicators: { quote: [{ volume: [100, 100, 100, 100, 400, 500] }] }
				}
			]
		}
	};
	const parsedChart = parseQuote(JSON.stringify(chart));
	expect(Result.isSuccess(parsedChart)).toBe(true);
	if (Result.isSuccess(parsedChart)) {
		expect(parsedChart.success).toEqual({
			price: 500,
			observedAt: null,
			currency: null,
			change_pct: 2.04,
			volume_ratio: 4,
			change_1w_pct: null,
			change_1m_pct: null,
			year: null,
			trend: null,
			flow: null,
			rsi: null,
			volatility_pct: null
		});
	}
	expect(Result.isFailure(parseQuote('not json'))).toBe(true);

	const rates = parseRates(
		JSON.stringify({ result: 'success', rates: { USD: 1, EUR: 0.8 } }),
		'USD'
	);
	expect(Result.isSuccess(rates)).toBe(true);
	if (Result.isSuccess(rates)) expect(rates.success.get('EUR')).toBeCloseTo(1.25, 6);
	expect(Result.isFailure(parseRates('{"result":"error"}', 'USD'))).toBe(true);

	const headlines = parseHeadlines(
		'<rss><item><title>Acme &amp; partners</title><link>https://example.com/a</link></item><item><title>ACME stock price today</title><link>https://example.com/b</link></item></rss>'
	);
	expect(headlines).toEqual([{ title: 'Acme & partners', url: 'https://example.com/a' }]);
});

const n = (value: BigDecimal.BigDecimal) =>
	Number(BigDecimal.format(BigDecimal.round(value, { scale: 2, mode: 'half-from-zero' })));
const line = (
	values: Partial<Parameters<typeof lineValue>[0]> &
		Pick<Parameters<typeof lineValue>[0], 'currency'>
): Parameters<typeof lineValue>[0] => ({
	quantity: '1',
	value_base: '0',
	market_value: '0',
	cost_value: null,
	accrued_interest: null,
	price_date: '2026-10-15',
	live_value_base: null,
	price_updated_at: null,
	...values
});

it('adds the book up in base: cash and facilities apart from positions, and each currency’s share', () => {
	const metrics = computeMetrics([
		{
			asset_class: 'equity',
			currency: 'USD',
			value: BigDecimal.fromStringUnsafe('13000'),
			unrealised_pl: BigDecimal.fromStringUnsafe('2000')
		},
		{
			asset_class: 'cash',
			currency: 'HKD',
			value: BigDecimal.fromStringUnsafe('3000'),
			unrealised_pl: BigDecimal.fromStringUnsafe('0')
		},
		{
			asset_class: 'loan',
			currency: 'USD',
			value: BigDecimal.fromStringUnsafe('-2000'),
			unrealised_pl: BigDecimal.fromStringUnsafe('0')
		}
	]);
	expect([metrics.invested, metrics.cash, metrics.liabilities, metrics.net_assets].map(n)).toEqual([
		13000, 3000, 2000, 14000
	]);
	expect(metrics.allocation.map((one) => [one.label, n(one.weight)])).toEqual([
		['equity', 81.25],
		['cash', 18.75]
	]);
	/** A facility is owed, not exposure. */
	expect(metrics.exposure.map((one) => [one.label, n(one.value)])).toEqual([
		['USD', 13000],
		['HKD', 3000]
	]);
	expect(
		n(
			costInBase(
				line({ currency: 'USD', value_base: '1100', market_value: '1000', cost_value: '800' })
			)
		)
	).toBe(880);
});

it('values a line at the run’s rates: a quote in its own currency, a statement amount revalued, accrued interest included', () => {
	/** SGD base: a dollar is worth 1.30 today; the statement valued it at 1.28. */
	const rateOf = (code: string) => ({ SGD: 1, USD: 1.3, GBP: 1.7 })[code];
	const deposit = line({
		currency: 'USD',
		market_value: '1000',
		value_base: '1280',
		accrued_interest: '10'
	});
	expect(n(lineValue(deposit, null, rateOf))).toBe(1313);
	/** No rate read for the line's currency: the statement's own rate stands. */
	expect(n(lineValue(deposit, null, () => undefined))).toBe(1292.8);
	/** Silver held as XAG, quoted in USD an ounce. */
	expect(
		n(lineValue(line({ currency: 'XAG', quantity: '100' }), { price: 45, currency: 'USD' }, rateOf))
	).toBe(5850);
	/** A London quote arrives in pence and is read in pounds. */
	const chart = {
		chart: {
			result: [
				{
					meta: { currency: 'GBp', regularMarketPrice: 250, previousClose: 200 },
					indicators: { quote: [{}] }
				}
			]
		}
	};
	const londonQuote = parseQuote(JSON.stringify(chart));
	expect(Result.isSuccess(londonQuote)).toBe(true);
	if (Result.isSuccess(londonQuote)) {
		expect(londonQuote.success).toMatchObject({
			price: 2.5,
			currency: 'GBP',
			change_pct: 25
		});
	}
	/** Priced since its statement but not today: its last priced value; a newer statement wins over it. */
	const priced = line({
		currency: 'USD',
		market_value: '1000',
		value_base: '1280',
		live_value_base: '1500',
		price_updated_at: '2026-11-18T00:00:00.000Z'
	});
	expect(n(lineValue(priced, null, rateOf))).toBe(1500);
	expect(n(lineValue({ ...priced, price_date: '2026-11-19' }, null, rateOf))).toBe(1300);
});

it('links every cited claim to its source and drops text that cites nothing', () => {
	const sources = [
		{ title: 'Quotes', publisher: 'Yahoo Finance', url: 'https://finance.yahoo.com' },
		{ title: 'Acme wins', publisher: 'news.example', url: 'https://news.example/acme' }
	];
	expect(cite('Acme won an order, per [2].\n\nIt trades at USD 10, per [1].', sources)).toEqual({
		text: 'Acme won an order, per [news.example](https://news.example/acme).\n\nIt trades at USD 10, per [Yahoo Finance](https://finance.yahoo.com).',
		sources: [sources[1], sources[0]]
	});
	expect(cite('Acme won an order, per [2].\n\nIt will rise.', sources)).toBeNull();
	expect(cite('Acme won an order, per [3].', sources)).toBeNull();
	expect(cite('', sources)).toBeNull();
});

it('reads a year of bars: the moves, the trend, who leads, momentum and the distance from the high', () => {
	/** A year of steady gains, each close at the top of its range; then the same year falling, each close at the bottom. */
	const rising = Array.from({ length: 250 }, (_, i) => ({
		close: 100 + i,
		high: 100 + i,
		low: 98 + i,
		volume: 1000
	}));
	expect(signalsOf(349, rising)).toMatchObject({
		change_1w_pct: 1.45,
		year: { change_1y_pct: 249, from_high_pct: 0 },
		trend: 'up',
		flow: { money_flow: 1, pressure: 'buying' },
		rsi: 100
	});
	expect(signalsOf(349, rising).volatility_pct).toBeGreaterThan(0);

	const falling = Array.from({ length: 250 }, (_, i) => ({
		close: 350 - i,
		high: 352 - i,
		low: 350 - i,
		volume: 1000
	}));
	expect(signalsOf(101, falling)).toMatchObject({
		trend: 'down',
		flow: { money_flow: -1, pressure: 'selling' },
		rsi: 0,
		year: { from_high_pct: -71.31 }
	});

	/** A month of bars carries no year, trend or 52-week high. */
	expect(signalsOf(129, rising.slice(0, 30))).toMatchObject({
		year: null,
		trend: null
	});
});

it('keeps the latest statement ahead of stale quotes and distinguishes a quoted zero from no price', () => {
	for (const day of [2, 5, 15, 28]) {
		const at = (offset: number) => '2026-10-' + String(day + offset).padStart(2, '0');
		const row = line({
			currency: 'AAA',
			price_date: at(0),
			quantity: '3',
			live_value_base: '84',
			value_base: '16',
			market_value: '8'
		});
		const rate = (code: string) => (code === 'AAA' ? 2 : undefined);
		for (const offset of [-1, 0, 1]) {
			const dated = { ...row, price_updated_at: at(offset) + 'T00:00:00.000Z' };
			expect(n(lineValue(dated, null, rate))).toBe(offset < 0 ? 16 : 84);
			expect(n(lineValue(dated, { price: 0, currency: 'AAA' }, rate))).toBe(0);
			expect(n(lineValue(dated, { price: 10, currency: 'BBB' }, rate))).toBe(offset < 0 ? 16 : 84);
		}
	}
});

it('pairs a price only with the time reported for that observation', () => {
	const read = (meta: Record<string, number>) => {
		const answer = parseQuote(
			JSON.stringify({
				chart: {
					result: [
						{
							meta,
							timestamp: [1704067200, 1704153600, 1704240000],
							indicators: { quote: [{ close: [10, 12, null] }] }
						}
					]
				}
			})
		);
		if (Result.isFailure(answer)) throw new Error(answer.failure);
		return answer.success;
	};
	expect(read({ regularMarketTime: 1704240000 })).toMatchObject({
		price: 12,
		observedAt: '2024-01-02T00:00:00.000Z'
	});
	expect(read({ regularMarketPrice: 14, regularMarketTime: 1704240000 })).toMatchObject({
		price: 14,
		observedAt: '2024-01-03T00:00:00.000Z'
	});
	for (const seconds of [0, -1, 1.5, 1e20]) {
		expect(read({ regularMarketPrice: 14, regularMarketTime: seconds }).observedAt).toBeNull();
	}
	expect(read({ regularMarketPrice: 14 }).observedAt).toBeNull();
});

it('a later calculation cannot refresh an old quote or relabel its base currency', () => {
	const priced = line({
		currency: 'AAA',
		market_value: '40',
		live_value_base: '90',
		price_updated_at: '2026-10-17T00:00:00.000Z',
		quote_basis: { observed_at: '2026-10-14T00:00:00.000Z', base_currency: 'BBB' }
	});
	expect(n(lineValue(priced, null, () => 2, 'BBB'))).toBe(80);
	const earlier = { ...priced, price_date: '2026-10-13' };
	expect(n(lineValue(earlier, null, () => 2, 'BBB'))).toBe(90);
	expect(n(lineValue(earlier, null, () => 3, 'CCC'))).toBe(120);
});
