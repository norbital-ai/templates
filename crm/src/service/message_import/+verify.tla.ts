// Direct-import formal verification of CRM `src/service/message_import/+service.ts`.
// Proves newest-first ordering, round-robin fresh-lane cap, taken-row exclusion, duplicate freedom,
// batch size bound, and strictly ascending sequence order of the output batch.
import { newestOf, selectBatch, type ImportLaneRow } from './+service.js';

type BatchCap = 1 | 3 | 5;
type TakenMode = 'none' | 'oldest_first' | 'fresh_first';

let batchCap: BatchCap = 3;
let takenMode: TakenMode = 'none';

export function setImportCase(b: BatchCap, t: TakenMode) {
	batchCap = b;
	takenMode = t;
}

const mk = (id: string, seq: number, at: string): ImportLaneRow => ({
	id,
	seq,
	source_at: at,
	created_at: at
});

const OLDEST: readonly ImportLaneRow[] = [
	mk('o1', 1, '2026-06-01T00:00:00Z'),
	mk('o2', 2, '2026-06-02T00:00:00Z'),
	mk('o3', 3, '2026-06-03T00:00:00Z'),
	mk('o4', 4, '2026-06-04T00:00:00Z')
];
const LANE_A: readonly ImportLaneRow[] = [
	mk('a2', 20, '2026-06-15T10:00:00Z'),
	mk('a1', 10, '2026-06-15T09:00:00Z')
];
const LANE_B: readonly ImportLaneRow[] = [
	mk('b1', 15, '2026-06-15T09:30:00Z'),
	mk('o4', 4, '2026-06-04T00:00:00Z')
];

/** Batch selection obeys cap, excludes taken messages, bounds fresh share, deduplicates, and sorts by seq. */
export function messageImportBatchContractsHold() {
	const top = newestOf([...LANE_A, ...LANE_B], 2);
	if (top.length !== 2 || top[0]?.id !== 'a2' || top[1]?.id !== 'b1') return false;

	const taken = new Set<string | null>(
		takenMode === 'oldest_first' ? ['o1'] : takenMode === 'fresh_first' ? ['a2'] : []
	);
	const out = selectBatch(OLDEST, [LANE_A, LANE_B], taken, batchCap);
	if (out.length > batchCap) return false;
	// No taken message enters the batch
	if (out.some((row) => taken.has(row.id))) return false;
	// No duplicates
	if (new Set(out.map((r) => r.id)).size !== out.length) return false;
	// Strictly increasing seq order
	for (let i = 1; i < out.length; i++) {
		const prev = out[i - 1];
		const cur = out[i];
		if (prev === undefined || cur === undefined || prev.seq >= cur.seq) return false;
	}
	// Fresh share never exceeds floor((batchCap - 1) / 2)
	const freshIds = new Set(['a1', 'a2', 'b1']);
	const freshSelected = out.filter((r) => freshIds.has(r.id)).length;
	const maxFresh = Math.floor((batchCap - 1) / 2);
	if (freshSelected > maxFresh) return false;
	// Round-robin fairness when batchCap >= 5 and neither lane is blocked: both lanes contribute
	if (batchCap === 5 && takenMode === 'none') {
		if (!out.some((r) => r.id === 'a2') || !out.some((r) => r.id === 'b1')) return false;
	}
	return true;
}
