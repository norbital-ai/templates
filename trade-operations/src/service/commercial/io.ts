// Thin `ctx`-bound commercial floor query & SHA-256 content hashing I/O adapter.
import { Effect } from 'effect';
import { sha256_hex, type SnapshotQuery } from '@norbital-ai/fuselage';
import {
	canonicalJson,
	scopedFloorBooks,
	scopedFloorClauses,
	type FloorScope,
	type PricedFloorScope
} from './+service.js';

export type { FloorScope };

export const hash = (value: unknown): string => sha256_hex(canonicalJson(value));

/**
 * The floors `floorFor` picks from for every scope, in two reads however many scopes there are: per product, the newest
 * row as of the earliest date, then that row with the ones since, up to the latest.
 */
export const scopedFloors = Effect.fnUntraced(function* (
	{ query }: SnapshotQuery,
	scopes: readonly PricedFloorScope[]
) {
	const plan = scopedFloorBooks(scopes);
	if (plan === null) return [];
	const dated = yield* query.pricing_floors({
		name: 'book',
		where: { or: [...plan.books], effective_on: { lte: plan.from } },
		aggregate: { by: ['product', 'currency', 'group_code'], max: ['effective_on'] },
		limit: 10_000
	});
	const clauses = scopedFloorClauses(dated.rows, plan.books, plan.from, plan.to);
	if (clauses.length === 0) return [];
	const floors = yield* query.pricing_floors({
		name: 'book',
		where: { or: clauses },
		limit: 10_000
	});
	return floors.rows;
});
