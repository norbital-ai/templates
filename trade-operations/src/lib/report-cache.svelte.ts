// Live-delta-driven client cache for Trade Operations reports and dashboard KPIs.
// Each report pairs a lightweight reactive `ctx.query(...)` watermark (kept alive in PageFuselage's
// SSE view cache across tab switches and Back navigation) with a typed, bounded session cache.
// Returning to a tab or tapping Back paints synchronously with zero network traffic when the
// watermark is unchanged, and refreshes automatically whenever an SSE delta advances the watermark.
import { Effect } from 'effect';
import { untrack } from 'svelte';
import { observe_once } from '@norbital-ai/ui/effect';
import type { PageContext } from '@norbital-ai/fuselage/page';

type CacheEntry<T> = {
	readonly value: T;
	readonly watermark: string;
};

export type ReportCache<T> = {
	readonly get: (key: string) => CacheEntry<T> | undefined;
	readonly set: (key: string, entry: CacheEntry<T>) => void;
};

export function createReportCache<T>(maxEntries = 24): ReportCache<T> {
	const store = new Map<string, CacheEntry<T>>();
	return {
		get: (key) => store.get(key),
		set: (key, entry) => {
			store.delete(key);
			store.set(key, entry);
			while (store.size > maxEntries) {
				const oldest = store.keys().next().value;
				if (oldest === undefined) break;
				store.delete(oldest);
			}
		}
	};
}

export function viewerCacheKey(ctx: PageContext): string {
	return ctx.actor?.kind === 'member' ? ctx.actor.id : 'anon';
}

/** Stable string signature for an aggregate `{ count, max }` or row-revision watermark query. */
export function watermarkOf(value: unknown): string | null {
	return value === undefined ? null : JSON.stringify(value);
}

export type CachedReportState<T> = {
	readonly current: T | undefined;
	readonly loading: boolean;
	readonly error: unknown;
};

export function cachedReport<T>(
	cache: ReportCache<T>,
	params: {
		readonly key: () => string | null;
		readonly watermark: () => string | null;
		readonly load: () => Effect.Effect<T, unknown>;
	}
): CachedReportState<T> {
	// Each selection owns its fiber, even when the new selection is a cache hit.
	const selection = $derived.by(() => {
		const key = params.key();
		if (key === null) return null;
		const watermark = params.watermark();
		const held = cache.get(key);
		return { key, watermark, held, hit: held?.watermark === watermark ? held : undefined };
	});
	const request = observe_once(() => {
		const selected = selection;
		if (!selected || selected.hit) return null;
		const { key, watermark } = selected;
		return untrack(params.load).pipe(
			Effect.map((value) => {
				if (watermark !== null && selection === selected) cache.set(key, { value, watermark });
				return { selected, value };
			}),
			Effect.mapError((error) => ({ selected, error }))
		);
	});
	return {
		get current() {
			if (selection?.hit) return selection.hit.value;
			const answer = request.current;
			// what was told before something behind it changed stands until it is read again, or cannot be
			if (answer?.selected === selection) return answer.value;
			return selection?.watermark != null && this.error === undefined
				? selection.held?.value
				: undefined;
		},
		get loading() {
			return (
				selection !== null &&
				!selection.hit &&
				this.current === undefined &&
				this.error === undefined
			);
		},
		get error() {
			const failure = request.error;
			return failure?.selected === selection ? failure.error : undefined;
		}
	};
}
