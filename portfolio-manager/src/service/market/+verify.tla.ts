// Direct-import formal verification of Portfolio Manager market citation, URL hygiene, and ticker/signal service.
import {
	NEWS_URL,
	QUOTE_SOURCE,
	QUOTE_URL,
	RATES_SOURCE,
	RATES_URL,
	cite,
	isSafeHttpUrl,
	movementOf,
	numbered,
	parseHeadlines,
	parseQuote,
	parseRates,
	providerName,
	quoteSymbol,
	signalsOf,
	sourceOf,
	unlinked
} from './+service.ts';

type CitationCase = 'valid' | 'missing_marker' | 'cross_index';
type CurrencyCase = 'USD' | 'GBp';

let citationCase: CitationCase = 'valid';
let currencyCase: CurrencyCase = 'USD';
let ratioCase: 0 | 1 | 2 | 3 = 1;

export function setMarketCases(c: CitationCase, cur: CurrencyCase, r: 0 | 1 | 2 | 3) {
	citationCase = c;
	currencyCase = cur;
	ratioCase = r;
}

/** Citation isolation rejects uncited or out-of-scope indices; quote/rate/RSS parsers enforce strict hygiene. */
export function marketServiceContractsHold() {
	if (
		!isSafeHttpUrl(RATES_URL('USD')) ||
		!isSafeHttpUrl(QUOTE_URL('AAPL')) ||
		!isSafeHttpUrl(NEWS_URL('AAPL'))
	) {
		return false;
	}
	if (isSafeHttpUrl('javascript:alert(1)')) return false;
	if (providerName('https://finance.yahoo.com/quote/AAPL') !== QUOTE_SOURCE.publisher) return false;
	if (providerName('https://open.er-api.com/v6/latest/USD') !== RATES_SOURCE.publisher)
		return false;

	const src = sourceOf({ label: 'Earnings', url: 'https://www.reuters.com/a', text: 'Beat' });
	if (src.publisher !== 'reuters.com' || !numbered([src]).includes('[1] reuters.com')) return false;

	const text =
		citationCase === 'valid'
			? 'Revenue rose per [1].'
			: citationCase === 'missing_marker'
				? 'Revenue rose without citation.'
				: 'Revenue rose per [2].';
	const cited = cite(text, [src, undefined]);
	if (citationCase === 'valid') {
		if (cited === null || cited.sources.length !== 1) return false;
		if (!unlinked(cited.text).includes('reuters.com')) return false;
	} else if (cited !== null) {
		return false;
	}

	if (quoteSymbol('700 HK') !== '0700.HK' || quoteSymbol('D05 SP') !== 'D05.SI') return false;

	const ratio = ratioCase === 0 ? 0.4 : ratioCase === 1 ? 1.0 : ratioCase === 2 ? 1.5 : 2.5;
	const move = movementOf(ratio);
	if (ratioCase === 0 && move !== 'quiet') return false;
	if (ratioCase === 1 && move !== 'normal') return false;
	if (ratioCase === 2 && move !== 'active') return false;
	if (ratioCase === 3 && move !== 'surge') return false;

	const rates = parseRates(JSON.stringify({ result: 'success', rates: { SGD: 1.25 } }), 'USD');
	if (
		!rates.ok ||
		rates.value.get('USD') !== 1 ||
		Math.abs((rates.value.get('SGD') ?? 0) - 0.8) > 1e-9
	) {
		return false;
	}

	const quotePayload = JSON.stringify({
		chart: {
			result: [
				{
					meta: {
						currency: currencyCase,
						regularMarketPrice: currencyCase === 'GBp' ? 250 : 100,
						regularMarketTime: 1700000000,
						previousClose: currencyCase === 'GBp' ? 200 : 100
					},
					indicators: {
						quote: [{ close: [100, 102], high: [103, 104], low: [99, 100], volume: [1000, 2000] }]
					}
				}
			]
		}
	});
	const parsedQuote = parseQuote(quotePayload);
	if (!parsedQuote.ok) return false;
	if (
		currencyCase === 'GBp' &&
		(parsedQuote.value.currency !== 'GBP' || parsedQuote.value.price !== 2.5)
	) {
		return false;
	}
	if (
		currencyCase === 'USD' &&
		(parsedQuote.value.currency !== 'USD' || parsedQuote.value.price !== 100)
	) {
		return false;
	}

	const sig = signalsOf(100, [{ close: 100, high: 105, low: 95, volume: 1000 }]);
	if (sig.rsi !== null) return false;

	const headlines = parseHeadlines(
		'<rss><item><title>ACME Q1 &amp; Results</title><link>https://reuters.com/acme</link></item><item><title>Bad</title><link>javascript:x</link></item></rss>',
		4
	);
	return headlines.length === 1 && headlines[0]?.title === 'ACME Q1 & Results';
}
