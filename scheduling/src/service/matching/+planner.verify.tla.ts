// Direct-import formal verification of Scheduling slot planning, ranking, rebalancing, and rebooking (`./+service.ts`).
import { Instant, PlainDate, PlainTime } from '@norbital-ai/fuselage/pure';
import { UTC_CLOCK, type Pool, type Provider } from '../pool/+service.ts';
import {
	availableSlots,
	bookingSlots,
	bookingWindow,
	candidatesFor,
	closedSlot,
	improve,
	legsOf,
	lookups,
	occurrences,
	openSlots,
	planBooking,
	proposal,
	rank,
	rebookingSlots,
	rebookingWindow,
	refusal,
	routes,
	slotOf,
	workingNow
} from './+service.ts';

const LOC_A = { lat: 1.3, lng: 103.8 } as const;
const LOC_B = { lat: 1.35, lng: 103.85 } as const;
const NOW = Instant.make('2026-06-15T07:00:00.000Z');
const START_09 = Instant.make('2026-06-15T09:00:00.000Z');
const DAY = PlainDate.make('2026-06-15');

let hasBusy = false;
let repeatMode: 'once' | 'weekly' = 'once';

export function setPlannerCase(busy: boolean, repeat: 'once' | 'weekly') {
	hasBusy = busy;
	repeatMode = repeat;
}

/** High-level scheduling planner, slot generation, rebooking, and route rebalancing stay sound and conflict-free. */
export function matchingPlannerContractsHold() {
	const dayStart = PlainTime.parse('09:00');
	const dayEnd = PlainTime.parse('12:00');
	if (dayStart === undefined || dayEnd === undefined) return false;

	const p1: Provider<string> = {
		id: 'p1',
		name: 'Alice',
		skills: ['plumbing'],
		home_location: LOC_A,
		work_days: ['mon'],
		day_start: dayStart,
		day_end: dayEnd,
		status: 'active'
	};
	const p2: Provider<string> = {
		id: 'p2',
		name: 'Bob',
		skills: ['plumbing'],
		home_location: LOC_B,
		work_days: ['mon'],
		day_start: dayStart,
		day_end: dayEnd,
		status: 'active'
	};

	const slot09 = slotOf(START_09, 60);
	const closed = closedSlot({ start: slot09.start, end: slot09.end });
	if (closed === null || closedSlot({ start: slot09.start, end: null }) !== null) return false;
	if (!workingNow(p1, START_09, UTC_CLOCK) || workingNow(p1, NOW, UTC_CLOCK)) return false;

	const pool: Pool<string, string> = {
		providers: [p1, p2],
		busy: hasBusy
			? [{ kind: 'assigned', id: 'a1', provider: 'p1', slot: slot09, location: LOC_B }]
			: [],
		off: [],
		slotIntervalMinutes: 60,
		bufferMinutes: 15
	};

	if (
		hasBusy &&
		refusal(p1, { skill: 'plumbing', slot: slot09, location: LOC_A }, pool, UTC_CLOCK) !== 'booked'
	) {
		return false;
	}
	const ranked = rank({ skill: 'plumbing', slot: slot09, location: LOC_A }, pool, UTC_CLOCK);
	if (ranked.length !== (hasBusy ? 1 : 2)) return false;

	const occs = occurrences(START_09, repeatMode, 2, UTC_CLOCK);
	if (occs.length !== (repeatMode === 'once' ? 1 : 2)) return false;

	const planned = planBooking(
		{ skill: 'plumbing', minutes: 60, location: LOC_A },
		occs,
		pool,
		UTC_CLOCK
	);
	if (planned.missing !== null || planned.appointments.length !== occs.length) return false;

	const opens = openSlots(
		p2,
		{ skill: 'plumbing', minutes: 60, location: LOC_B },
		[DAY],
		pool,
		UTC_CLOCK,
		NOW
	);
	if ((opens[0]?.starts.length ?? 0) === 0) return false;

	const avail = availableSlots(
		{ skill: 'plumbing', minutes: 60, location: LOC_A },
		[DAY],
		pool,
		UTC_CLOCK,
		NOW,
		repeatMode,
		2
	);
	if ((avail[0]?.starts.length ?? 0) === 0) return false;

	const bWin = bookingWindow(
		{ from: DAY, days: 1, repeat: repeatMode, appointments: 2 },
		UTC_CLOCK
	);
	if (bWin.days.length !== 1) return false;

	const bSlots = bookingSlots(
		{ location: LOC_A },
		{ skill: 'plumbing', duration_minutes: 60, active: true },
		{ preference: { mode: 'any' }, repeat: repeatMode, appointments: 2 },
		[DAY],
		pool,
		UTC_CLOCK,
		NOW
	);
	if ('key' in bSlots || bSlots.length !== 1 || bSlots[0]?.day !== DAY) return false;
	const expectedStarts = avail[0]?.starts ?? [];
	const gotStarts = bSlots[0]?.starts ?? [];
	if (gotStarts.length === 0 || gotStarts.length !== expectedStarts.length) return false;
	for (let i = 0; i < gotStarts.length; i += 1) {
		if (gotStarts[i] !== expectedStarts[i]) return false;
	}

	const bSlotsPref = bookingSlots(
		{ location: LOC_B },
		{ skill: 'plumbing', duration_minutes: 60, active: true },
		{ preference: { mode: 'preferred', providers: ['p2'] }, repeat: 'once', appointments: 1 },
		[DAY],
		pool,
		UTC_CLOCK,
		NOW
	);
	if (
		'key' in bSlotsPref ||
		bSlotsPref.length !== 1 ||
		(bSlotsPref[0]?.starts.length ?? 0) !== (opens[0]?.starts.length ?? 0)
	) {
		return false;
	}

	const inactiveRefusal = bookingSlots(
		{ location: LOC_A },
		{ skill: 'plumbing', duration_minutes: 60, active: false },
		{ preference: { mode: 'any' }, repeat: repeatMode, appointments: 2 },
		[DAY],
		pool,
		UTC_CLOCK,
		NOW
	);
	if (!('key' in inactiveRefusal) || inactiveRefusal.key !== 'errors.customer_service_required') {
		return false;
	}
	const emptyPrefRefusal = bookingSlots(
		{ location: LOC_A },
		{ skill: 'plumbing', duration_minutes: 60, active: true },
		{ preference: { mode: 'preferred', providers: [] }, repeat: repeatMode, appointments: 2 },
		[DAY],
		pool,
		UTC_CLOCK,
		NOW
	);
	if (
		!('key' in emptyPrefRefusal) ||
		emptyPrefRefusal.key !== 'errors.preferred_provider_required'
	) {
		return false;
	}
	const missingProvRefusal = bookingSlots(
		{ location: LOC_A },
		{ skill: 'plumbing', duration_minutes: 60, active: true },
		{
			preference: { mode: 'preferred', providers: ['p_missing'] },
			repeat: repeatMode,
			appointments: 2
		},
		[DAY],
		pool,
		UTC_CLOCK,
		NOW
	);
	if (!('key' in missingProvRefusal) || missingProvRefusal.key !== 'errors.provider_unavailable') {
		return false;
	}
	const skillRefusal = bookingSlots(
		{ location: LOC_A },
		{ skill: 'electrical', duration_minutes: 60, active: true },
		{ preference: { mode: 'preferred', providers: ['p1'] }, repeat: repeatMode, appointments: 2 },
		[DAY],
		pool,
		UTC_CLOCK,
		NOW
	);
	if (
		!('key' in skillRefusal) ||
		skillRefusal.key !== 'errors.provider_lacks_skill' ||
		skillRefusal.values.name !== 'Alice'
	) {
		return false;
	}

	const rWin = rebookingWindow(DAY, 1, UTC_CLOCK);
	if (rWin.from > rWin.to) return false;

	const rematch = {
		id: 'a1',
		slot: slot09,
		skill: 'plumbing',
		location: LOC_B,
		provider: 'p1',
		unavailable_provider: 'p1'
	};
	const rSlots = rebookingSlots(rematch, [DAY], pool, UTC_CLOCK, NOW);
	if ((rSlots[0]?.starts.length ?? 0) === 0) return false;

	const cands = candidatesFor(rematch, undefined, pool, UTC_CLOCK);
	if (cands.some((c) => c.provider === 'p1')) return false;

	const prop = proposal(
		{ skill: 'plumbing', slot: slot09, location: LOC_B, appointment: 'a1' },
		['plumbing'],
		{ ...pool, providers: [p2] },
		UTC_CLOCK,
		NOW
	);
	if (prop === null || prop.provider !== 'p2') return false;

	const rts = routes(pool, UTC_CLOCK);
	if (hasBusy && rts[0] !== undefined && legsOf(rts[0], LOC_A).length !== 1) return false;
	if (lookups(pool, [LOC_A], UTC_CLOCK).length === 0) return false;

	const imp = improve(
		pool,
		hasBusy ? [{ appointment: 'a1', skill: 'plumbing', slot: slot09, location: LOC_B }] : [],
		UTC_CLOCK,
		2
	);
	return imp.after <= imp.before;
}
