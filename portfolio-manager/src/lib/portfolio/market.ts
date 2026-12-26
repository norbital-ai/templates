import { Effect, Option, Result, Schema } from 'effect';
import { Instant, type AutomationCtx } from '@norbital-ai/fuselage';
import { roundNumber } from './format.ts';

export const RATES_URL = (base: string) => `https://open.er-api.com/v6/latest/${base}`;
export const QUOTE_URL = (ticker: string) =>
	`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=1y&interval=1d`;
export const NEWS_URL = (query: string) =>
	`https://news.google.com/rss/search?q=${encodeURIComponent(`${query} when:7d`)}&hl=en-US&gl=US&ceid=US:en`;

export type Source = { readonly title: string; readonly publisher: string; readonly url: string };

export const QUOTE_SOURCE: Source = {
	title: 'Quotes',
	publisher: 'Yahoo Finance',
	url: 'https://finance.yahoo.com'
};

export const RATES_SOURCE: Source = {
	title: 'Exchange rates',
	publisher: 'ExchangeRate-API',
	url: 'https://www.exchangerate-api.com'
};

export const isSafeHttpUrl = (url: string): boolean => /^https?:\/\/\S+$/i.test(url.trim());

export const providerName = (url: string): string => {
	const host = (url.split('/')[2] ?? url).replace(/^www\./, '').toLowerCase();
	if (host.endsWith('finance.yahoo.com')) return QUOTE_SOURCE.publisher;
	if (host.endsWith('exchangerate-api.com') || host.endsWith('er-api.com'))
		return RATES_SOURCE.publisher;
	return host || url;
};

export const sourceOf = (read: Read): Source => ({
	title: read.label,
	publisher: (read.url.split('/')[2] ?? read.url).replace(/^www\./, ''),
	url: read.url
});

export const numbered = (sources: readonly Source[]): string =>
	sources.map((one, index) => `[${index + 1}] ${one.publisher}: ${one.title}`).join('\n') ||
	'- none';

export const cite = (text: string, sources: readonly (Source | undefined)[]) => {
	const paragraphs = text
		.split(/\n\s*\n/)
		.map((one) => one.trim())
		.filter((one) => one.length > 0);
	const used = new Set<Source>();
	const linked: string[] = [];
	for (const paragraph of paragraphs) {
		const marked = [...paragraph.matchAll(/\[(\d+)\]/g)].map((one) => sources[Number(one[1]) - 1]);
		if (marked.length === 0) return null;
		for (const one of marked) {
			if (one === undefined) return null;
			used.add(one);
		}
		linked.push(
			paragraph.replace(/\[(\d+)\]/g, (marker, n: string) => {
				const one = sources[Number(n) - 1];
				return one ? `[${one.publisher}](${one.url.replace(/\)/g, '%29')})` : marker;
			})
		);
	}
	return linked.length === 0 ? null : { text: linked.join('\n\n'), sources: [...used] };
};

export const unlinked = (text: string): string => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

const decodeRates = Schema.decodeUnknownResult(
	Schema.fromJsonString(
		Schema.Struct({ result: Schema.String, rates: Schema.Record(Schema.String, Schema.Number) })
	)
);

export const parseRates = (
	payload: string,
	base: string
): Result.Result<ReadonlyMap<string, number>, string> => {
	const body = decodeRates(payload);
	if (Result.isFailure(body)) return Result.fail(`invalid rates payload: ${body.failure.message}`);
	if (body.success.result !== 'success')
		return Result.fail(`rates API returned result "${body.success.result}"`);
	const rates = new Map<string, number>();
	for (const [code, quoted] of Object.entries(body.success.rates))
		if (Number.isFinite(quoted) && quoted > 0) rates.set(code.toUpperCase(), 1 / quoted);
	rates.set(base.toUpperCase(), 1);
	return Result.succeed(rates);
};

export const quoteSymbol = (symbol: string): string | null => {
	const [ticker, exchange, ...rest] = symbol.trim().toUpperCase().split(/\s+/);
	if (!ticker || rest.length > 0) return null;
	if (exchange === undefined) return ticker;
	if (exchange === 'HK') return `${ticker.padStart(4, '0')}.HK`;
	if (exchange === 'SP') return `${ticker}.SI`;
	if (exchange === 'LN') return `${ticker}.L`;
	if (/^U[ANPQRSW]$/.test(exchange)) return ticker;
	return null;
};

export type Signals = {
	readonly change_1w_pct: number | null;
	readonly change_1m_pct: number | null;
	readonly year: {
		readonly change_1y_pct: number;
		readonly from_high_pct: number;
	} | null;
	readonly trend: 'up' | 'sideways' | 'down' | null;
	readonly flow: {
		readonly money_flow: number;
		readonly pressure: 'buying' | 'balanced' | 'selling';
	} | null;
	readonly rsi: number | null;
	readonly volatility_pct: number | null;
};

export type Quote = Signals & {
	readonly price: number;
	readonly observedAt: Instant | null;
	readonly currency: string | null;
	readonly change_pct: number | null;
	readonly volume_ratio: number | null;
};

export type Bar = {
	readonly close: number;
	readonly high: number | null;
	readonly low: number | null;
	readonly volume: number | null;
};

const mean = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const pctFrom = (now: number, then: number | undefined) =>
	then === undefined || !Number.isFinite(then) || then <= 0
		? null
		: roundNumber(((now - then) / then) * 100);

export const signalsOf = (price: number, bars: readonly Bar[]): Signals => {
	const empty: Signals = {
		change_1w_pct: null,
		change_1m_pct: null,
		year: null,
		trend: null,
		flow: null,
		rsi: null,
		volatility_pct: null
	};
	if (!Number.isFinite(price) || price <= 0) return empty;
	const validBars = bars.filter((one) => Number.isFinite(one.close) && one.close > 0);
	const closes = validBars.map((one) => one.close);
	const year = closes.length >= 200;
	const sma = (n: number) => (closes.length >= n ? mean(closes.slice(-n)) : null);
	const sma50 = sma(50);
	const sma200 = sma(200);

	const flowBars = validBars
		.slice(-20)
		.flatMap(({ close, high, low, volume }) =>
			high !== null &&
			low !== null &&
			volume !== null &&
			Number.isFinite(high) &&
			Number.isFinite(low) &&
			Number.isFinite(volume) &&
			volume > 0 &&
			high > low
				? [{ close, high, low, volume }]
				: []
		);
	const flowVolume = flowBars.reduce((a, one) => a + one.volume, 0);
	const rawFlow =
		flowBars.length >= 10 && flowVolume > 0
			? flowBars.reduce((a, one) => {
					const multiplier = Math.max(
						-1,
						Math.min(1, (one.close - one.low - (one.high - one.close)) / (one.high - one.low))
					);
					return a + multiplier * one.volume;
				}, 0) / flowVolume
			: null;
	const flow = rawFlow === null ? null : Math.max(-1, Math.min(1, rawFlow));

	const moves = closes.slice(1).map((close, i) => close - (closes[i] ?? close));
	let rsi: number | null = null;
	if (moves.length >= 14) {
		let gain = mean(moves.slice(0, 14).map((d) => Math.max(d, 0)));
		let loss = mean(moves.slice(0, 14).map((d) => Math.max(-d, 0)));
		for (const d of moves.slice(14)) {
			gain = (gain * 13 + Math.max(d, 0)) / 14;
			loss = (loss * 13 + Math.max(-d, 0)) / 14;
		}
		rsi = gain === 0 && loss === 0 ? 50 : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
	}

	const recent = closes.slice(-64);
	const returns = recent.slice(1).map((close, i) => Math.log(close / (recent[i] ?? close)));
	const drift = returns.length > 0 ? mean(returns) : 0;
	const volatility =
		returns.length >= 20
			? Math.sqrt(returns.reduce((a, r) => a + (r - drift) ** 2, 0) / (returns.length - 1)) *
				Math.sqrt(252) *
				100
			: null;

	const change1y = year ? pctFrom(price, closes[0]) : null;
	const highCandidates = validBars
		.slice(-252)
		.map((one) => (one.high !== null && Number.isFinite(one.high) ? one.high : one.close));
	const fromHigh = year ? pctFrom(price, Math.max(price, ...highCandidates)) : null;

	return {
		change_1w_pct: pctFrom(price, closes.at(-6)),
		change_1m_pct: pctFrom(price, closes.at(-22)),
		year:
			change1y !== null && fromHigh !== null
				? { change_1y_pct: change1y, from_high_pct: fromHigh }
				: null,
		trend:
			sma50 === null || sma200 === null
				? null
				: price > sma200 && sma50 > sma200
					? 'up'
					: price < sma200 && sma50 < sma200
						? 'down'
						: 'sideways',
		flow:
			flow === null
				? null
				: {
						money_flow: roundNumber(flow),
						pressure: flow > 0.05 ? 'buying' : flow < -0.05 ? 'selling' : 'balanced'
					},
		rsi: rsi === null ? null : roundNumber(rsi),
		volatility_pct: volatility === null ? null : roundNumber(volatility)
	};
};

const Series = Schema.Array(Schema.NullOr(Schema.Number));
const Chart = Schema.Struct({
	chart: Schema.Struct({
		result: Schema.Array(
			Schema.Struct({
				meta: Schema.Struct({
					currency: Schema.optionalKey(Schema.NullOr(Schema.String)),
					regularMarketPrice: Schema.optionalKey(Schema.Number),
					regularMarketTime: Schema.optionalKey(Schema.NullOr(Schema.Number)),
					previousClose: Schema.optionalKey(Schema.Number)
				}),
				timestamp: Schema.optionalKey(Series),
				indicators: Schema.Struct({
					quote: Schema.Array(
						Schema.Struct({
							close: Schema.optionalKey(Series),
							high: Schema.optionalKey(Series),
							low: Schema.optionalKey(Series),
							volume: Schema.optionalKey(Series)
						})
					)
				})
			})
		)
	})
});
const decodeChart = Schema.decodeUnknownResult(Schema.fromJsonString(Chart));
const MINOR: Readonly<Record<string, string>> = { GBp: 'GBP', GBX: 'GBP', ZAc: 'ZAR', ILA: 'ILS' };
const positive = (values: readonly (number | null)[] | undefined) =>
	(values ?? []).filter((one): one is number => one !== null && Number.isFinite(one) && one > 0);

export const parseQuote = (payload: string): Result.Result<Quote, string> => {
	const body = decodeChart(payload);
	if (Result.isFailure(body)) return Result.fail(`invalid quote payload: ${body.failure.message}`);
	const result = body.success.chart.result[0];
	if (!result) return Result.fail('quote payload contained no chart result');
	const series = result.indicators.quote[0];
	const closes = positive(series?.close);
	const quoted = result.meta.regularMarketPrice ?? closes.at(-1);
	if (quoted === undefined || !Number.isFinite(quoted) || quoted <= 0)
		return Result.fail('quote payload contained no positive price');

	const last = series?.close?.findLastIndex(
		(close) => close !== null && Number.isFinite(close) && close > 0
	);
	const seconds =
		result.meta.regularMarketPrice !== undefined
			? result.meta.regularMarketTime
			: last === undefined || last < 0
				? null
				: result.timestamp?.[last];
	const observedAt =
		seconds != null && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 253402300799
			? Instant.fromEpochMillis(seconds * 1000)
			: null;

	const named = result.meta.currency ?? undefined;
	const major = named === undefined ? undefined : MINOR[named];
	const price = major === undefined ? quoted : quoted / 100;
	const previous = result.meta.previousClose ?? closes.at(-2);
	const volumes = positive(series?.volume).slice(0, -1);
	const volume = volumes.at(-1);
	const prior = volumes.slice(0, -1).slice(-20);
	const average = prior.length > 0 ? prior.reduce((a, b) => a + b, 0) / prior.length : 0;
	const bars = (series?.close ?? []).flatMap((close, i) =>
		close === null || !Number.isFinite(close) || close <= 0
			? []
			: [
					{
						close,
						high: series?.high?.[i] ?? null,
						low: series?.low?.[i] ?? null,
						volume: series?.volume?.[i] ?? null
					}
				]
	);

	return Result.succeed({
		...signalsOf(quoted, bars),
		price,
		observedAt,
		currency: major ?? named ?? null,
		change_pct:
			previous !== undefined && Number.isFinite(previous) && previous > 0
				? roundNumber(((quoted - previous) / previous) * 100)
				: null,
		volume_ratio: volume !== undefined && average > 0 ? roundNumber(volume / average) : null
	});
};

export const movementOf = (ratio: number | null) =>
	ratio === null
		? null
		: ratio >= 2
			? 'surge'
			: ratio >= 1.3
				? 'active'
				: ratio <= 0.5
					? 'quiet'
					: 'normal';

type Headline = { readonly title: string; readonly url: string };

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' '
};

const decodeEntities = (value: string) =>
	value
		.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
		.replace(/<[^>]+>/g, '')
		.replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => {
			const code = Number.parseInt(hex, 16);
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
		})
		.replace(/&#(\d+);/g, (match, num: string) => {
			const code = Number.parseInt(num, 10);
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
		})
		.replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
		.trim();

export const parseHeadlines = (payload: string, limit = 4): Headline[] =>
	(payload.match(/<item>[\s\S]*?<\/item>/g) ?? [])
		.map((item) => ({
			title: decodeEntities(item.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? ''),
			url: decodeEntities(item.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? '')
		}))
		.filter(
			(one) =>
				one.title.length > 0 &&
				isSafeHttpUrl(one.url) &&
				!/stock (price|quote|chart)|quote and history/i.test(one.title)
		)
		.slice(0, limit);

export type Read = { readonly label: string; readonly url: string; readonly text: string };
export type Reader = {
	readonly browser: Pick<AutomationCtx['browser'], 'navigate' | 'evaluate'>;
	readonly web: AutomationCtx['web'];
};

const clip = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 1800);

export const readPage = (reader: Reader, url: string) => {
	if (!isSafeHttpUrl(url)) return Effect.succeed(Option.none<string>());
	return reader.browser.navigate(url).pipe(
		Effect.tapCause((cause) =>
			Effect.logWarning(`browser.navigate failed for ${url}; falling back to web.read`, cause)
		),
		Effect.catch(() => reader.web.read(url)),
		Effect.map((page) => clip(page.text)),
		Effect.tapCause((cause) => Effect.logWarning(`web.read failed for ${url}`, cause)),
		Effect.option,
		Effect.map(Option.filter((text) => text.length > 0))
	);
};

const ENGINES = [
	{ name: 'bing', url: 'https://www.bing.com/search?q=', selector: 'li.b_algo h2 a' },
	{ name: 'duckduckgo', url: 'https://html.duckduckgo.com/html/?q=', selector: 'a.result__a' },
	{ name: 'mojeek', url: 'https://www.mojeek.com/search?q=', selector: 'ul.results-standard h2 a' }
] as const;

const decodeLinks = Schema.decodeUnknownResult(
	Schema.Array(Schema.Struct({ title: Schema.String, url: Schema.String }))
);

export const search = Effect.fnUntraced(function* (
	reader: Reader,
	query: string,
	keep: number,
	log: string[]
) {
	for (const engine of ENGINES) {
		const opened = yield* reader.browser.navigate(`${engine.url}${encodeURIComponent(query)}`).pipe(
			Effect.as('open' as const),
			Effect.catchTag('Unavailable', () => Effect.succeed('no browser' as const)),
			Effect.catchTag('FacilityFailure', (failure) =>
				Effect.logWarning(`search ${engine.name} navigate failed for "${query}"`, failure).pipe(
					Effect.as('failed' as const)
				)
			)
		);
		if (opened === 'no browser') {
			log.push(`search "${query}": no browser`);
			return [];
		}
		if (opened === 'failed') {
			log.push(`search ${engine.name} "${query}": navigation failed`);
			continue;
		}
		const evaluated = yield* reader.browser
			.evaluate(
				`Array.from(document.querySelectorAll(${JSON.stringify(engine.selector)})).slice(0, ${keep}).map((a) => ({ title: (a.textContent || '').trim(), url: a.href }))`
			)
			.pipe(
				Effect.tapCause((cause) =>
					Effect.logWarning(`search ${engine.name} evaluate failed for "${query}"`, cause)
				),
				Effect.option
			);
		if (Option.isNone(evaluated)) {
			log.push(`search ${engine.name} "${query}": evaluate failed`);
			continue;
		}
		const decoded = decodeLinks(evaluated.value);
		if (Result.isFailure(decoded)) {
			yield* Effect.logWarning(
				`search ${engine.name} link decode failed for "${query}"`,
				decoded.failure
			);
			log.push(`search ${engine.name} "${query}": invalid result payload`);
			continue;
		}
		const links = decoded.success.filter((one) => one.title.length > 0 && isSafeHttpUrl(one.url));
		log.push(`search ${engine.name} "${query}": ${links.length} result(s)`);
		const pages: Read[] = [];
		for (const link of links) {
			const text = yield* readPage(reader, link.url);
			log.push(
				`  ${link.url}: ${Option.isSome(text) ? `${text.value.length} characters` : 'nothing readable'}`
			);
			if (Option.isSome(text)) pages.push({ label: link.title, url: link.url, text: text.value });
		}
		if (pages.length > 0) return pages;
	}
	return [];
});
