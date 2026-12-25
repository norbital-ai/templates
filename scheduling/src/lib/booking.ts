import { DateTime, Effect, Result } from 'effect';
import {
	new_id,
	type WriteInput,
	type AutomationCtx,
	type Id,
	type Row,
	type StartInput
} from '@norbital-ai/fuselage';
import { loadPool, targetOf } from './dispatch.js';
import { formatInstant } from './format.js';
import { BOOKING_AHEAD, normalizeSkill, occurrences, planBooking } from './matching.js';

/**
 * Plan every occurrence before committing the booking, preferred providers, appointments, and
 * confirmation notice atomically. Portal intake attaches `also.request` so the request settles
 * inside the same commit.
 */
export const bookService = Effect.fnUntraced(function* (
	input: StartInput<'bookings_book'>,
	ctx: Pick<AutomationCtx, 'query' | 'create' | 'update' | 'transaction' | 'now' | 'tz' | 'refuse'>,
	also: {
		readonly id?: Id<'bookings'>;
		readonly request?: WriteInput<'booking_requests.update'>;
	} = {}
) {
	const preferred = input.preference === 'preferred' ? (input.providers ?? []) : [];
	if (input.preference === 'preferred' && preferred.length === 0)
		return yield* ctx.refuse('errors.preferred_provider_required', { field: 'providers' });
	if (DateTime.isLessThanOrEqualTo(DateTime.makeUnsafe(input.start), DateTime.makeUnsafe(ctx.now)))
		return yield* ctx.refuse('errors.start_in_past', { field: 'start' });
	const { customers, services } = yield* Effect.all(
		{
			customers: ctx.query.customers({
				name: 'default',
				where: { id: { eq: input.customer } },
				limit: 1
			}),
			services: ctx.query.services({
				name: 'default',
				where: { id: { eq: input.service } },
				limit: 1
			})
		},
		{ concurrency: 'unbounded' }
	);
	const customer = customers.rows[0] ?? null;
	const service = services.rows[0] ?? null;
	if (customer === null || service === null || !service.active)
		return yield* ctx.refuse('errors.customer_service_required');
	const starts = occurrences(
		input.start,
		input.repeat,
		input.appointments ?? BOOKING_AHEAD,
		ctx.tz
	);
	const address = input.address ?? customer.address;
	const location = input.address === undefined ? customer.location : (input.location ?? null);
	const firstStart = starts.at(0);
	const lastStart = starts.at(-1);
	if (firstStart === undefined || lastStart === undefined)
		return yield* ctx.refuse('errors.no_provider_for_occurrence', {
			field: 'start',
			values: { occurrence: 1 }
		});
	const pool = yield* loadPool(ctx, firstStart, lastStart, [location]);
	const wantSkill = normalizeSkill(service.skill);
	for (const id of preferred) {
		const p = pool.providers.find((row) => row.id === id);
		if (p === undefined)
			return yield* ctx.refuse('errors.provider_unavailable', { field: 'providers' });
		if (!p.skills.some((s) => normalizeSkill(s) === wantSkill))
			return yield* ctx.refuse('errors.provider_lacks_skill', {
				field: 'providers',
				values: { name: p.name }
			});
	}
	const plan = planBooking(
		{ skill: service.skill, minutes: service.duration_minutes, location },
		starts,
		pool,
		ctx.tz,
		preferred
	);
	if (plan.missing !== null)
		return yield* ctx.refuse('errors.no_provider_for_occurrence', {
			field: 'start',
			values: { occurrence: plan.missing + 1 }
		});
	const appointments = plan.appointments.map((a) => ({
		...a,
		provider: a.provider,
		address,
		location,
		skill: service.skill,
		attention: 'none' as const
	}));
	const firstAppointment = appointments.at(0);
	if (firstAppointment === undefined) return yield* ctx.refuse('errors.booking_not_created');
	const repeats =
		input.repeat === 'once'
			? ''
			: ` (${input.repeat}, ${appointments.length} appointments scheduled ahead)`;
	const when = formatInstant(firstAppointment.slot.start, ctx.tz);
	const firstRequest = also.request?.at(0);
	const requestId =
		firstRequest === undefined
			? undefined
			: typeof firstRequest.target === 'string'
				? firstRequest.target
				: firstRequest.target.id;
	// The runtime replays a retry of the same invocation. A later desk booking after
	// cancellation is a new intent, even for the same customer, service and time.
	// A portal request carries its own durable identity across separate runs.
	const options = requestId === undefined ? {} : { key: `book:request:${requestId}` };
	const { records } = yield* ctx.transaction(
		[
			ctx.create.bookings([
				{
					...(also.id === undefined ? {} : { id: also.id }),
					customer: customer.id,
					service: service.id,
					address,
					location,
					preference: input.preference,
					repeat: input.repeat,
					...(input.notes === undefined ? {} : { notes: input.notes }),
					preferred_providers: preferred.map((provider, i) => ({ provider, rank: i + 1 })),
					appointments
				}
			]),
			ctx.create.customer_notices([
				{
					customer: customer.id,
					subject: `Booking confirmed: ${service.name}, ${when}`,
					body: `Your ${service.name} is booked for ${when}${repeats} at ${address}. We will notify you if anything changes.`
				}
			]),
			...(also.request === undefined ? [] : [ctx.update.booking_requests(also.request)])
		],
		options
	);
	const booking = records.find((record) => record.model === 'bookings');
	if (booking === undefined) return yield* ctx.refuse('errors.booking_not_created');
	return {
		booking: booking.id,
		assigned: appointments.length,
		unassigned: 0
	};
});

/** Why a portal request was not booked, in words the desk reads: a refusal carries only its message key. */
const UNBOOKED: { readonly [key: string]: string } = {
	'errors.no_provider_for_occurrence': 'No qualified provider is free at the requested time.',
	'errors.start_in_past': 'The requested time has passed.',
	'errors.customer_service_required': 'The service is no longer offered.',
	'errors.provider_unavailable': 'The preferred provider is no longer active.',
	'errors.provider_lacks_skill': 'The preferred provider no longer offers this service.',
	'errors.schedule_too_large': 'Too many appointments around the requested time to check at once.'
};

/**
 * Books portal requests at the time each asks for, filing a customer record for a phone number not yet
 * known. Answers the ones no provider could take, each with the reason and its customer.
 */
export const bookRequests = Effect.fnUntraced(function* (
	requests: readonly Row<'booking_requests'>[],
	ctx: Pick<
		AutomationCtx,
		'query' | 'create' | 'update' | 'transaction' | 'geo' | 'now' | 'tz' | 'refuse'
	>
) {
	const phones = [...new Set(requests.map((r) => r.phone))];
	const quoteIds = [...new Set(requests.flatMap((r) => r.availability ?? []))];
	const read = yield* Effect.all(
		{
			customers: ctx.query.customers({
				name: 'default',
				where: { phone: { in: phones } },
				limit: phones.length + 1
			}),
			availability_requests: ctx.query.availability_requests({
				name: 'row',
				where: { id: { in: quoteIds } },
				limit: quoteIds.length + 1
			})
		},
		{ concurrency: 'unbounded' }
	);
	const known = new Map(read.customers.rows.map((c) => [c.phone, c]));
	const quotes = new Map(read.availability_requests.rows.map((q) => [q.id, q]));
	const unknown = new Map(
		requests.flatMap((r) => (known.has(r.phone) ? [] : [[r.phone, r] as const]))
	);
	const filed = yield* Effect.forEach(unknown.values(), (r) =>
		ctx.geo.search(r.address).pipe(
			Effect.catch((failure) => Effect.logWarning(failure).pipe(Effect.as([]))),
			Effect.map((hits) => ({
				id: new_id('customers'),
				name: r.name,
				phone: r.phone,
				email: r.email,
				address: r.address,
				location: hits[0]?.point ?? null
			}))
		)
	);
	if (filed.length > 0)
		yield* ctx.create.customers(filed, {
			key: `intake-customers:${filed
				.map((c) => c.phone)
				.sort()
				.join(',')}`
		});
	const customers = new Map([...known.values(), ...filed].map((c) => [c.phone, c]));
	const unbooked: {
		readonly request: Row<'booking_requests'>;
		readonly customer: Id<'customers'>;
		readonly reason: string;
	}[] = [];
	// in order: each booking holds its provider for the requests after it
	for (const request of requests) {
		const customer = customers.get(request.phone);
		if (customer === undefined) return yield* ctx.refuse('errors.customer_not_created');
		const quote = request.availability === null ? undefined : quotes.get(request.availability);
		const preferred = quote?.provider == null ? [] : [quote.provider];
		const location =
			quote?.location ?? (customer.address === request.address ? customer.location : null);
		const booking = new_id('bookings');
		const booked = yield* Effect.result(
			bookService(
				{
					customer: customer.id,
					service: request.service,
					preference: preferred.length > 0 ? 'preferred' : 'any',
					...(preferred.length === 0 ? {} : { providers: preferred }),
					address: request.address,
					...(location === null ? {} : { location }),
					start: request.start,
					repeat: request.repeat,
					...(request.notes === null ? {} : { notes: request.notes })
				},
				ctx,
				{
					id: booking,
					request: [
						{ target: targetOf(request), set: { status: 'booked', booking, outcome: null } }
					]
				}
			)
		);
		if (Result.isFailure(booked)) {
			const { message } = booked.failure;
			unbooked.push({ request, customer: customer.id, reason: UNBOOKED[message] ?? message });
		}
	}
	return { unbooked };
});
