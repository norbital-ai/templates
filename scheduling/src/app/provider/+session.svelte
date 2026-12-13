<script lang="ts">
	import { Clock, Duration, Effect, Queue, Schedule } from 'effect';
	import { attach } from '@norbital-ai/ui/effect';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { kilometres, workingNow, type Point } from '../../lib/matching.js';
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
						fields: ['revision', 'status', 'day_start', 'day_end', 'work_days'],
						limit: 1
					}
				})
			: null
	);
	const provider = $derived(me?.current?.providers.rows[0]);
	const providerId = $derived(provider?.id);
	const clock = $derived(ctx.clock('minute'));
	const today = $derived(ctx.clock('day').today);
	const rules = $derived(
		providerId === undefined
			? null
			: ctx.query({
					scheduling_settings: { output: 'provider', fields: ['share_location'], limit: 1 },
					provider_time_off: {
						where: {
							provider: { eq: providerId },
							period: { overlaps: { from: today, to: today } }
						},
						limit: 1
					}
				})
	);
	const enabled = $derived(
		!me?.error &&
			rules?.current !== undefined &&
			!rules.error &&
			rules.current.scheduling_settings.rows[0]?.share_location !== false &&
			rules.current.provider_time_off.rows.length === 0 &&
			provider !== undefined &&
			workingNow(provider, clock.now, ctx.tz)
	);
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
				const allowed = (now: number) =>
					enabled && provider?.id === id && workingNow(provider, now, ctx.tz);
				const arm = () => {
					if (!allowed(Date.now())) return;
					providerLocation.state = 'locating';
					if (watching !== undefined) api.clearWatch(watching);
					watching = api.watchPosition(
						(position) => Queue.offerUnsafe(positions, { kind: 'position', position }),
						(error) => Queue.offerUnsafe(positions, { kind: 'error', error }),
						{ enableHighAccuracy: true }
					);
				};
				const rearm = () => {
					if (watching === undefined && providerLocation.state !== 'denied') arm();
				};
				const back = () => {
					if (document.visibilityState !== 'visible') return;
					if (providerLocation.state === 'denied') arm();
					else rearm();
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
							providerLocation.state = 'paused';
						})
				);
				yield* Effect.forkScoped(Effect.repeat(Effect.sync(rearm), Schedule.spaced('5 seconds')));
				while (true) {
					const event = yield* Queue.take(positions);
					const now = yield* Clock.currentTimeMillis;
					if (!allowed(now)) return;
					if (event.kind === 'error') {
						yield* Effect.logWarning(
							`Geolocation watch error (${event.error.code}): ${event.error.message}`
						);
						providerLocation.here = null;
						if (watching !== undefined) api.clearWatch(watching);
						watching = undefined;
						providerLocation.state = event.error.code === 1 ? 'denied' : 'unavailable';
						continue;
					}
					if (!allowed(event.position.timestamp)) continue;
					providerLocation.state = 'sharing';
					const here: Point = {
						lat: event.position.coords.latitude,
						lng: event.position.coords.longitude
					};
					providerLocation.here = here;
					const revision = provider?.id === id ? provider.revision : undefined;
					if (revision === undefined) continue;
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
		!enabled || providerId === undefined || geo === undefined
			? undefined
			: tracking(providerId, geo)
	);
</script>

<span hidden {@attach tracker}></span>
