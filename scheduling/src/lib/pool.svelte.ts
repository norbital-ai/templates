import type { Id } from '@norbital-ai/fuselage';
import type { PageContextFor } from '@norbital-ai/fuselage/page';
import { driveRequest, poolOf, poolRequest, withDrive } from '../service/pool/+service.ts';
import { lookups, type Point } from '../service/matching/+service.ts';
import { zoneClock } from '../service/pool/io.ts';

/** The pool as the page sees it now. Past its read caps it refuses, as `loadPool` does, rather than leave out a hold. */
export function livePool(
	ctx: Pick<
		PageContextFor<{
			query: {
				scheduling_settings: 'default';
				providers: 'matching';
				appointments: 'dispatch';
				provider_time_off: 'row';
				drive_times: 'default';
			};
		}>,
		'query' | 't'
	>,
	window: () => { readonly from: string; readonly to: string } | null,
	spots: () => readonly (Point | null)[] | null,
	zone: () => string
) {
	const read = $derived.by(() => {
		const w = window();
		const z = zone();
		if (w === null) return null;
		const request = poolRequest(w.from, w.to, zoneClock(z));
		return {
			w,
			z,
			scheduling_settings: ctx.query.scheduling_settings(request.scheduling_settings),
			providers: ctx.query.providers(request.providers),
			appointments: ctx.query.appointments(request.appointments),
			provider_time_off: ctx.query.provider_time_off(request.provider_time_off)
		};
	});
	const tooLarge = $derived(
		read !== null &&
			[read.providers, read.appointments, read.provider_time_off].some(
				({ current }) => current !== undefined && current.next !== null
			)
	);
	const pool = $derived.by(() => {
		if (read === null || tooLarge) return undefined;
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
					zoneClock(read.z)
				);
	});
	const legs = $derived.by(() => {
		const s = spots();
		return pool === undefined || read === null || s === null
			? undefined
			: lookups(pool, s, zoneClock(read.z));
	});
	const drive = $derived(
		legs === undefined || legs.length === 0 ? null : ctx.query.drive_times(driveRequest(legs))
	);
	return {
		get current() {
			if (pool === undefined || legs === undefined) return undefined;
			if (drive === null) return withDrive(pool, []);
			return drive.current === undefined ? undefined : withDrive(pool, drive.current.rows);
		},
		get providers() {
			return pool?.providers;
		},
		get error() {
			return (
				read?.scheduling_settings.error ??
				read?.providers.error ??
				read?.appointments.error ??
				read?.provider_time_off.error ??
				drive?.error ??
				(tooLarge ? { message: ctx.t('errors.schedule_too_large') } : undefined)
			);
		}
	};
}

/** The pool a new booking picks its start from, read beside the customer and the service it is for. */
export function bookingPool(
	ctx: Pick<
		PageContextFor<{
			query: {
				scheduling_settings: 'default';
				providers: 'matching';
				appointments: 'dispatch';
				provider_time_off: 'row';
				drive_times: 'default';
				customers: 'default';
				services: 'matching';
			};
		}>,
		'query' | 't'
	>,
	input: () => {
		readonly from: string;
		readonly to: string;
		readonly customer: Id<'customers'> | null;
		readonly service: Id<'services'> | null;
		readonly customLocation: Point | null;
		readonly hasCustomAddress: boolean;
	} | null,
	zone: () => string
) {
	const from = $derived(input()?.from ?? null);
	const to = $derived(input()?.to ?? null);
	const customerId = $derived(input()?.customer ?? null);
	const serviceId = $derived(input()?.service ?? null);
	const customers = $derived(
		customerId === null
			? null
			: ctx.query.customers({ name: 'default', where: { id: { eq: customerId } }, limit: 1 })
	);
	const services = $derived(
		serviceId === null
			? null
			: ctx.query.services({ name: 'matching', where: { id: { eq: serviceId } }, limit: 1 })
	);
	const customer = $derived(customers?.current?.rows[0] ?? null);
	const service = $derived(services?.current?.rows[0] ?? null);
	const siteLocation = $derived.by(() => {
		const params = input();
		if (params === null) return null;
		return params.hasCustomAddress ? params.customLocation : (customer?.location ?? null);
	});
	const pool = livePool(
		ctx,
		() => (from === null || to === null ? null : { from, to }),
		() =>
			customers?.current === undefined || services?.current === undefined ? null : [siteLocation],
		zone
	);
	return {
		get current() {
			return pool.current;
		},
		get customer() {
			return customer;
		},
		get service() {
			return service;
		},
		get siteLocation() {
			return siteLocation;
		},
		get providers() {
			return pool.providers;
		},
		get error() {
			return customers?.error ?? services?.error ?? pool.error;
		}
	};
}
