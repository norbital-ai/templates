import { Effect } from 'effect';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { observe_once } from '@norbital-ai/ui/effect';
import type { PageContext } from '@norbital-ai/fuselage/page';

type Held<T> = { readonly value: T; readonly from: string };

const keep = <T>(cache: SvelteMap<string, Held<T>>, key: string, held: Held<T>) => {
	cache.delete(key);
	cache.set(key, held);
	while (cache.size > 24) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
};

/**
 * How many rows a read matches, their revisions and their latest change: what a report is worked out again for. An
 * approved change keeps the time it was written, so only the revisions tell that it counts now.
 */
export const CHANGES = { count: true, sum: ['revision'], max: ['updated_at'] } as const;

/** Several live reads as one: every answer once the last has come, and the first failure. */
export const together = (
	reads: readonly { readonly current: unknown; readonly error: unknown }[]
) => ({
	get current() {
		return reads.every((read) => read.current !== undefined)
			? reads.map((read) => read.current)
			: undefined;
	},
	get error() {
		return reads.find((read) => read.error !== undefined)?.error;
	}
});

export function viewerCacheKey(ctx: PageContext): string {
	return ctx.actor?.kind === 'member' ? ctx.actor.id : 'anon';
}

export function cachedReport<F, T>(params: {
	readonly key: () => string | null;
	readonly first: () => F | undefined;
	readonly load: (first: F) => Effect.Effect<T, unknown>;
}) {
	const cache = new SvelteMap<string, Held<T>>();
	const held = $derived.by(() => {
		const key = params.key();
		return key === null ? undefined : cache.get(key);
	});
	const from = $derived.by(() => {
		const first = params.first();
		return first === undefined ? null : JSON.stringify(first);
	});
	const due = $derived.by(() => {
		const key = params.key();
		return key === null || from === null || held?.from === from
			? null
			: JSON.stringify([key, from]);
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
		get current() {
			return from === null || request.error !== undefined ? undefined : held?.value;
		},
		get error() {
			return request.error;
		},
		get pending() {
			return due !== null;
		}
	};
}
