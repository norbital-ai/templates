// Direct-import formal verification of Scheduling `src/service/recovery/+service.ts`.
// Proves ownership checks, shift-day extraction, free-change window vs recovery bypass,
// unavailable-provider exclusion, and collision-free sequential rebooking across one pool.
import { Instant, PlainTime } from '@norbital-ai/fuselage/pure';
import { UTC_CLOCK, epochMs, type Pool } from '../pool/+service.ts';
import {
	assignRebookingsInPool,
	extractHeldShiftDays,
	validateRebooking,
	verifyOwnedAppointments,
	type RebookingAppointment
} from './+service.ts';

type CaseKind = 'normal_early' | 'normal_late' | 'recovery_late' | 'same_time';
type ProviderCount = 1 | 2;

let caseKind: CaseKind = 'normal_early';
let providerCount: ProviderCount = 2;

export function setRecoveryCase(c: CaseKind, p: ProviderCount) {
	caseKind = c;
	providerCount = p;
}

const T_08 = Instant.make('2026-06-15T08:00:00.000Z');
const T_09 = Instant.make('2026-06-15T09:00:00.000Z');
const T_10 = Instant.make('2026-06-15T10:00:00.000Z');
const T_11 = Instant.make('2026-06-15T11:00:00.000Z');
const DAY_START = PlainTime.parse('08:00');
const DAY_END = PlainTime.parse('18:00');

const makePool = (
	count: ProviderCount,
	dayStart: PlainTime,
	dayEnd: PlainTime
): Pool<'p1' | 'p2', 'a1' | 'a2'> => ({
	providers: [
		{
			id: 'p1',
			name: 'Alice',
			skills: ['clean'],
			home_location: null,
			work_days: ['mon'],
			day_start: dayStart,
			day_end: dayEnd,
			status: 'active'
		},
		...(count === 2
			? [
					{
						id: 'p2' as const,
						name: 'Bob',
						skills: ['clean'],
						home_location: null,
						work_days: ['mon'],
						day_start: dayStart,
						day_end: dayEnd,
						status: 'active'
					}
				]
			: [])
	],
	busy: [],
	off: [],
	bufferMinutes: 15
});

/** Ownership, shift-day checks, change-window vs recovery bypass, and non-overlapping rebooking hold. */
export function recoveryServiceContractsHold() {
	if (DAY_START === undefined || DAY_END === undefined) return false;
	const mine = new Set(['p1']);
	if (!verifyOwnedAppointments(['a1'], [{ provider: { id: 'p1' } }], mine)) return false;
	if (verifyOwnedAppointments(['a1'], [{ provider: { id: 'p2' } }], mine)) return false;
	if (verifyOwnedAppointments(['a1', 'a2'], [{ provider: { id: 'p1' } }], mine)) return false;

	const held = extractHeldShiftDays([
		{ provider: { id: 'p1' }, status: 'scheduled', slot: { start: T_09 } }
	]);
	if (held === null || held.length !== 1) return false;
	if (
		extractHeldShiftDays([{ provider: null, status: 'scheduled', slot: { start: T_09 } }]) !== null
	) {
		return false;
	}

	const isRecovery = caseKind === 'recovery_late';
	const appt: RebookingAppointment<'a1' | 'a2', 'p1' | 'p2', 'b1'> = {
		id: 'a1',
		revision: 1,
		number: 'APT-1',
		booking: 'b1',
		status: 'scheduled',
		provider: isRecovery ? null : 'p1',
		unavailable_provider: isRecovery ? 'p1' : null,
		attention: isRecovery ? 'unassigned' : 'none',
		skill: 'clean',
		location: null,
		slot: { start: T_09, end: T_10 }
	};
	const nowMs = caseKind === 'normal_early' ? epochMs('2026-06-13T08:00:00.000Z') : epochMs(T_08);
	const newStart = caseKind === 'same_time' ? undefined : T_11;

	const validated = validateRebooking({ appointment: appt, start: newStart }, nowMs, 24);
	if (caseKind === 'normal_late') {
		if (validated.ok || validated.error.kind !== 'customer_change_window') return false;
		return true;
	}
	if (!validated.ok) return false;

	// Plan two simultaneous rebookings in one pool: they must never double-assign the same provider!
	const appt2: RebookingAppointment<'a1' | 'a2', 'p1' | 'p2', 'b1'> = {
		...appt,
		id: 'a2',
		number: 'APT-2',
		provider: null,
		unavailable_provider: null,
		attention: 'unassigned'
	};
	const v2 = validateRebooking({ appointment: appt2, start: newStart ?? T_09 }, nowMs, 24);
	if (!v2.ok) return false;

	const assigned = assignRebookingsInPool(
		[validated.plan, v2.plan],
		makePool(providerCount, DAY_START, DAY_END),
		UTC_CLOCK
	);
	if (providerCount === 1) {
		// One provider cannot cover two overlapping appointments (or when p1 is excluded)
		return !assigned.ok;
	}
	if (caseKind === 'same_time' || isRecovery) {
		// First appointment excludes p1 so takes p2; second overlaps at same slot so takes p1
		if (!assigned.ok || assigned.picks.length !== 2) return false;
		const [first, second] = assigned.picks;
		if (first === undefined || second === undefined) return false;
		return first.provider === 'p2' && second.provider === 'p1';
	}
	if (!assigned.ok || assigned.picks.length !== 2) return false;
	return assigned.picks[0]?.provider !== assigned.picks[1]?.provider;
}
