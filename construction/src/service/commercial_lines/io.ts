/**
 * Thin Effect I/O adapter loading `item_matrix` catalog items and project `cost_estimates` BIM takeoff
 * buckets for priced-line validation across `contracts` and `commercial_documents`.
 */
import type { Id, SnapshotQuery } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import type { BimTakeoffBucketRef, CatalogItemRef, PricedLineInput } from './+service.ts';

export const loadCatalogAndBimForLines = Effect.fnUntraced(function* (
	rows: readonly {
		readonly project_id: Id<'projects'>;
		readonly lines: readonly PricedLineInput[] | null | undefined;
	}[],
	ctx: Pick<SnapshotQuery, 'query'>
) {
	const codes = [
		...new Set(
			rows.flatMap((r) => (r.lines ?? []).map((l) => l.code.trim()).filter((c) => c.length > 0))
		)
	];
	const projectIds = [
		...new Set(rows.filter((r) => (r.lines ?? []).length > 0).map((r) => r.project_id))
	];
	const matrixByCode = new Map<string, CatalogItemRef>();
	const bimByProject = new Map<string, readonly BimTakeoffBucketRef[]>();
	if (codes.length === 0) return { matrixByCode, bimByProject };

	const lookup = yield* Effect.all(
		{
			item_matrix: ctx.query.item_matrix({
				name: 'price_list',
				where: { code: { in: codes } },
				limit: codes.length + 10,
				as_of: 'write'
			}),
			cost_estimates: ctx.query.cost_estimates({
				name: 'takeoff',
				where: { project_id: { in: projectIds } },
				limit: projectIds.length + 10,
				as_of: 'write'
			})
		},
		{ concurrency: 'unbounded' }
	);
	for (const m of lookup.item_matrix.rows) matrixByCode.set(m.code, m);
	for (const est of lookup.cost_estimates.rows) {
		bimByProject.set(est.project_id, est.bim_assets ?? []);
	}
	return { matrixByCode, bimByProject };
});
