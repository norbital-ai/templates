// Direct-import formal verification of Scheduling `src/service/dispatch/+service.ts`.
// Proves collision-free batch reassignment & recommendation across one pool, current-provider exclusion,
// preferred-customer notice emission, lapsed shift_check tagging, route-matrix duration ceiling,
// leg deduplication, movable-appointment filtering, and linked/unlinked alert partitioning.
import { Instant, PlainTime } from '@norbital-ai/fuselage/pure';
import { UTC_CLOCK, epochMs, type Pool } from '../pool/+service.ts';
import {
	appointmentsToMove,
	collectLearnedLegs,
	parseRouteMatrixMinutes,
	partitionAlertTargets,
	planReassignmentsInPool,
	planRecommendationsInPool,
	selectMovableAppointments,
	targetOf,
	whatsapp,
	type AppointmentMoveLike
} from './+service.ts';

type Mode = 'reassign' | 'recommend';
type Pref = 'any' | 'preferred';
type Lapsed = boolean;
type PoolSize = 1 | 2;

let mode: Mode = 'reassign';
let pref: Pref = 'any';
let lapsed: Lapsed = false;
let poolSize: PoolSize = 2;

export function setDispatchCase(m: Mode, p: Pref, l: Lapsed, s: PoolSize) {
	mode = m;
	pref = p;
	lapsed = l;
	poolSize = s;
}

const T_09 = Instant.make('2026-06-15T09:00:00.000Z');
const T_10 = Instant.make('2026-06-15T10:00:00.000Z');
const T_11 = Instant.make('2026-06-15T11:00:00.000Z');
const DAY_START = PlainTime.parse('08:00');
const DAY_END = PlainTime.parse('18:00');

const makePool = (
	size: PoolSize,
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
		...(size === 2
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

/** Batch reassignment, recommendation proposals, route matrix parsing, and alert partitioning hold. */
export function dispatchServiceContractsHold() {
	if (DAY_START === undefined || DAY_END === undefined) return false;
	if (whatsapp('+65 9123-4567') !== '6591234567@s.whatsapp.net') return false;
	const q = appointmentsToMove({ status: { eq: 'scheduled' } });
	if (q.name !== 'dispatch' || q.limit !== 500) return false;

	// Route matrix parsing rounds seconds up to minutes and skips non-existing routes
	const mins = parseRouteMatrixMinutes(
		[
			{ destinationIndex: 0, condition: 'ROUTE_EXISTS', duration: '61s' },
			{ destinationIndex: 1, condition: 'ROUTE_NOT_FOUND', duration: '120s' }
		],
		2
	);
	if (mins[0] !== 2 || mins[1] !== null) return false;

	const pA = { lat: 1.3, lng: 103.8 };
	const pB = { lat: 1.35, lng: 103.85 };
	const learned = collectLearnedLegs([{ from: pA, to: [pB] }], [[15]], new Map());
	if (learned.length !== 1 || learned[0]?.minutes !== 15) return false;
	const knownMap = new Map(learned.map((l) => [l.leg, l.minutes]));
	if (collectLearnedLegs([{ from: pA, to: [pB] }], [[15]], knownMap).length !== 0) return false;

	// Verify targetOf preserves id & revision
	const t = targetOf({ id: 'a1', revision: 3 });
	if (t.revision !== 3) return false;

	const a1: AppointmentMoveLike<'a1' | 'a2', 'p1' | 'p2', 'b1', 'c1'> = {
		id: 'a1',
		provider: 'p1',
		revision: 1,
		number: 'APT-1',
		slot: { start: T_09, end: T_10 },
		location: null,
		skill: 'clean',
		booking: { id: 'b1', preference: pref, customer: 'c1' }
	};
	const a2: AppointmentMoveLike<'a1' | 'a2', 'p1' | 'p2', 'b1', 'c1'> = {
		id: 'a2',
		provider: 'p1',
		revision: 2,
		number: 'APT-2',
		slot: { start: T_09, end: T_10 },
		location: null,
		skill: 'clean',
		booking: { id: 'b1', preference: 'any', customer: 'c1' }
	};

	const pool = makePool(poolSize, DAY_START, DAY_END);
	if (mode === 'reassign') {
		const res = planReassignmentsInPool([a1, a2], pool, UTC_CLOCK);
		if (res.assigned + res.unassigned !== 2) return false;
		// Current provider p1 must never be re-picked
		if (res.updates.some((u) => u.set.provider === 'p1')) return false;
		if (poolSize === 1) {
			if (res.assigned !== 0 || res.unassigned !== 2 || res.notices.length !== 0) return false;
		} else {
			// Only p2 is eligible, so at most 1 overlapping appointment can be assigned (never double-booked!)
			if (res.assigned !== 1 || res.unassigned !== 1) return false;
			if (pref === 'preferred' && res.notices.length !== 1) return false;
			if (pref === 'any' && res.notices.length !== 0) return false;
		}
	} else {
		const recs = planRecommendationsInPool(
			[
				{ ...a1, lapsed },
				{ ...a2, lapsed: false }
			],
			pool,
			UTC_CLOCK
		);
		if (recs.length !== 2) return false;
		if (recs.some((r) => r.set.proposed_provider === 'p1')) return false;
		if (lapsed && recs[0]?.set.shift_check !== 'no_response') return false;
		const proposed = recs.filter((r) => r.set.proposed_provider !== null);
		if (poolSize === 1 && proposed.length !== 0) return false;
		if (poolSize === 2 && proposed.length !== 1) return false;
	}

	const movable = selectMovableAppointments(
		[
			{
				id: 'a1',
				skill: 'clean',
				slot: { start: T_09, end: T_10 },
				location: null,
				booking: { preference: pref }
			},
			{
				id: 'a2',
				skill: 'clean',
				slot: { start: T_11, end: null },
				location: null,
				booking: { preference: 'any' }
			}
		],
		epochMs(T_09)
	);
	if (pref === 'preferred' && movable.length !== 0) return false;
	if (pref === 'any' && movable.length !== 1) return false;

	const alerts = partitionAlertTargets([
		{
			id: 'a2',
			number: 'APT-2',
			address: 'B',
			slot: { start: T_11 },
			provider: { id: 'p2', user: null, phone: '222' }
		},
		{
			id: 'a1',
			number: 'APT-1',
			address: 'A',
			slot: { start: T_09 },
			provider: { id: 'p2', user: null, phone: '222' }
		},
		{
			id: 'a3',
			number: 'APT-3',
			address: 'C',
			slot: { start: T_09 },
			provider: { id: 'p1', user: 'u1', phone: '111' }
		}
	]);
	return (
		alerts.linked.length === 1 &&
		alerts.unlinked.length === 1 &&
		alerts.unlinked[0]?.items[0]?.number === 'APT-1'
	);
}
