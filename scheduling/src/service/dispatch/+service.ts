// Pure zero-runtime-dep dispatch planning, route-matrix parsing, proposal recommendation, and provider alert partitioning service.
import type { Id, Instant, Where } from '@norbital-ai/fuselage';
import { closedSlot, legOf, rank } from '../matching/+service.ts';
import { epochMs, type Point, type Pool, type Slot, type ZoneClock } from '../pool/+service.ts';

/** Shift states still actively held by the provider (declined/lapsed days belong to recovery). */
export const HELD_SHIFT = { in: ['not_due', 'asked', 'confirmed'] } as const;

/** The read of the appointments to reassign or propose coverage for. */
export const appointmentsToMove = (where: Where<'appointments', 'dispatch'>) =>
	({ name: 'dispatch', where, limit: 500 }) as const;

/** Optimistic concurrency target for updates and deletes. */
export const targetOf = <I extends string>(row: { readonly id: I; readonly revision: number }) => ({
	id: row.id,
	revision: row.revision
});

/** WhatsApp JID derived from a phone number. */
export const whatsapp = (phone: string): string => `${phone.replace(/\D/g, '')}@s.whatsapp.net`;

export type RouteMatrixEntry = {
	readonly destinationIndex?: number | null | undefined;
	readonly duration?: string | null | undefined;
	readonly condition?: string | null | undefined;
};

/** Parses Google Routes matrix entries into rounded-up travel minutes per destination index. */
export function parseRouteMatrixMinutes(
	entries: readonly RouteMatrixEntry[],
	destinationCount: number
): (number | null)[] {
	const out: (number | null)[] = Array.from({ length: destinationCount }, () => null);
	for (const entry of entries) {
		if (entry.condition === 'ROUTE_EXISTS' && entry.duration != null) {
			const seconds = Number.parseFloat(entry.duration);
			const index = entry.destinationIndex ?? 0;
			if (Number.isFinite(seconds) && index >= 0 && index < destinationCount) {
				out[index] = Math.ceil(seconds / 60);
			}
		}
	}
	return out;
}

/** Collects newly learned route leg durations, skipping legs already cached in `known`. */
export function collectLearnedLegs(
	groups: readonly { readonly from: Point; readonly to: readonly Point[] }[],
	answers: readonly (readonly (number | null)[] | null | undefined)[],
	known: ReadonlyMap<string, number>
): readonly { readonly leg: string; readonly minutes: number }[] {
	const learned = new Map<string, number>();
	for (const [index, group] of groups.entries()) {
		for (const [destination, point] of group.to.entries()) {
			const key = legOf(group.from, point);
			const minutes = answers[index]?.[destination];
			if (key !== null && minutes != null && !known.has(key)) learned.set(key, minutes);
		}
	}
	return [...learned].map(([leg, minutes]) => ({ leg, minutes }));
}

export type AppointmentMoveLike<
	A extends string = Id<'appointments'>,
	P extends string = Id<'providers'>,
	B extends string = Id<'bookings'>,
	C extends string = Id<'customers'>
> = {
	readonly id: A;
	readonly provider: P | null;
	readonly revision: number;
	readonly number: string;
	readonly slot: {
		readonly start: Instant;
		readonly end: Instant | null;
	};
	readonly location: Point | null;
	readonly skill: string;
	readonly booking: {
		readonly id: B;
		readonly preference: string;
		readonly customer: C;
	} | null;
};

export type ReassignmentUpdate<A extends string, P extends string> = {
	readonly target: { readonly id: A; readonly revision: number };
	readonly set: {
		readonly provider: P | null;
		readonly shift_check: 'not_due';
		readonly shift_asked_at: null;
		readonly eta_minutes: null;
		readonly eta_checked_at: null;
		readonly attention: 'unassigned' | 'none';
	};
};

export type PreferredProviderNotice<A extends string, C extends string> = {
	readonly customer: C;
	readonly appointment: A;
	readonly number: string;
	readonly start: Instant;
	readonly providerName: string | null;
};

export function planReassignmentsInPool<
	A extends string,
	P extends string,
	B extends string,
	C extends string
>(
	appointments: readonly AppointmentMoveLike<A, P, B, C>[],
	pool: Pool<P, A>,
	clock: ZoneClock
): {
	readonly updates: readonly ReassignmentUpdate<A, P>[];
	readonly notices: readonly PreferredProviderNotice<A, C>[];
	readonly assigned: number;
	readonly unassigned: number;
} {
	const moving = new Set<string>(appointments.map((a) => a.id));
	const busy = pool.busy.filter((b) => !moving.has(b.id));
	const names = new Map(pool.providers.map((p) => [p.id, p.name]));
	const updates: ReassignmentUpdate<A, P>[] = [];
	const notices: PreferredProviderNotice<A, C>[] = [];
	let unassigned = 0;

	for (const a of appointments) {
		const slot = closedSlot(a.slot);
		if (slot === null) continue;
		const need = { skill: a.skill, slot, location: a.location, appointment: a.id };
		const providers = pool.providers.filter((p) => p.id !== a.provider);
		const best = rank(need, { ...pool, providers, busy }, clock)[0];
		if (best === undefined) unassigned += 1;
		else
			busy.push({
				kind: 'assigned',
				id: a.id,
				provider: best.provider,
				slot,
				location: a.location
			});
		updates.push({
			target: { id: a.id, revision: a.revision },
			set: {
				provider: best?.provider ?? null,
				shift_check: 'not_due',
				shift_asked_at: null,
				eta_minutes: null,
				eta_checked_at: null,
				attention: best === undefined ? 'unassigned' : 'none'
			}
		});
		if (best !== undefined && a.booking !== null && a.booking.preference === 'preferred') {
			notices.push({
				customer: a.booking.customer,
				appointment: a.id,
				number: a.number,
				start: a.slot.start,
				providerName: names.get(best.provider) ?? null
			});
		}
	}

	return { updates, notices, assigned: appointments.length - unassigned, unassigned };
}

export type RecommendationUpdate<A extends string, P extends string> = {
	readonly target: { readonly id: A; readonly revision: number };
	readonly set: {
		readonly shift_check?: 'no_response';
		readonly provider: null;
		readonly unavailable_provider: P | null;
		readonly proposed_provider: P | null;
		readonly proposed_slot: Slot | null;
		readonly attention: 'unassigned' | 'awaiting_approval';
		readonly eta_minutes: null;
		readonly eta_checked_at: null;
	};
};

export function planRecommendationsInPool<
	A extends string,
	P extends string,
	B extends string,
	C extends string
>(
	ordered: readonly (AppointmentMoveLike<A, P, B, C> & { readonly lapsed: boolean })[],
	pool: Pool<P, A>,
	clock: ZoneClock
): readonly RecommendationUpdate<A, P>[] {
	const moving = new Set<string>(ordered.map((a) => a.id));
	const busy = pool.busy.filter((b) => !moving.has(b.id));
	return ordered.flatMap((a) => {
		const slot = closedSlot(a.slot);
		if (slot === null) return [];
		const best = rank(
			{ skill: a.skill, slot, location: a.location, appointment: a.id },
			{ ...pool, providers: pool.providers.filter((p) => p.id !== a.provider), busy },
			clock
		)[0];
		if (best !== undefined)
			busy.push({
				kind: 'proposal',
				id: a.id,
				provider: best.provider,
				slot,
				location: a.location
			});
		return [
			{
				target: { id: a.id, revision: a.revision },
				set: {
					...(a.lapsed ? { shift_check: 'no_response' as const } : {}),
					provider: null,
					unavailable_provider: a.provider,
					proposed_provider: best?.provider ?? null,
					proposed_slot: best === undefined ? null : slot,
					attention: best === undefined ? ('unassigned' as const) : ('awaiting_approval' as const),
					eta_minutes: null,
					eta_checked_at: null
				}
			}
		];
	});
}

export function selectMovableAppointments<A extends string>(
	rows: readonly {
		readonly id: A;
		readonly skill: string;
		readonly slot: { readonly start: Instant; readonly end: Instant | null };
		readonly location: Point | null;
		readonly booking: { readonly preference: string } | null;
	}[],
	fromMs: number
): readonly {
	readonly appointment: A;
	readonly skill: string;
	readonly slot: Slot;
	readonly location: Point | null;
}[] {
	return rows
		.filter((a) => a.booking?.preference === 'any' && epochMs(a.slot.start) >= fromMs)
		.flatMap((a) => {
			const slot = closedSlot(a.slot);
			return slot === null
				? []
				: [{ appointment: a.id, skill: a.skill, slot, location: a.location }];
		});
}

export function partitionAlertTargets<A extends string, P extends string, U extends string>(
	rows: readonly {
		readonly id: A;
		readonly number: string;
		readonly address: string;
		readonly slot: { readonly start: Instant };
		readonly provider: {
			readonly id: P;
			readonly user: U | null;
			readonly phone: string;
		} | null;
	}[]
): {
	readonly linked: readonly {
		readonly id: A;
		readonly number: string;
		readonly address: string;
		readonly start: Instant;
		readonly providerId: P;
		readonly user: U;
	}[];
	readonly unlinked: readonly {
		readonly providerId: P;
		readonly phone: string;
		readonly items: readonly {
			readonly number: string;
			readonly start: Instant;
			readonly address: string;
		}[];
	}[];
} {
	const linked: {
		readonly id: A;
		readonly number: string;
		readonly address: string;
		readonly start: Instant;
		readonly providerId: P;
		readonly user: U;
	}[] = [];
	const unlinkedMap = new Map<
		P,
		{ phone: string; items: { number: string; start: Instant; address: string }[] }
	>();
	for (const a of [...rows].sort((x, y) => epochMs(x.slot.start) - epochMs(y.slot.start))) {
		const p = a.provider;
		if (p === null) continue;
		if (p.user !== null) {
			linked.push({
				id: a.id,
				number: a.number,
				address: a.address,
				start: a.slot.start,
				providerId: p.id,
				user: p.user
			});
			continue;
		}
		const entry = unlinkedMap.get(p.id) ?? { phone: p.phone, items: [] };
		entry.items.push({ number: a.number, start: a.slot.start, address: a.address });
		unlinkedMap.set(p.id, entry);
	}
	const unlinked = [...unlinkedMap.entries()].map(([providerId, { phone, items }]) => ({
		providerId,
		phone,
		items
	}));
	return { linked, unlinked };
}
