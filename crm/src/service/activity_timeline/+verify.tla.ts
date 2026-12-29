// Direct-import formal verification of CRM `src/service/activity_timeline/+service.ts`.
// Proves message conversation slicing merges only matching threads within 30 minutes and the same project,
// deduplicates identical activity ids, never merges non-messages, and returns descending chronological slices.
import { Instant } from '@norbital-ai/fuselage/pure';
import { activitySlices } from './+service.js';

type GapMode = 'within_30m' | 'over_30m';
type ProjectMatch = 'same' | 'different';
type SecondKind = 'message' | 'note';

let gapMode: GapMode = 'within_30m';
let projectMatch: ProjectMatch = 'same';
let secondKind: SecondKind = 'message';

export function setTimelineCase(g: GapMode, p: ProjectMatch, k: SecondKind) {
	gapMode = g;
	projectMatch = p;
	secondKind = k;
}

const T0 = Instant.make('2026-06-15T09:00:00.000Z');
const T1_NEAR = Instant.make('2026-06-15T09:30:00.000Z');
const T1_FAR = Instant.make('2026-06-15T09:31:00.000Z');

/** Slicing respects 30-minute window, project boundary, kind boundary, deduplication, and descending order. */
export function activityTimelineSlicesSound() {
	const r1 = {
		id: 'act_1',
		kind: 'message',
		occurred_at: T0,
		source_key: 'wa',
		source_user: null,
		thread_key: 'thread_1',
		project_id: 'prj_1'
	};
	const r2 = {
		id: 'act_2',
		kind: secondKind,
		occurred_at: gapMode === 'within_30m' ? T1_NEAR : T1_FAR,
		source_key: 'wa',
		source_user: null,
		thread_key: 'thread_1',
		project_id: projectMatch === 'same' ? 'prj_1' : 'prj_2'
	};
	// Duplicate r1 must be deduplicated
	const slices = activitySlices([r2, r1, r1]);
	const shouldMerge =
		secondKind === 'message' && projectMatch === 'same' && gapMode === 'within_30m';
	if (shouldMerge) {
		if (slices.length !== 1 || slices[0]?.messages.length !== 2) return false;
		if (slices[0]?.occurred_at !== T1_NEAR) return false;
	} else {
		if (slices.length !== 2) return false;
		const [first, second] = slices;
		if (first === undefined || second === undefined) return false;
		if (first.occurred_at < second.occurred_at) return false;
	}
	return true;
}
