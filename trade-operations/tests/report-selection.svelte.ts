import {
	cachedReport,
	createReportCache,
	type CachedReportState
} from '../src/lib/report-cache.svelte.js';
import type { Effect } from 'effect';
import { flushSync } from 'svelte';

export function reportSelection(load: () => Effect.Effect<string, string>) {
	const cache = createReportCache<string>();
	cache.set('A', { watermark: '1', value: 'cached A' });
	let key = $state('A');
	let revision = $state<string | null>('1');
	let result: CachedReportState<string> | undefined;
	const dispose = $effect.root(() => {
		result = cachedReport(cache, { key: () => key, watermark: () => revision, load });
	});
	flushSync();
	return {
		dispose,
		select(next: string, watermark: string | null) {
			flushSync(() => {
				key = next;
				revision = watermark;
			});
		},
		get current() {
			return result?.current;
		},
		get error() {
			return result?.error;
		}
	};
}
