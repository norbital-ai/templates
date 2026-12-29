// Thin ctx/Effect booking creation and portal intake conversion adapter.
import { Effect, Result } from 'effect';
import {
	new_id,
	type AutomationCtx,
	type Id,
	type Row,
	type StartInput,
	type WriteInput
} from '@norbital-ai/fuselage';
import { targetOf } from '../dispatch/+service.ts';
import { loadPool } from '../dispatch/io.ts';
import { BOOKING_AHEAD, occurrences, planBooking, type Point } from '../matching/+service.ts';
import { formatCustomerNotice, zoneClock } from '../pool/io.ts';
import {
	bookingTransactionOptions,
	bookingValidationRefusal,
	buildBookingCreatePayload,
	buildBookingInputFromRequest,
	describeUnbookedReason,
	preferredProvidersOf,
	resolveBookingPlace,
	validateBookingRequest,
	validatePreferredProviders
} from './+service.ts';

const loadCustomerAndService = Effect.fnUntraced(function* (
	input: StartInput<'bookings_book'>,
	ctx: Pick<AutomationCtx, 'query' | 'refuse'>
) {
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
	return { customer, service };
});

const planOccurrences = Effect.fnUntraced(function* (
	input: StartInput<'bookings_book'>,
	preferred: readonly Id<'providers'>[],
	service: { readonly skill: string; readonly duration_minutes: number },
	address: string,
	location: Point | null,
	ctx: Pick<AutomationCtx, 'query' | 'tz' | 'now' | 'refuse'>
) {
	const starts = occurrences(
		input.start,
		input.repeat,
		input.appointments ?? BOOKING_AHEAD,
		zoneClock(ctx.tz)
	);
	const firstStart = starts.at(0);
	const lastStart = starts.at(-1);
	if (firstStart === undefined || lastStart === undefined)
		return yield* ctx.refuse('errors.no_provider_for_occurrence', {
			field: 'start',
			values: { occurrence: 1 }
		});
	const pool = yield* loadPool(ctx, firstStart, lastStart, [location]);
	const prefCheck = validatePreferredProviders(preferred, pool.providers, service.skill);
	if (!prefCheck.ok) {
		return prefCheck.error.kind === 'provider_unavailable'
			? yield* ctx.refuse('errors.provider_unavailable', { field: 'providers' })
			: yield* ctx.refuse('errors.provider_lacks_skill', {
					field: 'providers',
					values: { name: prefCheck.error.name }
				});
	}
	const plan = planBooking(
		{ skill: service.skill, minutes: service.duration_minutes, location },
		starts,
		pool,
		zoneClock(ctx.tz),
		preferred
	);
	if (plan.missing !== null)
		return yield* ctx.refuse('errors.no_provider_for_occurrence', {
			field: 'start',
			values: { occurrence: plan.missing + 1 }
		});
	return plan.appointments.map((a) => ({
		...a,
		provider: a.provider,
		address,
		location,
		skill: service.skill,
		attention: 'none' as const
	}));
});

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
	const preferred = preferredProvidersOf(input.preference, input.providers);
	const reqCheck = validateBookingRequest({
		preference: input.preference,
		providers: preferred,
		start: input.start,
		now: ctx.now
	});
	if (!reqCheck.ok) {
		const refusal = bookingValidationRefusal(reqCheck.error);
		return yield* ctx.refuse(refusal.message, { field: refusal.field });
	}
	const { customer, service } = yield* loadCustomerAndService(input, ctx);
	const { address, location } = resolveBookingPlace(input, customer);
	const appointments = yield* planOccurrences(input, preferred, service, address, location, ctx);
	const firstAppointment = appointments.at(0);
	if (firstAppointment === undefined) return yield* ctx.refuse('errors.booking_not_created');
	const { records } = yield* ctx.transaction(
		[
			ctx.create.bookings([
				buildBookingCreatePayload({
					id: also.id,
					customer: customer.id,
					service: service.id,
					address,
					location,
					preference: input.preference,
					repeat: input.repeat,
					notes: input.notes,
					preferred,
					appointments
				})
			]),
			ctx.create.customer_notices([
				{
					customer: customer.id,
					...formatCustomerNotice(
						{
							kind: 'booking_confirmed',
							service: service.name,
							start: firstAppointment.slot.start,
							address,
							repeat: input.repeat,
							count: appointments.length
						},
						ctx.tz
					)
				}
			]),
			...(also.request === undefined ? [] : [ctx.update.booking_requests(also.request)])
		],
		bookingTransactionOptions(also.request)
	);
	const booking = records.find((record) => record.model === 'bookings');
	if (booking === undefined) return yield* ctx.refuse('errors.booking_not_created');
	return { booking: booking.id, assigned: appointments.length };
});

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
		const booking = new_id('bookings');
		const booked = yield* Effect.result(
			bookService(buildBookingInputFromRequest(request, customer, quote), ctx, {
				id: booking,
				request: [{ target: targetOf(request), set: { status: 'booked', booking, outcome: null } }]
			})
		);
		if (Result.isFailure(booked)) {
			unbooked.push({
				request,
				customer: customer.id,
				reason: describeUnbookedReason(booked.failure.message)
			});
		}
	}
	return { unbooked };
});
