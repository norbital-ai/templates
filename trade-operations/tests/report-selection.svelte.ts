import { cachedReport, createReportCache } from '../src/lib/report-cache.svelte.js';
import type { Effect } from 'effect';
import { flushSync } from 'svelte';

type Inputs = { key?: string | null; first?: string | undefined };

export function reportSelection(load: (first: string) => Effect.Effect<string, string>) {
	const cache = createReportCache<string>();
	let key = $state<string | null>('A');
	let first = $state<string | undefined>(undefined);
	let result: ReturnType<typeof cachedReport<string, string>> | undefined;
	const dispose = $effect.root(() => {
		result = cachedReport(cache, { key: () => key, first: () => first, load });
	});
	flushSync();
	return {
		dispose,
		set(next: Inputs) {
			flushSync(() => {
				if ('key' in next && next.key !== undefined) key = next.key;
				if ('first' in next) first = next.first;
			});
		},
		get current() {
			return result?.current;
		},
		get error() {
			return result?.error;
		},
		get pending() {
			return result?.pending;
		}
	};
}
