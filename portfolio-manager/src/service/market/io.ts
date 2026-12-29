// Thin ctx/Effect browser and web I/O adapter for market research reads and web search.
import { Effect, Option, Result, Schema } from 'effect';
import type { AutomationCtx } from '@norbital-ai/fuselage';
import { isSafeHttpUrl, type Read } from './+service.ts';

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

type Engine = (typeof ENGINES)[number];

const decodeLinks = Schema.decodeUnknownResult(
	Schema.Array(Schema.Struct({ title: Schema.String, url: Schema.String }))
);

const searchEngine = Effect.fnUntraced(function* (
	reader: Reader,
	engine: Engine,
	query: string,
	keep: number,
	log: string[]
) {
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
		return { kind: 'no_browser' as const };
	}
	if (opened === 'failed') {
		log.push(`search ${engine.name} "${query}": navigation failed`);
		return { kind: 'empty' as const };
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
		return { kind: 'empty' as const };
	}
	const decoded = decodeLinks(evaluated.value);
	if (Result.isFailure(decoded)) {
		yield* Effect.logWarning(
			`search ${engine.name} link decode failed for "${query}"`,
			decoded.failure
		);
		log.push(`search ${engine.name} "${query}": invalid result payload`);
		return { kind: 'empty' as const };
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
	return { kind: 'pages' as const, pages };
});

export const search = Effect.fnUntraced(function* (
	reader: Reader,
	query: string,
	keep: number,
	log: string[]
) {
	for (const engine of ENGINES) {
		const result = yield* searchEngine(reader, engine, query, keep, log);
		if (result.kind === 'no_browser') return [];
		if (result.kind === 'pages' && result.pages.length > 0) return result.pages;
	}
	return [];
});
