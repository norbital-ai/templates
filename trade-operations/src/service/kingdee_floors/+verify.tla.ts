import { PlainDate } from '@norbital-ai/fuselage/pure';
import {
	computeDirectionFloor,
	floorFilterSql,
	makeOrderFloors,
	noOrderFloors,
	parseKingdeeFid,
	type LinkedOrderRow
} from './+service.ts';

type Phase = 'empty' | 'cutover_only' | 'advanced_with_gap' | 'recent_interleaved';
type DirectionMode = 'sales' | 'purchasing';

let phase: Phase = 'empty';
let activeDirection: DirectionMode = 'sales';

const D_CUTOVER = PlainDate.make('2026-10-05');
const D_MID = PlainDate.make('2026-10-12');
const D_RECENT = PlainDate.make('2026-10-20');
const D_LATEST = PlainDate.make('2026-10-25');

function rowsFor(p: Phase): {
	readonly asc: readonly LinkedOrderRow[];
	readonly desc: readonly LinkedOrderRow[];
} {
	if (p === 'empty') return { asc: [], desc: [] };
	if (p === 'cutover_only') {
		const base: readonly LinkedOrderRow[] = [
			{ kingdee_fid: '100', ordered_on: D_CUTOVER },
			{ kingdee_fid: '105', ordered_on: D_CUTOVER }
		];
		return { asc: base, desc: [...base].reverse() };
	}
	if (p === 'advanced_with_gap') {
		// Cutover at 100, historical missing gap at 110, latest orders advanced past 7d and 20 FIDs (140..150)
		const asc: readonly LinkedOrderRow[] = [
			{ kingdee_fid: '100', ordered_on: D_CUTOVER },
			{ kingdee_fid: '102', ordered_on: D_CUTOVER },
			{ kingdee_fid: '120', ordered_on: D_MID }
		];
		const desc: readonly LinkedOrderRow[] = [
			{ kingdee_fid: '150', ordered_on: D_LATEST },
			{ kingdee_fid: '140', ordered_on: D_RECENT }
		];
		return { asc, desc };
	}
	// Recent interleaved order (125) dated inside the 7-day window drags recentMin down so 126 still waits
	const asc: readonly LinkedOrderRow[] = [{ kingdee_fid: '100', ordered_on: D_CUTOVER }];
	const desc: readonly LinkedOrderRow[] = [
		{ kingdee_fid: '150', ordered_on: D_LATEST },
		{ kingdee_fid: '125', ordered_on: D_RECENT }
	];
	return { asc, desc };
}

export function transitionPhase(next: Phase): void {
	phase = next;
}

export function switchDirection(next: DirectionMode): void {
	activeDirection = next;
}

export function emptyWorkspaceNeverSettlesMissingOrders(): boolean {
	if (noOrderFloors.min(activeDirection) !== undefined) return false;
	if (noOrderFloors.before(activeDirection, '1')) return false;
	if (phase !== 'empty') return true;
	const { asc, desc } = rowsFor(phase);
	const bound = computeDirectionFloor(asc, desc);
	if (bound !== undefined) return false;
	const floors = makeOrderFloors({});
	return (
		floors.min(activeDirection) === undefined &&
		!floors.before(activeDirection, '50') &&
		floorFilterSql('e.FOrderInterID', floors.min(activeDirection)) === ''
	);
}

export function cutoverAndGapSettlingSound(): boolean {
	if (parseKingdeeFid('0') !== undefined || parseKingdeeFid('abc') !== undefined) return false;
	if (parseKingdeeFid('100') !== 100) return false;
	if (phase === 'empty') return true;
	const { asc, desc } = rowsFor(phase);
	const bound = computeDirectionFloor(asc, desc);
	if (!bound) return false;
	const floors =
		activeDirection === 'sales'
			? makeOrderFloors({ sales: bound })
			: makeOrderFloors({ purchasing: bound });
	const other: DirectionMode = activeDirection === 'sales' ? 'purchasing' : 'sales';
	// Unpopulated direction stays unbounded
	if (floors.min(other) !== undefined || floors.before(other, '1')) return false;
	// SQL filter always uses min (not settled), never dropping synced orders
	if (
		floorFilterSql('e.FOrderInterID', floors.min(activeDirection)) !== ' AND e.FOrderInterID>=100'
	) {
		return false;
	}
	// (a) Pre-cutover fid < min always settles cleanly
	if (!floors.before(activeDirection, '99')) return false;
	// Brand-new fid > highest always waits
	if (floors.before(activeDirection, '151')) return false;
	// Invalid fid never settles
	if (floors.before(activeDirection, 'not-a-fid')) return false;
	if (phase === 'cutover_only') {
		// (b) Missing fid >= min waits when no newer orders advance past the tail
		return bound.min === 100 && bound.settled === 100 && !floors.before(activeDirection, '104');
	}
	if (phase === 'advanced_with_gap') {
		// (c) Historical gap 110 (< settled=130) settles; recent tail 135 (>= 130) still waits
		return (
			bound.min === 100 &&
			bound.settled === 130 &&
			floors.before(activeDirection, '110') &&
			!floors.before(activeDirection, '135')
		);
	}
	// (d) Recent interleaved fid=125 within 7-day tail clamps settled to 125 so 126 waits while 110 settles
	return (
		bound.min === 100 &&
		bound.settled === 125 &&
		floors.before(activeDirection, '110') &&
		!floors.before(activeDirection, '126')
	);
}
