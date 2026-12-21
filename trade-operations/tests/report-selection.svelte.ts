import { cachedReport, createReportCache } from '../src/lib/report-cache.svelte.js';
import type { Effect } from 'effect';
import { flushSync } from 'svelte';

export type Worked = { readonly mark: string; readonly value: string };
type Inputs = { key?: string | null; first?: string | undefined; now?: string | undefined };

export function reportSelection(load: (first: string) => Effect.Effect<Worked, string>) {
	const cache = createReportCache<Worked>();
	let key = $state<string | null>('A');
	let first = $state<string | undefined>(undefined);
	let now = $state<string | undefined>(undefined);
	let result: ReturnType<typeof cachedReport<string, Worked>> | undefined;
	const dispose = $effect.root(() => {
		result = cachedReport(cache, { key: () => key, first: () => first, now: () => now, load });
	});
	flushSync();
	return {
		dispose,
		set(next: Inputs) {
			flushSync(() => {
				if ('key' in next && next.key !== undefined) key = next.key;
				if ('first' in next) first = next.first;
				if ('now' in next) now = next.now;
			});
		},
		get current() {
			return result?.current?.value;
		},
		get error() {
			return result?.error;
		},
		get pending() {
			return result?.pending;
		}
	};
}
