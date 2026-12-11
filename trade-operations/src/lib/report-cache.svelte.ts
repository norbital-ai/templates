// Live-delta-driven client cache for Trade Operations reports and dashboard KPIs.
// Each report pairs a lightweight reactive `ctx.query(...)` watermark (kept alive in PageFuselage's
// SSE view cache across tab switches and Back navigation) with a typed, bounded session cache.
// Returning to a tab or tapping Back paints synchronously with zero network traffic when the
// watermark is unchanged, and refreshes automatically whenever an SSE delta advances the watermark.
import { Effect } from 'effect';
import { onDestroy, untrack } from 'svelte';
import { fork } from '@norbital-ai/ui/effect';
import type { PageContext } from '@norbital-ai/fuselage/page';

type CacheEntry<T> = {
	readonly value: T;
	readonly watermark: string | null;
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
	let state = $state<
		| { readonly kind: 'idle' }
		| { readonly kind: 'loading'; readonly key: string; readonly previous?: T }
		| { readonly kind: 'ready'; readonly key: string; readonly value: T }
		| {
				readonly kind: 'failed';
				readonly key: string;
				readonly error: unknown;
				readonly previous?: T;
		  }
	>({ kind: 'idle' });

	let destroyed = false;
	let runToken = 0;
	let inFlight: { token: number; key: string; watermark: string | null } | null = null;

	onDestroy(() => {
		destroyed = true;
		runToken++;
		inFlight = null;
	});

	$effect(() => {
		// Track ONLY the report key and live watermark. Everything else runs untracked so mutating
		// `state` or reading reactive props inside `load()` can never re-trigger this effect.
		const key = params.key();
		const watermark = params.watermark();
		untrack(() => {
			if (key === null) {
				runToken++;
				inFlight = null;
				if (state.kind !== 'idle') state = { kind: 'idle' };
				return;
			}
			const cached = cache.get(key);
			if (cached !== undefined) {
				if (watermark === null || cached.watermark === watermark) {
					if (state.kind !== 'ready' || state.key !== key || state.value !== cached.value) {
						state = { kind: 'ready', key, value: cached.value };
					}
					return;
				}
				if (cached.watermark === null) {
					cache.set(key, { value: cached.value, watermark });
					if (state.kind !== 'ready' || state.key !== key || state.value !== cached.value) {
						state = { kind: 'ready', key, value: cached.value };
					}
					return;
				}
			}

			// If the exact same key is already loading and only its initial watermark arrived (null -> w1),
			// stamp the in-flight watermark instead of restarting the request.
			if (inFlight !== null && inFlight.key === key) {
				if (watermark === null || inFlight.watermark === watermark) return;
				if (inFlight.watermark === null) {
					inFlight.watermark = watermark;
					return;
				}
			}

			const token = ++runToken;
			const previous = cached?.value;
			const flight = { token, key, watermark };
			inFlight = flight;
			state =
				previous === undefined ? { kind: 'loading', key } : { kind: 'loading', key, previous };
			const effect = params.load();
			fork(
				effect.pipe(
					Effect.tap((value) =>
						Effect.sync(() => {
							if (destroyed || token !== runToken) return;
							if (inFlight?.token === token) inFlight = null;
							cache.set(key, { value, watermark: flight.watermark });
							state = { kind: 'ready', key, value };
						})
					)
				),
				(error) => {
					if (destroyed || token !== runToken) return;
					if (inFlight?.token === token) inFlight = null;
					state =
						previous === undefined
							? { kind: 'failed', key, error }
							: { kind: 'failed', key, error, previous };
				}
			);
		});
	});

	return {
		get current() {
			if (state.kind === 'ready') return state.value;
			if (state.kind === 'loading' || state.kind === 'failed') return state.previous;
			const key = params.key();
			return key === null ? undefined : cache.get(key)?.value;
		},
		get loading() {
			return state.kind === 'loading' && state.previous === undefined;
		},
		get error() {
			return state.kind === 'failed' ? state.error : undefined;
		}
	};
}
