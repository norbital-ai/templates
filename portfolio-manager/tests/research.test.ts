import { Effect, Option } from 'effect';
import { expect, it } from '@effect/vitest';
import type { Json } from '@norbital-ai/fuselage';
import { FacilityFailure, Unavailable } from '@norbital-ai/fuselage/errors';
import { readPage, search, type Reader } from '../src/lib/portfolio/market.ts';

const page = (url: string, text: string) => ({ url, title: null, text });

type ScriptedBrowser = {
	readonly pages: Record<string, string | 'unavailable' | 'failure'>;
	readonly linksBySelector: Record<string, Json>;
};

const scriptedBrowser = ({ pages, linksBySelector }: ScriptedBrowser): Reader['browser'] => ({
	navigate: (url) => {
		const entry = pages[url];
		if (entry === undefined || entry === 'unavailable') {
			return Effect.fail(new Unavailable({ facility: 'browser', reason: 'not available' }));
		}
		if (entry === 'failure') {
			return Effect.fail(new FacilityFailure({ kind: 'timeout', message: 'timeout' }));
		}
		return Effect.succeed(page(url, entry));
	},
	evaluate: (script) => {
		for (const [selector, result] of Object.entries(linksBySelector)) {
			if (script.includes(selector)) return Effect.succeed(result);
		}
		return Effect.succeed([]);
	}
});

const web: Reader['web'] = {
	read: (url) => Effect.succeed(page(url, `plain   read of ${url}`))
};

it.effect('searches Bing first and reads each valid HTTP result', () =>
	Effect.gen(function* () {
		const log: string[] = [];
		const reader: Reader = {
			browser: scriptedBrowser({
				pages: {
					'https://www.bing.com/search?q=ACME%20stock%20news': 'results',
					'https://news.example/acme': 'Acme   won a large order.'
				},
				linksBySelector: {
					'li.b_algo h2 a': [
						{ title: 'Acme wins a contract', url: 'https://news.example/acme' },
						{ title: 'Blocked script', url: 'javascript:alert(1)' },
						{ title: '', url: 'https://news.example/empty' }
					]
				}
			}),
			web
		};
		expect(yield* search(reader, 'ACME stock news', 3, log)).toEqual([
			{
				label: 'Acme wins a contract',
				url: 'https://news.example/acme',
				text: 'Acme won a large order.'
			}
		]);
		expect(log[0]).toBe('search bing "ACME stock news": 1 result(s)');
	})
);

it.effect(
	'falls back from Bing FacilityFailure to DuckDuckGo and then to Mojeek on invalid payload',
	() =>
		Effect.gen(function* () {
			const ddgLog: string[] = [];
			const ddgReader: Reader = {
				browser: scriptedBrowser({
					pages: {
						'https://www.bing.com/search?q=ACME': 'failure',
						'https://html.duckduckgo.com/html/?q=ACME': 'results',
						'https://ddg.example/acme': 'DuckDuckGo article body.'
					},
					linksBySelector: {
						'a.result__a': [{ title: 'DDG story', url: 'https://ddg.example/acme' }]
					}
				}),
				web
			};
			expect(yield* search(ddgReader, 'ACME', 2, ddgLog)).toEqual([
				{ label: 'DDG story', url: 'https://ddg.example/acme', text: 'DuckDuckGo article body.' }
			]);
			expect(ddgLog[0]).toContain('search bing "ACME": navigation failed');

			const mojeekLog: string[] = [];
			const mojeekReader: Reader = {
				browser: scriptedBrowser({
					pages: {
						'https://www.bing.com/search?q=ACME': 'results',
						'https://html.duckduckgo.com/html/?q=ACME': 'results',
						'https://www.mojeek.com/search?q=ACME': 'results',
						'https://mojeek.example/acme': 'Mojeek article body.'
					},
					linksBySelector: {
						'li.b_algo h2 a': 'not-an-array',
						'a.result__a': [],
						'ul.results-standard h2 a': [
							{ title: 'Mojeek story', url: 'https://mojeek.example/acme' }
						]
					}
				}),
				web
			};
			expect(yield* search(mojeekReader, 'ACME', 2, mojeekLog)).toEqual([
				{ label: 'Mojeek story', url: 'https://mojeek.example/acme', text: 'Mojeek article body.' }
			]);
			expect(mojeekLog).toContain('search bing "ACME": invalid result payload');
		})
);

it.effect(
	'returns empty when browser is unavailable, falls back to web.read, and refuses non-HTTP URLs',
	() =>
		Effect.gen(function* () {
			const log: string[] = [];
			const reader: Reader = {
				browser: scriptedBrowser({ pages: {}, linksBySelector: {} }),
				web
			};
			expect(yield* search(reader, 'stock market today', 3, log)).toEqual([]);
			expect(log).toEqual(['search "stock market today": no browser']);
			expect(yield* readPage(reader, 'https://ir.example')).toEqual(
				Option.some('plain read of https://ir.example')
			);
			expect(yield* readPage(reader, 'javascript:alert(1)')).toEqual(Option.none());
		})
);
