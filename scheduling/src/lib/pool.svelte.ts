import type { PageContext } from '@norbital-ai/fuselage/page';
import { driveRequest, poolOf, poolRequest, withDrive } from './dispatch.js';
import { lookups, type Point } from './matching.js';

/**
 * Reactive page-level matching pool: loads providers, occupied appointments, time off, scheduling
 * settings, and then cached Google Routes legs for the candidate stops.
 */
export function livePool(
	ctx: Pick<PageContext, 'query'>,
	window: () => {
		readonly from: string;
		readonly to: string;
		readonly spots: readonly (Point | null)[];
	} | null,
	zone: () => string
) {
	const read = $derived.by(() => {
		const w = window();
		const z = zone();
		if (w === null) return null;
		const request = poolRequest(w.from, w.to, z);
		return {
			w,
			z,
			scheduling_settings: ctx.query.scheduling_settings(request.scheduling_settings),
			providers: ctx.query.providers(request.providers),
			appointments: ctx.query.appointments(request.appointments),
			provider_time_off: ctx.query.provider_time_off(request.provider_time_off)
		};
	});
	const pool = $derived.by(() => {
		if (read === null) return undefined;
		const scheduling_settings = read.scheduling_settings.current;
		const providers = read.providers.current;
		const appointments = read.appointments.current;
		const provider_time_off = read.provider_time_off.current;
		return scheduling_settings === undefined ||
			providers === undefined ||
			appointments === undefined ||
			provider_time_off === undefined
			? undefined
			: poolOf(
					{ scheduling_settings, providers, appointments, provider_time_off },
					read.w.from,
					read.w.to,
					read.z
				);
	});
	const legs = $derived(
		pool === undefined || read === null ? undefined : lookups(pool, read.w.spots, read.z)
	);
	const drive = $derived(
		legs === undefined || legs.length === 0 ? null : ctx.query.drive_times(driveRequest(legs))
	);
	return {
		get current() {
			if (pool === undefined || legs === undefined) return undefined;
			if (drive === null) return withDrive(pool, []);
			return drive.current === undefined ? undefined : withDrive(pool, drive.current.rows);
		},
		get error() {
			return (
				read?.scheduling_settings.error ??
				read?.providers.error ??
				read?.appointments.error ??
				read?.provider_time_off.error ??
				drive?.error
			);
		}
	};
}
