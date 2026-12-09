<script lang="ts">
	import { Clock, Duration, Effect, Queue, Schedule } from 'effect';
	import { attach } from '@norbital-ai/ui/effect';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { kilometres, type Point } from '../../lib/matching.js';
	import { providerLocation } from '../../lib/provider-location.svelte.js';

	let { ctx }: { ctx: PageContext } = $props();
	/** The shortest spacing between GPS writes. */
	const EVERY = Duration.minutes(2);
	/** A stationary provider still reports once a window, inside the 15-minute ETA freshness. */
	const ALIVE = Duration.minutes(10);
	/** Movement under about 50 m is GPS jitter, not travel. */
	const MOVED_KM = 0.05;
	const actor = $derived(ctx.actor);
	const me = $derived(
		actor?.kind === 'member'
			? ctx.query({
					providers: {
						output: 'provider',
						where: { user: { eq: actor.id } },
						fields: ['revision', 'name'],
						limit: 1
					}
				})
			: null
	);
	const provider = $derived(me?.current?.providers.rows[0]);
	const providerId = $derived(provider?.id);
	const geo = $derived(ctx.device?.geolocation?.api ?? navigator.geolocation);

	type PositionEvent =
		| { readonly kind: 'position'; readonly position: GeolocationPosition }
		| { readonly kind: 'error'; readonly error: GeolocationPositionError };

	function tracking(id: Id<'providers'>, api: Geolocation) {
		return attach(() =>
			Effect.gen(function* () {
				const positions = yield* Queue.unbounded<PositionEvent>();
				let sent = 0;
				let reported: Point | null = null;
				let watching: number | undefined;
				const arm = () => {
					if (watching !== undefined) api.clearWatch(watching);
					watching = api.watchPosition(
						(position) => Queue.offerUnsafe(positions, { kind: 'position', position }),
						(error) => Queue.offerUnsafe(positions, { kind: 'error', error }),
						{ enableHighAccuracy: true }
					);
				};
				const rearm = () => {
					if (watching === undefined) arm();
				};
				const back = () => {
					if (document.visibilityState === 'visible') rearm();
				};
				yield* Effect.acquireRelease(
					Effect.sync(() => {
						arm();
						document.addEventListener('visibilitychange', back);
					}),
					() =>
						Effect.sync(() => {
							if (watching !== undefined) api.clearWatch(watching);
							document.removeEventListener('visibilitychange', back);
							providerLocation.here = null;
						})
				);
				yield* Effect.forkScoped(Effect.repeat(Effect.sync(rearm), Schedule.spaced('5 seconds')));
				while (true) {
					const event = yield* Queue.take(positions);
					if (event.kind === 'error') {
						yield* Effect.logWarning(
							`Geolocation watch error (${event.error.code}): ${event.error.message}`
						);
						providerLocation.here = null;
						if (watching !== undefined) api.clearWatch(watching);
						watching = undefined;
						continue;
					}
					const here: Point = {
						lat: event.position.coords.latitude,
						lng: event.position.coords.longitude
					};
					providerLocation.here = here;
					const revision = provider?.id === id ? provider.revision : undefined;
					if (revision === undefined) continue;
					const now = yield* Clock.currentTimeMillis;
					const moved = reported === null || kilometres(reported, here) >= MOVED_KM;
					if (now - sent < Duration.toMillis(moved ? EVERY : ALIVE)) continue;
					sent = now;
					reported = here;
					yield* ctx
						.act({
							'providers.update': [{ target: { id, revision }, set: { last_location: here } }]
						})
						.pipe(
							Effect.tapCause(Effect.logWarning),
							Effect.catchTags({
								// Periodic GPS updates must not terminate the watcher on stale revisions or transient write failures.
								ActConflict: () => Effect.void,
								ActRefused: () => Effect.void,
								ActUnknown: () => Effect.void,
								ProtocolFailed: () => Effect.void
							})
						);
				}
			})
		);
	}

	const tracker = $derived(
		providerId === undefined || geo === undefined ? undefined : tracking(providerId, geo)
	);
</script>

<span hidden {@attach tracker}></span>
