// What a report page worked out, held for the session. A report starts from a small live read (`from`, as text) and
// reads the rest once; it keeps a `mark` of that rest, which a small live read of the same rows (`now`) gives back while
// nothing behind it changed. Returning to it paints at once; a change behind it works it out again, and what was told
// stands meanwhile.
import { Effect } from 'effect';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { observe_once } from '@norbital-ai/ui/effect';
import type { PageContext } from '@norbital-ai/fuselage/page';

type Held<T> = { readonly value: T; readonly from: string };
export type ReportCache<T> = SvelteMap<string, Held<T>>;

export function createReportCache<T>(): ReportCache<T> {
	return new SvelteMap();
}
const keep = <T>(cache: ReportCache<T>, key: string, held: Held<T>) => {
	cache.delete(key);
	cache.set(key, held);
	while (cache.size > 24) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
};

export function viewerCacheKey(ctx: PageContext): string {
	return ctx.actor?.kind === 'member' ? ctx.actor.id : 'anon';
}

export function cachedReport<F, T extends { readonly mark: string }>(
	cache: ReportCache<T>,
	params: {
		/** Whose report, of what; `null` while there is none to tell. */
		readonly key: () => string | null;
		/** Its live first read; `undefined` while on its way. */
		readonly first: () => F | undefined;
		/** The mark of what the held report was worked out from, as it stands now; `undefined` while on its way. */
		readonly now: () => string | undefined;
		readonly load: (first: F) => Effect.Effect<T, unknown>;
	}
) {
	const held = $derived.by(() => {
		const key = params.key();
		return key === null ? undefined : cache.get(key);
	});
	const from = $derived.by(() => {
		const first = params.first();
		return first === undefined ? null : JSON.stringify(first);
	});
	// why it is worked out (again): first asked, a new first read, or a change behind it; one fiber each
	const due = $derived.by(() => {
		const key = params.key();
		if (key === null || from === null) return null;
		if (held?.from !== from) return JSON.stringify([key, from]);
		const now = params.now();
		return now === undefined || now === held.value.mark ? null : JSON.stringify([key, from, now]);
	});
	const request = observe_once(() => {
		if (due === null) return null;
		return untrack(() => {
			const key = params.key();
			const first = params.first();
			if (key === null || first === undefined) return null;
			const read = JSON.stringify(first);
			return params
				.load(first)
				.pipe(Effect.tap((value) => Effect.sync(() => keep(cache, key, { value, from: read }))));
		});
	});
	return {
		/** What was last worked out: it stands while it is worked out again, and gives way to why there is none. */
		get current() {
			return from === null || request.error !== undefined ? undefined : held?.value;
		},
		get error() {
			return request.error;
		},
		/** Being worked out (again). */
		get pending() {
			return due !== null;
		}
	};
}
