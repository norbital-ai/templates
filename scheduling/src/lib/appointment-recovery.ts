import { DateTime, Duration, Effect } from 'effect';
import type {
	WriteInput,
	AutomationCtx,
	CreateInput,
	Id,
	Instant,
	Row,
	StartInput
} from '@norbital-ai/fuselage';
import { dayOf, loadPool, settingsOf, targetOf } from './dispatch.js';
import { epochMs, formatInstant } from './format.js';
import { rank, slotOf, type Slot } from './matching.js';

/**
 * Verify that the member who triggered a provider shift automation owns every target appointment.
 */
export const ownAppointments = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query' | 'trigger' | 'refuse'>,
	targets: readonly Id<'appointments'>[]
) {
	const by = ctx.trigger;
	const user = by.kind === 'person' && by.actor.kind === 'member' ? by.actor.id : null;
	if (user === null) return yield* ctx.refuse('errors.unreadable', { field: 'targets' });
	const { appointments, providers } = yield* Effect.all(
		{
			appointments: ctx.query.appointments({
				name: 'provider',
				where: { id: { in: targets } },
				limit: targets.length + 1,
				omit: ['unavailable_provider', 'booking']
			}),
			providers: ctx.query.providers({ name: 'default', where: { user: { eq: user } }, limit: 1 })
		},
		{ concurrency: 'unbounded' }
	);
	const mine = new Set(providers.rows.map((p) => p.id));
	if (
		appointments.rows.length !== new Set(targets).size ||
		appointments.rows.some((a) => a.provider === null || !mine.has(a.provider.id))
	)
		return yield* ctx.refuse('errors.unreadable', { field: 'targets' });
});

/** Records one answer to the day's shift check on every scheduled appointment of the targets' providers. */
export const answerShift = (shift_check: 'confirmed' | 'declined') =>
	function* (
		{ targets }: { readonly targets: readonly Id<'appointments'>[] },
		ctx: Pick<AutomationCtx, 'query' | 'update' | 'tz' | 'refuse'>
	) {
		const { rows } = yield* ctx.query.appointments({
			name: 'provider',
			where: { id: { in: targets } },
			limit: targets.length + 1,
			omit: ['unavailable_provider', 'booking']
		});
		if (rows.length !== targets.length)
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

/** Every scheduled appointment each target's provider holds on the target's local day, in one read. */
const sameDays = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query' | 'tz' | 'refuse'>,
	targets: readonly {
		readonly provider: { readonly id: Id<'providers'> } | null;
		readonly status: string;
		readonly slot: { readonly start: Instant };
	}[]
) {
	const held: { readonly provider: Id<'providers'>; readonly start: Instant }[] = [];
	for (const a of targets) {
		if (a.provider === null || a.status !== 'scheduled')
			return yield* ctx.refuse('errors.no_shift');
		held.push({ provider: a.provider.id, start: a.slot.start });
	}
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

/** One appointment to replan: optionally at a new start, or onto one named provider. */
export type Rebooking = {
	readonly appointment: Row<'appointments'>;
	readonly start?: Instant | undefined;
	readonly provider?: StartInput<'appointments_rebook'>['provider'];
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
	const plans: {
		readonly rebooking: Rebooking;
		readonly sameTime: boolean;
		readonly slot: Slot;
	}[] = [];
	for (const rebooking of rebookings) {
		const { appointment: a, start } = rebooking;
		if (a.status !== 'scheduled') return yield* ctx.refuse('errors.rebook_not_scheduled');
		const targetStart = start ?? a.slot.start;
		if (
			DateTime.isLessThanOrEqualTo(DateTime.makeUnsafe(targetStart), DateTime.makeUnsafe(ctx.now))
		)
			return yield* ctx.refuse('errors.start_in_past', { field: 'start' });
		const sameTime = targetStart === a.slot.start;
		const recovery =
			(a.unavailable_provider !== null && a.provider === null) ||
			a.attention === 'provider_inactive' ||
			a.provider === null;
		if (
			!sameTime &&
			!recovery &&
			DateTime.isLessThan(
				DateTime.makeUnsafe(a.slot.start),
				DateTime.add(DateTime.makeUnsafe(ctx.now), { hours: free_change_hours })
			)
		)
			return yield* ctx.refuse('errors.customer_change_window', {
				values: { hours: free_change_hours }
			});
		if (a.slot.end === null) return yield* ctx.refuse('errors.appointment_open_ended');
		const slot = slotOf(
			targetStart,
			Duration.toMinutes(
				DateTime.distance(DateTime.makeUnsafe(a.slot.start), DateTime.makeUnsafe(a.slot.end))
			)
		);
		plans.push({ rebooking, sameTime, slot });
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
	const moving = new Set<string>(plans.map((p) => p.rebooking.appointment.id));
	const busy = pool.busy.filter((b) => !moving.has(b.id));
	const updates: Extract<WriteInput<'appointments.update'>, readonly unknown[]>[number][] = [];
	const notices: CreateInput<'customer_notices'>[] = [];
	for (const {
		rebooking: { appointment: a, provider },
		sameTime,
		slot
	} of plans) {
		const eligible = pool.providers.filter(
			(p) =>
				p.id !== a.unavailable_provider &&
				(provider === undefined ? !sameTime || p.id !== a.provider : p.id === provider)
		);
		const best = rank(
			{ skill: a.skill, slot, location: a.location, appointment: a.id },
			{ ...pool, providers: eligible, busy },
			ctx.tz,
			a.provider
		)[0];
		if (best === undefined) return yield* ctx.refuse('errors.rebook_unavailable');
		busy.push({ id: a.id, provider: best.provider, slot, location: a.location });
		updates.push({
			target: targetOf(a),
			set: {
				provider: best.provider,
				slot,
				attention: 'none',
				proposed_provider: null,
				proposed_slot: null
			}
		});
		const customer = customers.get(a.booking);
		if (customer === undefined) continue;
		const when = formatInstant(slot.start, ctx.tz);
		notices.push({
			customer,
			appointment: a.id,
			subject: sameTime
				? `Updated provider for your appointment on ${when}`
				: `Appointment ${a.number} rescheduled`,
			body: `${best.name} is scheduled for appointment ${a.number} on ${when}. Contact us if you need another time.`
		});
	}
	return { updates, notices };
});
