import { BigDecimal, Result, Schema } from 'effect';
import { expect, it } from '@effect/vitest';
import { id_of } from '@norbital-ai/fuselage';
import { normalizeHolding, type HoldingFigures } from '../src/data/model/holding/valuation.ts';
import {
	computeMetrics,
	costInBase,
	isQuoteBeforeStatement,
	lineValue,
	valueLine,
	type Statement
} from '../src/lib/portfolio/book.ts';
import { resolveDeliveryChannel } from '../src/lib/portfolio/channel.ts';
import { dec, roundDecimal } from '../src/lib/portfolio/format.ts';
import {
	QUOTE_SOURCE,
	cite,
	isSafeHttpUrl,
	parseHeadlines,
	parseQuote,
	parseRates,
	providerName,
	quoteSymbol,
	signalsOf,
	type Source
} from '../src/lib/portfolio/market.ts';
import {
	buildPositionReportEntry,
	buildPositionsPrompt,
	dedupeMarkets,
	marketRowOf,
	type AnalysedPosition
} from '../src/lib/portfolio/report.ts';

const n = (value: BigDecimal.BigDecimal) => Number(BigDecimal.format(roundDecimal(value, 2)));

const line = (values: Partial<Statement> & Pick<Statement, 'currency'>): Statement => ({
	quantity: '1',
	value_base: '0',
	market_value: '0',
	fx_rate: null,
	statement_base_currency: null,
	cost_value: null,
	accrued_interest: null,
	price_date: '2026-10-15',
	live_value_base: null,
	price_updated_at: null,
	...values
});

it('reads tickers, quotes, rates, provider names, and HTML entities cleanly', () => {
	expect(quoteSymbol('ACME UW')).toBe('ACME');
	expect(quoteSymbol('700 HK')).toBe('0700.HK');
	expect(quoteSymbol('0700.HK')).toBe('0700.HK');
	expect(quoteSymbol('ACME ZZ')).toBeNull();
	expect(providerName('https://query1.finance.yahoo.com/v8/finance/chart/AAPL')).toBe(
		'Yahoo Finance'
	);
	expect(isSafeHttpUrl('https://news.example/a')).toBe(true);
	expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);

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

	const zeroPrev = parseQuote(
		JSON.stringify({
			chart: {
				result: [
					{ meta: { regularMarketPrice: 10, previousClose: 0 }, indicators: { quote: [{}] } }
				]
			}
		})
	);
	expect(Result.isSuccess(zeroPrev)).toBe(true);
	if (Result.isSuccess(zeroPrev)) expect(zeroPrev.success.change_pct).toBeNull();

	const rates = parseRates(
		JSON.stringify({ result: 'success', rates: { USD: 1, EUR: 0.8 } }),
		'USD'
	);
	expect(Result.isSuccess(rates)).toBe(true);
	if (Result.isSuccess(rates)) expect(rates.success.get('EUR')).toBeCloseTo(1.25, 6);
	expect(Result.isFailure(parseRates('{"result":"error"}', 'USD'))).toBe(true);

	const headlines = parseHeadlines(
		'<rss>' +
			'<item><title>Acme &amp; Co&#x27;s Q4&nbsp;&apos;beat&#8217;</title><link>https://example.com/a</link></item>' +
			'<item><title>Bad scheme</title><link>javascript:alert(1)</link></item>' +
			'<item><title>ACME stock price today</title><link>https://example.com/b</link></item>' +
			'</rss>'
	);
	expect(headlines).toEqual([{ title: "Acme & Co's Q4 'beat’", url: 'https://example.com/a' }]);
});

it('handles base-currency switches, zero market_value cost conversion, and workspace timezone quote dates', () => {
	const rateOf = (code: string) => ({ SGD: 1, USD: 1.3, GBP: 1.7, JPY: 0.0085 })[code];

	const usdLine = line({
		currency: 'USD',
		market_value: '12000',
		value_base: '12000',
		statement_base_currency: 'USD',
		cost_value: '10000'
	});
	const valSgd = valueLine(usdLine, null, rateOf, 'SGD', 'Asia/Singapore');
	const costSgd = costInBase(usdLine, rateOf, 'SGD');
	expect(valSgd.unconverted).toBe(false);
	expect(n(valSgd.value)).toBe(15600);
	expect(costSgd).not.toBeNull();
	if (costSgd !== null) {
		expect(n(costSgd)).toBe(13000);
		expect(n(BigDecimal.subtract(valSgd.value, costSgd))).toBe(2600);
	}

	const zeroMktWithFx = line({
		currency: 'JPY',
		market_value: '0',
		value_base: '0',
		fx_rate: '0.0067',
		statement_base_currency: 'USD',
		cost_value: '1000000'
	});
	const zeroCost = costInBase(zeroMktWithFx, () => undefined, 'USD');
	expect(zeroCost).not.toBeNull();
	if (zeroCost !== null) expect(n(zeroCost)).toBe(6700);

	const unratedForeign = line({
		currency: 'JPY',
		market_value: '0',
		value_base: '0',
		statement_base_currency: 'USD',
		cost_value: '1000000'
	});
	expect(costInBase(unratedForeign, () => undefined, 'USD')).toBeNull();
	expect(valueLine(usdLine, null, () => undefined, 'SGD', 'Asia/Singapore')).toEqual({
		value: dec('0'),
		unconverted: true
	});

	expect(isQuoteBeforeStatement('2026-11-01T17:00:00.000Z', '2026-11-02', 'Asia/Singapore')).toBe(
		false
	);
	expect(isQuoteBeforeStatement('2026-11-01T15:59:59.000Z', '2026-11-02', 'Asia/Singapore')).toBe(
		true
	);
});

it('prevents cross-holding citation leakage in consolidated position analysis', () => {
	const holdingId = Schema.decodeUnknownSync(id_of('holding'));
	const mkPos = (id: string, instrument: string, url: string): AnalysedPosition => ({
		id: holdingId(id),
		instrument,
		symbol: instrument,
		asset_class: 'equity',
		currency: 'USD',
		research_direction: null,
		quote: null,
		live_change_pct: null,
		value: dec('10000'),
		cost: dec('8000'),
		pnl: dec('2000'),
		pnl_pct: dec('25'),
		pages: [{ label: `${instrument} news`, url, text: `${instrument} story` }]
	});
	const p1 = mkPos('019b76dc-26d0-7000-be9f-75072e36f13e', 'ALPHA', 'https://news.example/alpha');
	const p2 = mkPos('019b76dc-2ab8-7000-8706-bff4e7ef0431', 'BETA', 'https://news.example/beta');
	const plan = buildPositionsPrompt({
		today: '2026-11-02',
		base: 'USD',
		reportFocus: '',
		positions: [p1, p2]
	});
	expect(plan).not.toBeNull();
	if (plan === null) return;

	const leaked = buildPositionReportEntry({
		position: p1,
		totalAssets: dec('20000'),
		modelSection: {
			line: 'L1',
			headline: 'Alpha',
			happened: 'Alpha moved per [3].',
			matters: 'Matters per [1].',
			call: 'hold',
			reason: 'Reason per [2].'
		},
		allowedSources: plan.allowedSourcesById.get(p1.id) ?? []
	});
	expect(leaked.cited).toBeNull();

	const valid = buildPositionReportEntry({
		position: p1,
		totalAssets: dec('20000'),
		modelSection: {
			line: 'L1',
			headline: 'Alpha',
			happened: 'Alpha moved per [2].',
			matters: 'Matters per [1].',
			call: 'hold',
			reason: 'Reason per [2].'
		},
		allowedSources: plan.allowedSourcesById.get(p1.id) ?? []
	});
	expect(valid.cited?.entry.call).toBe('hold');
});

it('resolves delivery channel states consistently across explicit and auto modes', () => {
	const envoys = [{ id: 'e1', name: 'Desk' }];
	const bindings = [{ envoy: 'e1', integration: 'c1' }];
	const integrations = [
		{ id: 'c1', name: 'WA 1', integration: 'whatsapp', status: { state: 'connected' } },
		{ id: 'c2', name: 'TG 2', integration: 'telegram', status: { state: 'connected' } },
		{ id: 'c3', name: 'SL 3', integration: 'slack', status: { state: 'unpaired' } }
	];

	expect(
		resolveDeliveryChannel({ envoys, bindings, integrations, selectedId: null }).resolution
	).toMatchObject({ kind: 'auto_single', channel: { id: 'c1' } });

	expect(
		resolveDeliveryChannel({ envoys, bindings, integrations, selectedId: 'c2' }).resolution
	).toMatchObject({ kind: 'selected_not_deployed', channel: { id: 'c2' } });

	expect(
		resolveDeliveryChannel({
			envoys,
			bindings: [...bindings, { envoy: 'e1', integration: 'c3' }],
			integrations,
			selectedId: 'c3'
		}).resolution
	).toMatchObject({ kind: 'selected_unpaired', channel: { id: 'c3' } });

	expect(
		resolveDeliveryChannel({
			envoys,
			bindings: [...bindings, { envoy: 'e1', integration: 'c2' }],
			integrations,
			selectedId: null
		}).resolution
	).toEqual({ kind: 'multiple_connected', count: 2 });

	expect(
		resolveDeliveryChannel({
			envoys,
			bindings: [{ envoy: 'e1', integration: 'c3' }],
			integrations,
			selectedId: null
		}).resolution
	).toEqual({ kind: 'unpaired_envoy' });

	expect(
		resolveDeliveryChannel({ envoys: [], bindings: [], integrations, selectedId: null }).resolution
	).toEqual({ kind: 'no_envoy' });

	const fakeQuote = {
		price: 100,
		observedAt: null,
		currency: 'USD',
		change_pct: 1,
		volume_ratio: 1,
		change_1w_pct: null,
		change_1m_pct: null,
		year: null,
		trend: null,
		flow: null,
		rsi: null,
		volatility_pct: null
	};
	expect(
		dedupeMarkets([
			marketRowOf('HSBA.L', 'HSBC', fakeQuote),
			marketRowOf('0005.HK', 'HSBC', fakeQuote),
			marketRowOf('hsba.l', 'HSBC duplicate', fakeQuote)
		]).map((r) => r.symbol)
	).toEqual(['HSBA.L', '0005.HK']);
});

it('handles signals over rising, falling, flat, short, and non-positive bars safely', () => {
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

	const flat = Array.from({ length: 30 }, () => ({ close: 100, high: 101, low: 99, volume: 100 }));
	expect(signalsOf(100, flat).rsi).toBe(50);

	expect(
		signalsOf(10, [
			{ close: 0, high: 0, low: 0, volume: 0 },
			{ close: -5, high: 1, low: -10, volume: 100 }
		])
	).toMatchObject({ trend: null, rsi: null, volatility_pct: null });
});

const BookRowArb = Schema.Struct({
	asset_class: Schema.Literals(['equity', 'fund', 'bond', 'metal', 'cash', 'loan', 'other']),
	currency: Schema.Literals(['USD', 'SGD', 'EUR', 'HKD', 'GBP']),
	cents: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000_000 })),
	plCents: Schema.Int.check(Schema.isBetween({ minimum: -5_000_000, maximum: 5_000_000 }))
});

it.prop(
	'computeMetrics satisfies conservation laws, loan exclusion, and permutation invariance',
	{ rows: Schema.Array(BookRowArb).check(Schema.isMaxLength(20)) },
	({ rows }) => {
		const book = rows.map((r) => ({
			asset_class: r.asset_class,
			currency: r.currency,
			value: BigDecimal.make(BigInt(r.asset_class === 'loan' ? -r.cents : r.cents), 2),
			unrealised_pl: BigDecimal.make(
				BigInt(r.asset_class === 'cash' || r.asset_class === 'loan' ? 0 : r.plCents),
				2
			)
		}));
		const m = computeMetrics(book);
		const sumShares = (list: readonly { readonly value: BigDecimal.BigDecimal }[]) =>
			list.reduce((acc, one) => BigDecimal.sum(acc, one.value), BigDecimal.fromBigInt(0n));

		expect(BigDecimal.equals(m.total_assets, BigDecimal.sum(m.invested, m.cash))).toBe(true);
		expect(
			BigDecimal.equals(m.net_assets, BigDecimal.subtract(m.total_assets, m.liabilities))
		).toBe(true);
		expect(BigDecimal.equals(sumShares(m.allocation), m.total_assets)).toBe(true);
		expect(BigDecimal.equals(sumShares(m.exposure), m.total_assets)).toBe(true);
		expect(m.allocation.some((s) => s.label === 'loan')).toBe(false);

		const reversed = computeMetrics([...book].reverse());
		expect(BigDecimal.equals(m.net_assets, reversed.net_assets)).toBe(true);
		expect(m.allocation.map((s) => [s.label, BigDecimal.format(s.value)])).toEqual(
			reversed.allocation.map((s) => [s.label, BigDecimal.format(s.value)])
		);
		expect(m.exposure.map((s) => [s.label, BigDecimal.format(s.value)])).toEqual(
			reversed.exposure.map((s) => [s.label, BigDecimal.format(s.value)])
		);
	},
	{ arbitrary: { seed: 202601, runs: 80 } }
);

it.prop(
	'costInBase and valueLine stay consistent under base-currency switches',
	{
		currency: Schema.Literals(['USD', 'EUR', 'GBP', 'JPY']),
		oldBase: Schema.Literals(['USD', 'SGD']),
		newBase: Schema.Literals(['USD', 'SGD', 'EUR']),
		marketCents: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 5_000_000 })),
		costCents: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 5_000_000 })),
		rateMilli: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 5000 }))
	},
	({ currency, oldBase, newBase, marketCents, costCents, rateMilli }) => {
		const liveRate = currency === newBase ? 1 : rateMilli / 1000;
		const rateOf = (c: string) => (c === newBase ? 1 : c === currency ? liveRate : undefined);
		const market = BigDecimal.format(BigDecimal.make(BigInt(marketCents), 2));
		const cost = BigDecimal.format(BigDecimal.make(BigInt(costCents), 2));
		const row = line({
			currency,
			market_value: market,
			value_base: market,
			statement_base_currency: oldBase,
			cost_value: cost
		});
		const valued = valueLine(row, null, rateOf, newBase, 'Asia/Singapore');
		const baseCost = costInBase(row, rateOf, newBase);
		expect(valued.unconverted).toBe(false);
		expect(baseCost).not.toBeNull();
		if (baseCost !== null && oldBase !== newBase) {
			const expectedPl = roundDecimal(
				BigDecimal.multiply(
					BigDecimal.subtract(dec(market), dec(cost)),
					BigDecimal.fromNumberUnsafe(liveRate)
				),
				2
			);
			const actualPl = BigDecimal.subtract(valued.value, baseCost);
			expect(Math.abs(n(actualPl) - n(expectedPl))).toBeLessThanOrEqual(0.02);
		}
	},
	{ arbitrary: { seed: 202602, runs: 80 } }
);

it.prop(
	'normalizeHolding is idempotent and preserves base-currency and cash/loan invariants',
	{
		asset_class: Schema.Literals(['equity', 'fund', 'cash', 'loan']),
		currency: Schema.Literals(['USD', 'SGD', 'EUR']),
		base: Schema.Literals(['USD', 'SGD']),
		qty: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
		unitCents: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 100_000 })),
		costCents: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 100_000 })),
		fxMilli: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 3000 }))
	},
	({ asset_class, currency, base, qty, unitCents, costCents, fxMilli }) => {
		const isLoan = asset_class === 'loan';
		const fx = (fxMilli / 1000).toFixed(6);
		const signedMarket = BigDecimal.format(
			BigDecimal.make(BigInt((isLoan ? -1 : 1) * unitCents), 2)
		);
		const input: HoldingFigures =
			asset_class === 'cash' || asset_class === 'loan'
				? {
						asset_class,
						currency,
						market_value: signedMarket,
						fx_rate: fx
					}
				: {
						asset_class,
						currency,
						quantity: String(qty),
						avg_cost: (costCents / 100).toFixed(4),
						unit_price: (unitCents / 100).toFixed(4),
						fx_rate: fx
					};
		const first = normalizeHolding({ before: null, set: input, after: input }, base);
		expect(first.ok).toBe(true);
		if (!first.ok) return;

		const row1: HoldingFigures = { ...input, ...first.patch };
		if (currency === base) {
			expect(row1.fx_rate).toBeNull();
			expect(row1.value_base).toBe(row1.market_value);
		}
		if (asset_class === 'cash' || asset_class === 'loan') {
			expect(row1.cost_value ?? null).toBeNull();
			expect(row1.unrealised_pl ?? null).toBeNull();
		}

		const second = normalizeHolding({ before: null, set: row1, after: row1 }, base);
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		const row2: HoldingFigures = { ...row1, ...second.patch };
		expect(row2).toEqual(row1);
	},
	{ arbitrary: { seed: 202603, runs: 80 } }
);

it.prop(
	'signalsOf respects mathematical bounds and never throws on invalid bars',
	{
		price: Schema.Number.check(Schema.isBetween({ minimum: -10, maximum: 10_000 })),
		bars: Schema.Array(
			Schema.Struct({
				close: Schema.Number.check(Schema.isBetween({ minimum: -5, maximum: 10_000 })),
				high: Schema.NullOr(
					Schema.Number.check(Schema.isBetween({ minimum: -5, maximum: 10_000 }))
				),
				low: Schema.NullOr(Schema.Number.check(Schema.isBetween({ minimum: -5, maximum: 10_000 }))),
				volume: Schema.NullOr(
					Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }))
				)
			})
		).check(Schema.isMaxLength(260))
	},
	({ price, bars }) => {
		const s = signalsOf(price, bars);
		if (s.rsi !== null) {
			expect(Number.isFinite(s.rsi)).toBe(true);
			expect(s.rsi).toBeGreaterThanOrEqual(0);
			expect(s.rsi).toBeLessThanOrEqual(100);
		}
		if (s.flow !== null) {
			expect(s.flow.money_flow).toBeGreaterThanOrEqual(-1);
			expect(s.flow.money_flow).toBeLessThanOrEqual(1);
		}
		if (s.year !== null) {
			expect(s.year.from_high_pct).toBeLessThanOrEqual(0);
		}
		if (s.volatility_pct !== null) {
			expect(Number.isFinite(s.volatility_pct)).toBe(true);
			expect(s.volatility_pct).toBeGreaterThanOrEqual(0);
		}
	},
	{ arbitrary: { seed: 202604, runs: 60 } }
);

it.prop(
	'cite links only declared sources and rejects any uncited paragraph or out-of-range marker',
	{
		count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
		pick: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
		hasUncitedSecondPara: Schema.Boolean
	},
	({ count, pick, hasUncitedSecondPara }) => {
		const sources: Source[] = Array.from({ length: count }, (_, i) =>
			i === 0
				? QUOTE_SOURCE
				: {
						title: `Story ${i}`,
						publisher: `pub${i}.example`,
						url: `https://pub${i}.example/story-${i}`
					}
		);
		const text = hasUncitedSecondPara
			? `Claim per [${pick}].\n\nUncited follow-up.`
			: `Claim per [${pick}].`;
		const result = cite(text, sources);
		if (hasUncitedSecondPara || pick > count) {
			expect(result).toBeNull();
		} else {
			const picked = sources[pick - 1];
			expect(picked).toBeDefined();
			expect(result).not.toBeNull();
			if (result !== null && picked !== undefined) {
				expect(result.sources).toEqual([picked]);
				expect(result.text).toContain(picked.url);
			}
		}
	},
	{ arbitrary: { seed: 202605, runs: 60 } }
);

it.prop(
	'parseRates inverts every positive quote and pins base to 1',
	{
		base: Schema.Literals(['USD', 'SGD', 'EUR']),
		eurMilli: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 5000 })),
		gbpMilli: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 5000 }))
	},
	({ base, eurMilli, gbpMilli }) => {
		const eur = eurMilli / 1000;
		const gbp = gbpMilli / 1000;
		const parsed = parseRates(
			JSON.stringify({ result: 'success', rates: { EUR: eur, GBP: gbp, BAD: 0, NEG: -1 } }),
			base
		);
		expect(Result.isSuccess(parsed)).toBe(true);
		if (Result.isSuccess(parsed)) {
			expect(parsed.success.get(base)).toBe(1);
			expect(parsed.success.has('BAD')).toBe(false);
			expect(parsed.success.has('NEG')).toBe(false);
			if (base !== 'EUR') expect(parsed.success.get('EUR')).toBeCloseTo(1 / eur, 9);
			expect(parsed.success.get('GBP')).toBeCloseTo(1 / gbp, 9);
		}
	},
	{ arbitrary: { seed: 202606, runs: 60 } }
);

it.prop(
	'resolveDeliveryChannel never delivers through an undeployed or disconnected channel',
	{
		selected: Schema.Literals(['none', 'c1', 'c2', 'missing']),
		c1Connected: Schema.Boolean,
		c2Connected: Schema.Boolean,
		c1Deployed: Schema.Boolean,
		c2Deployed: Schema.Boolean
	},
	({ selected, c1Connected, c2Connected, c1Deployed, c2Deployed }) => {
		const envoys = [{ id: 'e1', name: 'Desk' }];
		const bindings = [
			...(c1Deployed ? [{ envoy: 'e1', integration: 'c1' }] : []),
			...(c2Deployed ? [{ envoy: 'e1', integration: 'c2' }] : [])
		];
		const integrations = [
			{
				id: 'c1',
				name: 'WA',
				integration: 'whatsapp',
				status: { state: c1Connected ? 'connected' : 'unpaired' }
			},
			{
				id: 'c2',
				name: 'TG',
				integration: 'telegram',
				status: { state: c2Connected ? 'connected' : 'error' }
			}
		];
		const { resolution } = resolveDeliveryChannel({
			envoys,
			bindings,
			integrations,
			selectedId: selected === 'none' ? null : selected
		});
		if (resolution.kind === 'selected_ready' || resolution.kind === 'auto_single') {
			expect(resolution.channel.deployed).toBe(true);
			expect(resolution.channel.connected).toBe(true);
		}
		if (selected === 'c1' && !c1Deployed) {
			expect(resolution.kind).toBe('selected_not_deployed');
		}
	},
	{ arbitrary: { seed: 202607, runs: 80 } }
);
