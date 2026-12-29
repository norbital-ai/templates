// Pure zero-runtime-dep appointment recovery validation, ownership, shift-day extraction, and pool rebooking planner.
import type { Instant } from '@norbital-ai/fuselage/pure';
import { rank, slotOf } from '../matching/+service.ts';
import { epochMs, type Point, type Pool, type Slot, type ZoneClock } from '../pool/+service.ts';

export function verifyOwnedAppointments(
	uniqueTargets: readonly string[],
	appointments: readonly { readonly provider: { readonly id: string } | null }[],
	myProviderIds: ReadonlySet<string>
): boolean {
	return (
		appointments.length === uniqueTargets.length &&
		appointments.every((a) => a.provider !== null && myProviderIds.has(a.provider.id))
	);
}

export function extractHeldShiftDays<P extends string, T extends string>(
	targets: readonly {
		readonly provider: { readonly id: P } | null;
		readonly status: string;
		readonly slot: { readonly start: T };
	}[]
): readonly { readonly provider: P; readonly start: T }[] | null {
	const held: { readonly provider: P; readonly start: T }[] = [];
	for (const a of targets) {
		if (a.provider === null || a.status !== 'scheduled') return null;
		held.push({ provider: a.provider.id, start: a.slot.start });
	}
	return held;
}

export type RebookingAppointment<
	A extends string = string,
	P extends string = string,
	B extends string = string
> = {
	readonly id: A;
	readonly revision: number;
	readonly number: string;
	readonly booking: B;
	readonly status: string;
	readonly provider: P | null;
	readonly unavailable_provider: P | null;
	readonly attention: string;
	readonly skill: string;
	readonly location: Point | null;
	readonly slot: { readonly start: Instant; readonly end: Instant | null };
};

export type RebookingRequest<
	A extends string = string,
	P extends string = string,
	B extends string = string
> = {
	readonly appointment: RebookingAppointment<A, P, B>;
	readonly start?: Instant | undefined;
	readonly provider?: P | null | undefined;
};

export type ValidatedRebooking<
	A extends string = string,
	P extends string = string,
	B extends string = string
> = {
	readonly rebooking: RebookingRequest<A, P, B>;
	readonly sameTime: boolean;
	readonly slot: Slot;
};

export type RebookingValidationError =
	| { readonly kind: 'rebook_not_scheduled' }
	| { readonly kind: 'start_in_past' }
	| { readonly kind: 'customer_change_window'; readonly hours: number }
	| { readonly kind: 'appointment_open_ended' };

export function validateRebooking<A extends string, P extends string, B extends string>(
	rebooking: RebookingRequest<A, P, B>,
	nowMs: number,
	freeChangeHours: number
):
	| { readonly ok: true; readonly plan: ValidatedRebooking<A, P, B> }
	| { readonly ok: false; readonly error: RebookingValidationError } {
	const { appointment: a, start } = rebooking;
	if (a.status !== 'scheduled') return { ok: false, error: { kind: 'rebook_not_scheduled' } };
	const targetStart = start ?? a.slot.start;
	if (epochMs(targetStart) <= nowMs) return { ok: false, error: { kind: 'start_in_past' } };
	const sameTime = targetStart === a.slot.start;
	const recovery =
		(a.unavailable_provider !== null && a.provider === null) ||
		a.attention === 'provider_inactive' ||
		a.provider === null;
	if (!sameTime && !recovery && epochMs(a.slot.start) < nowMs + freeChangeHours * 3_600_000) {
		return { ok: false, error: { kind: 'customer_change_window', hours: freeChangeHours } };
	}
	if (a.slot.end === null) return { ok: false, error: { kind: 'appointment_open_ended' } };
	const durationMinutes = Math.round((epochMs(a.slot.end) - epochMs(a.slot.start)) / 60_000);
	return {
		ok: true,
		plan: { rebooking, sameTime, slot: slotOf(targetStart, durationMinutes) }
	};
}

export type PlannedRebookingPick<
	A extends string = string,
	P extends string = string,
	B extends string = string
> = {
	readonly appointment: RebookingAppointment<A, P, B>;
	readonly provider: P;
	readonly providerName: string;
	readonly slot: Slot;
	readonly sameTime: boolean;
};

export function assignRebookingsInPool<A extends string, P extends string, B extends string>(
	plans: readonly ValidatedRebooking<A, P, B>[],
	pool: Pool<P, A>,
	clock: ZoneClock
):
	| { readonly ok: true; readonly picks: readonly PlannedRebookingPick<A, P, B>[] }
	| { readonly ok: false; readonly error: 'rebook_unavailable' } {
	const moving = new Set<string>(plans.map((p) => p.rebooking.appointment.id));
	const busy = pool.busy.filter((b) => !moving.has(b.id));
	const picks: PlannedRebookingPick<A, P, B>[] = [];
	for (const {
		rebooking: { appointment: a, provider },
		sameTime,
		slot
	} of plans) {
		const eligible = pool.providers.filter(
			(p) =>
				p.id !== a.unavailable_provider &&
				(provider == null ? !sameTime || p.id !== a.provider : p.id === provider)
		);
		const best = rank(
			{ skill: a.skill, slot, location: a.location, appointment: a.id },
			{ ...pool, providers: eligible, busy },
			clock,
			a.provider
		)[0];
		if (best === undefined) return { ok: false, error: 'rebook_unavailable' };
		busy.push({ kind: 'assigned', id: a.id, provider: best.provider, slot, location: a.location });
		picks.push({
			appointment: a,
			provider: best.provider,
			providerName: best.name,
			slot,
			sameTime
		});
	}
	return { ok: true, picks };
}
