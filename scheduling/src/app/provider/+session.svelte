<script lang="ts">
	import { Clock, Duration, Effect, Queue, Schedule } from 'effect';
	import { attach } from '@norbital-ai/ui/effect';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { kilometres, workingNow, type Point } from '../../service/matching/+service.ts';
	import { zoneClock } from '../../service/pool/io.ts';
	import { providerLocation } from '../../lib/provider-location.svelte.js';

	let { ctx }: { ctx: PageContext<'operations' | 'provider'> } = $props();
	const EVERY = Duration.minutes(2);
	const ALIVE = Duration.minutes(10);
	const MOVED_KM = 0.05;
	const actor = $derived(ctx.actor);
	const clock = $derived(ctx.clock('minute'));
	const today = $derived(ctx.clock('day').today);

	const me = $derived(
		actor?.kind === 'member'
			? ctx.query.providers({
					name: 'provider',
					where: { user: { eq: actor.id } },
					limit: 1
				})
			: null
	);
	const rules = $derived(
		actor?.kind === 'member' ? ctx.query.scheduling_settings({ name: 'provider', limit: 1 }) : null
	);
	const off = $derived(
		actor?.kind === 'member'
			? ctx.query.provider_time_off({
					name: 'default',
					where: {
						provider: { is: { user: { eq: actor.id } } },
						period: { overlaps: { from: today, to: today } }
					},
					limit: 1
				})
			: null
	);
	const provider = $derived(me?.current?.rows[0]);
	const providerId = $derived(provider?.id);
	const enabled = $derived(
		!me?.error &&
			rules?.current !== undefined &&
			!rules.error &&
			rules.current.rows[0]?.share_location !== false &&
			off?.current !== undefined &&
			!off.error &&
			off.current.rows.length === 0 &&
			provider !== undefined &&
			workingNow(provider, clock.now, zoneClock(ctx.tz))
	);
	const geo = $derived(ctx.device?.geolocation?.api ?? navigator.geolocation);

	type PositionEvent =
		| { readonly kind: 'position'; readonly position: GeolocationPosition }
		| { readonly kind: 'error'; readonly error: GeolocationPositionError }
		| { readonly kind: 'rearm'; readonly force: boolean };

	function tracking(id: Id<'providers'>, api: Geolocation) {
		return attach(() =>
			Effect.gen(function* () {
				const positions = yield* Queue.unbounded<PositionEvent>();
				let sent = 0;
				let reported: Point | null = null;
				let watching: number | undefined;
				const allowed = (now: number) =>
					enabled && provider?.id === id && workingNow(provider, now, zoneClock(ctx.tz));
				const armAt = (now: number) => {
					if (!allowed(now)) return;
					providerLocation.state = 'locating';
					if (watching !== undefined) api.clearWatch(watching);
					watching = api.watchPosition(
						(position) => Queue.offerUnsafe(positions, { kind: 'position', position }),
						(error) => Queue.offerUnsafe(positions, { kind: 'error', error }),
						{ enableHighAccuracy: true }
					);
				};
				const back = () => {
					if (document.visibilityState !== 'visible') return;
					Queue.offerUnsafe(positions, {
						kind: 'rearm',
						force: providerLocation.state === 'denied'
					});
				};
				const startNow = yield* Clock.currentTimeMillis;
				yield* Effect.acquireRelease(
					Effect.sync(() => {
						armAt(startNow);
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
				yield* Effect.forkScoped(
					Effect.repeat(
						Effect.sync(() => Queue.offerUnsafe(positions, { kind: 'rearm', force: false })),
						Schedule.spaced('5 seconds')
					)
				);
				while (true) {
					const event = yield* Queue.take(positions);
					const now = yield* Clock.currentTimeMillis;
					if (!allowed(now)) return;
					if (event.kind === 'rearm') {
						if (event.force || (watching === undefined && providerLocation.state !== 'denied'))
							armAt(now);
						continue;
					}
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
					yield* ctx.update
						.providers([{ target: { id, revision }, set: { last_location: here } }])
						.pipe(
							Effect.tapCause(Effect.logWarning),
							Effect.catchTags({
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
