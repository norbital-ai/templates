import { PlainDate } from '@norbital-ai/fuselage/pure';

export type KingdeeDirection = 'sales' | 'purchasing';

export type LinkedOrderRow = Readonly<{
	readonly kingdee_fid: string | null;
	readonly ordered_on: PlainDate;
}>;

export type DirectionFloor = Readonly<{
	readonly min: number;
	readonly settled: number;
}>;

export type OrderFloors = Readonly<{
	readonly min: (direction: KingdeeDirection) => number | undefined;
	readonly before: (direction: KingdeeDirection, fid: string) => boolean;
}>;

export const RECENT_DAYS = 7;
export const RECENT_FIDS = 20;

export const noOrderFloors: OrderFloors = {
	min: () => undefined,
	before: () => false
};

export function parseKingdeeFid(value: string | null | undefined): number | undefined {
	if (!value || !/^[1-9]\d*$/.test(value)) return undefined;
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/**
 * Computes the synced Kingdee `FInterID` bounds for one direction:
 * - `min`: lowest synced `FInterID` (for pre-cutover SQL filtering).
 * - `settled`: upper bound below which missing `FInterID`s settle cleanly instead of
 *   waiting forever, preserving a 7-day and 20-FID recent tail for in-flight orders.
 */
export function computeDirectionFloor(
	asc: readonly LinkedOrderRow[],
	desc: readonly LinkedOrderRow[]
): DirectionFloor | undefined {
	let lowest: number | undefined;
	for (const row of asc) {
		const fid = parseKingdeeFid(row.kingdee_fid);
		if (fid !== undefined && (lowest === undefined || fid < lowest)) lowest = fid;
	}
	let highest: { readonly fid: number; readonly ordered_on: PlainDate } | undefined;
	for (const row of desc) {
		const fid = parseKingdeeFid(row.kingdee_fid);
		if (fid !== undefined && (lowest === undefined || fid < lowest)) lowest = fid;
		if (fid !== undefined && (highest === undefined || fid > highest.fid)) {
			highest = { fid, ordered_on: row.ordered_on };
		}
	}
	if (lowest === undefined) return undefined;
	if (!highest) return { min: lowest, settled: lowest };
	const recentCutoff = PlainDate.addDays(highest.ordered_on, -RECENT_DAYS);
	let recentMin: number | undefined;
	for (const row of desc) {
		if (row.ordered_on < recentCutoff) continue;
		const fid = parseKingdeeFid(row.kingdee_fid);
		if (fid !== undefined && (recentMin === undefined || fid < recentMin)) recentMin = fid;
	}
	const tail = Math.min(recentMin ?? highest.fid, highest.fid - RECENT_FIDS);
	return { min: lowest, settled: Math.max(lowest, tail) };
}

export function makeOrderFloors(
	bounds: Readonly<{
		readonly sales?: DirectionFloor;
		readonly purchasing?: DirectionFloor;
	}>
): OrderFloors {
	const byDirection = (direction: KingdeeDirection): DirectionFloor | undefined =>
		direction === 'sales' ? bounds.sales : bounds.purchasing;
	return {
		min: (direction) => byDirection(direction)?.min,
		before: (direction, fid) => {
			const floor = byDirection(direction)?.settled;
			const parsed = parseKingdeeFid(fid);
			return floor !== undefined && parsed !== undefined && parsed < floor;
		}
	};
}

export function floorFilterSql(orderExpr: string, min: number | undefined): string {
	return min === undefined ? '' : ` AND ${orderExpr}>=${min}`;
}
