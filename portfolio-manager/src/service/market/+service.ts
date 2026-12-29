// Pure zero-runtime-dep market quote/rate/RSS parsing, URL hygiene, citations, and technical signals service.
import { Instant } from '@norbital-ai/fuselage/pure';
import { roundNumber } from '../book/+service.ts';

export const RATES_URL = (base: string) => `https://open.er-api.com/v6/latest/${base}`;
export const QUOTE_URL = (ticker: string) =>
	`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=1y&interval=1d`;
export const NEWS_URL = (query: string) =>
	`https://news.google.com/rss/search?q=${encodeURIComponent(`${query} when:7d`)}&hl=en-US&gl=US&ceid=US:en`;

export type Source = { readonly title: string; readonly publisher: string; readonly url: string };
export type Read = { readonly label: string; readonly url: string; readonly text: string };

export type ParseResult<T> =
	{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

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

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

function parseJson(payload: string): ParseResult<unknown> {
	try {
		return { ok: true, value: JSON.parse(payload) };
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : String(err) };
	}
}

export const parseRates = (
	payload: string,
	base: string
): ParseResult<ReadonlyMap<string, number>> => {
	const parsed = parseJson(payload);
	if (!parsed.ok) return { ok: false, error: `invalid rates payload: ${parsed.error}` };
	const body = parsed.value;
	if (!isRecord(body) || typeof body['result'] !== 'string' || !isRecord(body['rates'])) {
		return { ok: false, error: 'invalid rates payload: missing result or rates object' };
	}
	if (body['result'] !== 'success') {
		return { ok: false, error: `rates API returned result "${body['result']}"` };
	}
	const rates = new Map<string, number>();
	for (const [code, quoted] of Object.entries(body['rates'])) {
		if (typeof quoted !== 'number') {
			return { ok: false, error: `invalid rates payload: non-numeric rate for ${code}` };
		}
		if (Number.isFinite(quoted) && quoted > 0) rates.set(code.toUpperCase(), 1 / quoted);
	}
	rates.set(base.toUpperCase(), 1);
	return { ok: true, value: rates };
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

const MINOR: Readonly<Record<string, string>> = { GBp: 'GBP', GBX: 'GBP', ZAc: 'ZAR', ILA: 'ILS' };

const readSeries = (raw: unknown): readonly (number | null)[] | undefined | null => {
	if (raw === undefined) return undefined;
	if (!Array.isArray(raw)) return null;
	const out: (number | null)[] = [];
	for (const item of raw) {
		if (item === null) out.push(null);
		else if (typeof item === 'number') out.push(item);
		else return null;
	}
	return out;
};

const positive = (values: readonly (number | null)[] | undefined) =>
	(values ?? []).filter((one): one is number => one !== null && Number.isFinite(one) && one > 0);

export const parseQuote = (payload: string): ParseResult<Quote> => {
	const parsed = parseJson(payload);
	if (!parsed.ok) return { ok: false, error: `invalid quote payload: ${parsed.error}` };
	const root = parsed.value;
	if (!isRecord(root) || !isRecord(root['chart']) || !Array.isArray(root['chart']['result'])) {
		return { ok: false, error: 'invalid quote payload: missing chart.result array' };
	}
	const result = root['chart']['result'][0];
	if (result === undefined) return { ok: false, error: 'quote payload contained no chart result' };
	if (
		!isRecord(result) ||
		!isRecord(result['meta']) ||
		!isRecord(result['indicators']) ||
		!Array.isArray(result['indicators']['quote'])
	) {
		return { ok: false, error: 'invalid quote payload: malformed chart result' };
	}
	const meta = result['meta'];
	const currencyRaw = meta['currency'];
	if (currencyRaw !== undefined && currencyRaw !== null && typeof currencyRaw !== 'string') {
		return { ok: false, error: 'invalid quote payload: invalid currency' };
	}
	const regPrice = meta['regularMarketPrice'];
	if (regPrice !== undefined && typeof regPrice !== 'number') {
		return { ok: false, error: 'invalid quote payload: invalid regularMarketPrice' };
	}
	const regTime = meta['regularMarketTime'];
	if (regTime !== undefined && regTime !== null && typeof regTime !== 'number') {
		return { ok: false, error: 'invalid quote payload: invalid regularMarketTime' };
	}
	const prevClose = meta['previousClose'];
	if (prevClose !== undefined && typeof prevClose !== 'number') {
		return { ok: false, error: 'invalid quote payload: invalid previousClose' };
	}
	const timestamp = readSeries(result['timestamp']);
	if (timestamp === null) {
		return { ok: false, error: 'invalid quote payload: invalid timestamp series' };
	}

	const rawSeries = result['indicators']['quote'][0];
	if (rawSeries !== undefined && !isRecord(rawSeries)) {
		return { ok: false, error: 'invalid quote payload: invalid quote indicator' };
	}
	const closeSeries = rawSeries ? readSeries(rawSeries['close']) : undefined;
	const highSeries = rawSeries ? readSeries(rawSeries['high']) : undefined;
	const lowSeries = rawSeries ? readSeries(rawSeries['low']) : undefined;
	const volumeSeries = rawSeries ? readSeries(rawSeries['volume']) : undefined;
	if (closeSeries === null || highSeries === null || lowSeries === null || volumeSeries === null) {
		return { ok: false, error: 'invalid quote payload: invalid OHLCV series' };
	}

	const closes = positive(closeSeries);
	const quoted = regPrice ?? closes.at(-1);
	if (quoted === undefined || !Number.isFinite(quoted) || quoted <= 0)
		return { ok: false, error: 'quote payload contained no positive price' };

	const last = closeSeries?.findLastIndex(
		(close) => close !== null && Number.isFinite(close) && close > 0
	);
	const seconds =
		regPrice !== undefined ? regTime : last === undefined || last < 0 ? null : timestamp?.[last];
	const observedAt =
		seconds != null && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 253402300799
			? Instant.fromEpochMillis(seconds * 1000)
			: null;

	const named = currencyRaw ?? undefined;
	const major = named === undefined ? undefined : MINOR[named];
	const price = major === undefined ? quoted : quoted / 100;
	const previous = prevClose ?? closes.at(-2);
	const volumes = positive(volumeSeries).slice(0, -1);
	const volume = volumes.at(-1);
	const prior = volumes.slice(0, -1).slice(-20);
	const average = prior.length > 0 ? prior.reduce((a, b) => a + b, 0) / prior.length : 0;
	const bars = (closeSeries ?? []).flatMap((close, i) =>
		close === null || !Number.isFinite(close) || close <= 0
			? []
			: [
					{
						close,
						high: highSeries?.[i] ?? null,
						low: lowSeries?.[i] ?? null,
						volume: volumeSeries?.[i] ?? null
					}
				]
	);

	return {
		ok: true,
		value: {
			...signalsOf(quoted, bars),
			price,
			observedAt,
			currency: major ?? named ?? null,
			change_pct:
				previous !== undefined && Number.isFinite(previous) && previous > 0
					? roundNumber(((quoted - previous) / previous) * 100)
					: null,
			volume_ratio: volume !== undefined && average > 0 ? roundNumber(volume / average) : null
		}
	};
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
