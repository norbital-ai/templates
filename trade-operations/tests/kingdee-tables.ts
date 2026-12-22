import type { DatabaseRequest } from '@norbital-ai/fuselage/engine';
import { reads } from '../src/integration/kingdee/check.js';

/** What a Kingdee view reads. */
const views: Readonly<Record<string, readonly string[]>> = {
	v_ic_creditplan_ar: ['ICSale', 'T_RP_Plan_Ar', 't_RP_ARPBill', 't_Rp_BegData']
};
const watched = new Map<string, ReadonlySet<string>>(
	Object.entries(reads).map(([feed, tables]) => [
		feed,
		new Set(tables.map((table) => table.toLowerCase()))
	])
);
/** The tables a read's statement names that the connection's check does not watch for that feed. */
export const unlisted = (feed: string, request: DatabaseRequest): readonly string[] => {
	if (request.op !== 'call' || typeof request.arguments.stmt !== 'string') return [];
	const named = [...request.arguments.stmt.matchAll(/(?:\bdbo\.|\[dbo\]\.\[)(\w+)/g)].flatMap(
		([, table = '']) => views[table.toLowerCase()] ?? [table]
	);
	return [...new Set(named)].filter((table) => !watched.get(feed)?.has(table.toLowerCase()));
};
