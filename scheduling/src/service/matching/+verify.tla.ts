// Direct-import formal verification of production Scheduling `src/service/matching/+service.ts` with 2-customer CAS.
// Proves two customers racing to book adjacent or overlapping slots on the same provider never violate
// travel driveMinutes + turnaround buffer separation under optimistic concurrency control.
import { atomicUpdate, getRow, type TableRow } from '@norbital-ai/fuselage/pure';
import {
	cellOf,
	driveMinutes,
	evaluateProviderRefusal,
	kilometres,
	legOf,
	normalizeSkill,
	type PureBusyInterval,
	type PurePoint,
	type PureProviderEligibility
} from './+service.ts';

const LOC_A: PurePoint = { lat: 1.3, lng: 103.8 };
const LOC_B: PurePoint = { lat: 1.35, lng: 103.85 };
const BUFFER_MIN = 15;
const HOUR_MS = 3_600_000;
const BASE_MS = Date.UTC(2026, 5, 15, 9, 0, 0);

const ACTIVE_PROVIDER: PureProviderEligibility = {
	status: 'active',
	skills: new Set(['plumbing']),
	workDays: new Set(['mon']),
	startMin: 540,
	endMin: 1020,
	off: []
};

type SlotChoice = '09:00' | '10:00' | '11:00';
type Customer = 'c1' | 'c2';

type ScheduleRow = {
	readonly bookings: readonly PureBusyInterval[];
};

const slotRange = (choice: SlotChoice): readonly [number, number, number] =>
	choice === '09:00'
		? [BASE_MS, BASE_MS + HOUR_MS, 540]
		: choice === '10:00'
			? [BASE_MS + HOUR_MS, BASE_MS + 2 * HOUR_MS, 600]
			: [BASE_MS + 2 * HOUR_MS, BASE_MS + 3 * HOUR_MS, 660];

let schedTable: Record<string, TableRow<ScheduleRow>> = {
	p1: { revision: 1, data: { bookings: [] } }
};
let c1Rev = 0;
let c1ReadCount = 0;
let c2Rev = 0;
let c2ReadCount = 0;

export function customerReadSchedule(customer: Customer) {
	const row = getRow(schedTable, 'p1');
	if (row === undefined || row.revision >= 4) return;
	if (customer === 'c1' && c1Rev === 0) {
		c1Rev = row.revision;
		c1ReadCount = row.data.bookings.length;
	} else if (customer === 'c2' && c2Rev === 0) {
		c2Rev = row.revision;
		c2ReadCount = row.data.bookings.length;
	}
}

export function customerAttemptBooking(customer: Customer, slot: SlotChoice) {
	const rev = customer === 'c1' ? c1Rev : c2Rev;
	if (rev === 0) return;
	const row = getRow(schedTable, 'p1');
	if (row === undefined) return;
	const snapshotBookings = row.data.bookings.slice(
		0,
		customer === 'c1' ? c1ReadCount : c2ReadCount
	);
	const [startMs, endMs, startMin] = slotRange(slot);
	const loc = customer === 'c1' ? LOC_A : LOC_B;
	const refusal = evaluateProviderRefusal(
		ACTIVE_PROVIDER,
		{
			wantSkill: normalizeSkill(' Plumbing '),
			weekDay: 'mon',
			day: '2026-06-15',
			startMin,
			lengthMin: 60,
			startMs,
			endMs,
			location: loc
		},
		snapshotBookings,
		BUFFER_MIN
	);
	if (refusal === null) {
		const nextTable = { ...schedTable };
		const res = atomicUpdate(nextTable, 'p1', rev, (cur) => ({
			bookings: [
				...cur.bookings,
				{ id: `${customer}_${cur.bookings.length}`, startMs, endMs, location: loc }
			]
		}));
		if (res.kind === 'committed') schedTable = nextTable;
	}
	if (customer === 'c1') c1Rev = 0;
	else c2Rev = 0;
}

/** No two committed bookings on `p1` ever overlap once travel driveMinutes + turnaround buffer are included. */
export function noDoubleBookingWithTravelBuffer() {
	const row = getRow(schedTable, 'p1');
	if (row === undefined) return false;
	const items = row.data.bookings;
	for (let i = 0; i < items.length; i++) {
		for (let j = i + 1; j < items.length; j++) {
			const a = items[i];
			const b = items[j];
			if (!a || !b) continue;
			const [first, second] =
				a.startMs < b.startMs ? [a.location, b.location] : [b.location, a.location];
			const padMs = (driveMinutes(first, second) + BUFFER_MIN) * 60_000;
			if (a.startMs < b.endMs + padMs && b.startMs < a.endMs + padMs) return false;
		}
	}
	return (
		kilometres(LOC_A, LOC_B) > 0 &&
		Math.abs(kilometres(LOC_A, LOC_B) - kilometres(LOC_B, LOC_A)) < 1e-9 &&
		cellOf(LOC_A) === '1.30,103.80' &&
		legOf(LOC_A, LOC_B) === '1.30,103.80>1.35,103.85'
	);
}
