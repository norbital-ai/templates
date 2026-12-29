// Direct-import formal verification of message instant parsing, newest-row ordering, and fair-lane batch selection.
import { parseInstantMillis, selectBatch, selectNewestRows, type MessageLane } from './+service.ts';

type BatchSize = 1 | 3 | 5;
type TakenMask = 'none' | 'm1' | 'm1_m4';
type TimestampMode = 'valid' | 'invalid';

let batchSize: BatchSize = 3;
let takenMask: TakenMask = 'none';
let timestampMode: TimestampMode = 'valid';

export function setBatchSize(next: BatchSize) {
	batchSize = next;
}

export function setTakenMask(next: TakenMask) {
	takenMask = next;
}

export function setTimestampMode(next: TimestampMode) {
	timestampMode = next;
}

const OLDEST: readonly MessageLane[] = [
	{ id: 'm1', seq: 1, source_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' },
	{ id: 'm2', seq: 2, source_at: '2026-01-02T00:00:00Z', created_at: '2026-01-02T00:00:00Z' },
	{ id: 'm3', seq: 3, source_at: null, created_at: '2026-01-03T00:00:00Z' }
];
const LANE_A: readonly MessageLane[] = [
	{ id: 'm4', seq: 4, source_at: '2026-01-05T00:00:00Z', created_at: '2026-01-05T00:00:00Z' },
	{ id: 'm2', seq: 2, source_at: '2026-01-02T00:00:00Z', created_at: '2026-01-02T00:00:00Z' }
];
const LANE_B: readonly MessageLane[] = [
	{ id: 'm5', seq: 5, source_at: '2026-01-05T00:00:00Z', created_at: '2026-01-05T00:00:00Z' }
];

/** Batch selection excludes already-filed rows, deduplicates across lanes, respects capacity, and returns strictly ascending seq; newest selection fails on invalid instants. */
export function messageImportSelectionSound() {
	const tValid = parseInstantMillis('2026-01-05T00:00:00Z');
	const tBad = parseInstantMillis('not-an-instant');
	if (tValid === null || tBad !== null) return false;

	const newestInput: readonly MessageLane[] =
		timestampMode === 'invalid'
			? [{ id: 'bad', seq: 9, source_at: 'bad-date', created_at: '2026-01-01T00:00:00Z' }]
			: [...OLDEST, ...LANE_A, ...LANE_B];
	const newest = selectNewestRows(newestInput, 2);
	if (timestampMode === 'invalid') {
		if (newest.ok || newest.raw !== 'bad-date') return false;
	} else {
		if (!newest.ok || newest.rows.length !== 2) return false;
		if (newest.rows[0]?.id !== 'm5' || newest.rows[1]?.id !== 'm4') return false;
	}

	const taken = new Set<string | null>(
		takenMask === 'none' ? [] : takenMask === 'm1' ? ['m1'] : ['m1', 'm4']
	);
	const picked = selectBatch(OLDEST, [LANE_A, LANE_B], taken, batchSize);
	if (picked.length > batchSize) return false;

	const seen = new Set<string>();
	for (let i = 0; i < picked.length; i++) {
		const row = picked[i];
		if (row === undefined) return false;
		if (taken.has(row.id) || seen.has(row.id)) return false;
		seen.add(row.id);
		const prev = picked[i - 1];
		if (prev !== undefined && prev.seq >= row.seq) return false;
	}
	return true;
}
