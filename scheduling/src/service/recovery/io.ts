// Thin ctx/Effect adapter for provider shift ownership, shift replies, customer lookup, and pooled rebooking.
import { Effect } from 'effect';
import type {
	AutomationCtx,
	CreateInput,
	Id,
	Instant,
	Row,
	StartInput,
	WriteInput
} from '@norbital-ai/fuselage';
import { targetOf } from '../dispatch/+service.ts';
import { dayOf, loadPool, settingsOf } from '../dispatch/io.ts';
import { epochMs } from '../pool/+service.ts';
import { formatCustomerNotice, zoneClock } from '../pool/io.ts';
import {
	assignRebookingsInPool,
	extractHeldShiftDays,
	validateRebooking,
	verifyOwnedAppointments,
	type ValidatedRebooking
} from './+service.ts';

/** Verify that the member who triggered a provider shift automation owns every target appointment. */
export const ownAppointments = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query' | 'starter' | 'refuse'>,
	targets: readonly Id<'appointments'>[]
) {
	const user = ctx.starter?.id ?? null;
	if (user === null) return yield* ctx.refuse('errors.unreadable', { field: 'targets' });
	const uniqueTargets = [...new Set(targets)];
	const { appointments, providers } = yield* Effect.all(
		{
			appointments: ctx.query.appointments({
				name: 'provider',
				where: { id: { in: uniqueTargets } },
				limit: uniqueTargets.length + 1,
				omit: ['unavailable_provider', 'booking']
			}),
			providers: ctx.query.providers({ name: 'default', where: { user: { eq: user } }, limit: 1 })
		},
		{ concurrency: 'unbounded' }
	);
	const mine = new Set(providers.rows.map((p) => p.id));
	if (!verifyOwnedAppointments(uniqueTargets, appointments.rows, mine))
		return yield* ctx.refuse('errors.unreadable', { field: 'targets' });
});

/** Every scheduled appointment each target's provider holds on the target's local day, in one read. */
const sameDays = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query' | 'tz' | 'refuse'>,
	targets: readonly {
		readonly provider: { readonly id: Id<'providers'> } | null;
		readonly status: string;
		readonly slot: { readonly start: Instant };
	}[]
) {
	const held = extractHeldShiftDays(targets);
	if (held === null) return yield* ctx.refuse('errors.no_shift');
	const { rows, next } = yield* ctx.query.appointments({
		name: 'provider',
		where: {
			status: { eq: 'scheduled' },
			or: held.map((a) => ({
				provider: { eq: a.provider },
				slot: { overlaps: dayOf(a.start, ctx.tz) }
			}))
		},
		limit: 500,
		omit: ['provider', 'unavailable_provider', 'booking']
	});
	if (next !== null) return yield* ctx.refuse('errors.schedule_too_large');
	return rows;
});

/** Records one answer to the day's shift check on every scheduled appointment of the targets' providers. */
export const answerShift = (shift_check: 'confirmed' | 'declined') =>
	function* (
		{ targets }: { readonly targets: readonly Id<'appointments'>[] },
		ctx: Pick<AutomationCtx, 'query' | 'update' | 'tz' | 'refuse'>
	) {
		const uniqueTargets = [...new Set(targets)];
		const { rows } = yield* ctx.query.appointments({
			name: 'provider',
			where: { id: { in: uniqueTargets } },
			limit: uniqueTargets.length + 1,
			omit: ['unavailable_provider', 'booking']
		});
		if (rows.length !== uniqueTargets.length)
			return yield* ctx.refuse('errors.unreadable', { field: 'targets' });
		const day = yield* sameDays(ctx, rows);
		if (day.length > 0)
			yield* ctx.update.appointments(
				day.map((row) => ({ target: targetOf(row), set: { shift_check } }))
			);
	};

/** The customer of each booking, read once for every notice a run files. */
export const customersOf = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query'>,
	bookings: readonly Id<'bookings'>[]
) {
	const ids = [...new Set(bookings)];
	if (ids.length === 0) return new Map<Id<'bookings'>, Id<'customers'>>();
	const { rows } = yield* ctx.query.bookings({
		name: 'row',
		where: { id: { in: ids } },
		limit: ids.length
	});
	return new Map(rows.map((b) => [b.id, b.customer]));
});

/** One appointment to replan: optionally at a new start, or onto one named provider. */
export type Rebooking = {
	readonly appointment: Row<'appointments'>;
	readonly start?: Instant | undefined;
	readonly provider?: StartInput<'appointments_rebook'>['provider'];
};

const refuseValidationError = (
	ctx: Pick<AutomationCtx, 'refuse'>,
	error: Extract<ReturnType<typeof validateRebooking>, { readonly ok: false }>['error']
) => {
	switch (error.kind) {
		case 'rebook_not_scheduled':
			return ctx.refuse('errors.rebook_not_scheduled');
		case 'start_in_past':
			return ctx.refuse('errors.start_in_past', { field: 'start' });
		case 'customer_change_window':
			return ctx.refuse('errors.customer_change_window', { values: { hours: error.hours } });
		case 'appointment_open_ended':
			return ctx.refuse('errors.appointment_open_ended');
	}
};

/**
 * Recheck availability and travel before reassigning or rescheduling appointments. One pool plans
 * them all, each pick held for the next, so two appointments never take one provider at once.
 */
export const planRebookings = Effect.fnUntraced(function* (
	rebookings: readonly Rebooking[],
	ctx: Pick<AutomationCtx, 'query' | 'tz' | 'now' | 'refuse'>
) {
	const { free_change_hours } = yield* settingsOf(ctx);
	const nowMs = epochMs(ctx.now);
	const plans: ValidatedRebooking<Id<'appointments'>, Id<'providers'>, Id<'bookings'>>[] = [];
	for (const rebooking of rebookings) {
		const checked = validateRebooking(rebooking, nowMs, free_change_hours);
		if (!checked.ok) return yield* refuseValidationError(ctx, checked.error);
		plans.push(checked.plan);
	}
	const starts = plans.map((p) => p.slot.start).sort((x, y) => epochMs(x) - epochMs(y));
	const first = starts.at(0);
	const last = starts.at(-1);
	if (first === undefined || last === undefined) return { updates: [], notices: [] };
	const pool = yield* loadPool(
		ctx,
		first,
		last,
		plans.map((p) => p.rebooking.appointment.location)
	);
	const customers = yield* customersOf(
		ctx,
		plans.map((p) => p.rebooking.appointment.booking)
	);
	const assigned = assignRebookingsInPool(plans, pool, zoneClock(ctx.tz));
	if (!assigned.ok) return yield* ctx.refuse('errors.rebook_unavailable');
	const updates: Extract<WriteInput<'appointments.update'>, readonly unknown[]>[number][] = [];
	const notices: CreateInput<'customer_notices'>[] = [];
	for (const pick of assigned.picks) {
		updates.push({
			target: targetOf(pick.appointment),
			set: {
				provider: pick.provider,
				slot: pick.slot,
				attention: 'none',
				proposed_provider: null,
				proposed_slot: null
			}
		});
		const customer = customers.get(pick.appointment.booking);
		if (customer === undefined) continue;
		notices.push({
			customer,
			appointment: pick.appointment.id,
			...formatCustomerNotice(
				{
					kind: 'appointment_rebooked',
					number: pick.appointment.number,
					start: pick.slot.start,
					provider: pick.providerName,
					sameTime: pick.sameTime
				},
				ctx.tz
			)
		});
	}
	return { updates, notices };
});
