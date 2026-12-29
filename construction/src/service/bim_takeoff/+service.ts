/**
 * Pure zero-dep BIM takeoff packaging helpers: stripping transient streaming fields,
 * uniform element sampling for building/storey overviews, storey selection, snapshot deduplication,
 * workspace BIM settings selection, and uploaded visual-ref assembly.
 */
import type { BimArchetype, ExtractedBimModel } from '../bim_schema/+service.ts';

export const OVERVIEW_MAX_STOREYS = 6;
export const OVERVIEW_MAX_BUILDING_IDS = 1200;
export const OVERVIEW_MAX_STOREY_IDS = 500;

export type OverviewSpec = {
	readonly key: string;
	readonly label: string;
	readonly kind: 'building' | 'storey';
	readonly storey?: string;
};

/** Strips transient parsing-only payloads before persisting a takeoff snapshot. */
export function stripTransientTakeoff(extracted: ExtractedBimModel): ExtractedBimModel {
	const { assemblies: _parts, elements: _elements, topology_edges: _edges, ...rest } = extracted;
	return {
		...rest,
		archetypes: rest.archetypes.map(({ context_neighbor_ids: _nbs, ...arch }) => arch)
	};
}

/** Deterministically samples at most `max` IDs uniformly across `ids`. */
export function sampleIdsUniformly(ids: readonly number[], max: number): number[] {
	if (max <= 0) return [];
	if (ids.length <= max) return [...ids];
	const out: number[] = [];
	const step = ids.length / max;
	for (let i = 0; i < max; i++) {
		const id = ids[Math.floor(i * step)];
		if (id !== undefined) out.push(id);
	}
	return out;
}

/** Selects up to `OVERVIEW_MAX_STOREYS` populated storeys evenly across building elevation. */
export function selectOverviewStoreys(extracted: ExtractedBimModel): readonly string[] {
	const populated = [
		...new Set(extracted.buckets.filter((b) => b.element_count > 0).map((b) => b.storey))
	];
	if (populated.length <= OVERVIEW_MAX_STOREYS) return populated;
	const sorted = [...populated].sort(
		(a, b) => (extracted.storey_elevations?.[a] ?? 0) - (extracted.storey_elevations?.[b] ?? 0)
	);
	const picks = new Set<string>();
	const last = sorted.length - 1;
	for (let i = 0; i < OVERVIEW_MAX_STOREYS; i++) {
		const st = sorted[Math.round((i / (OVERVIEW_MAX_STOREYS - 1)) * last)];
		if (st !== undefined) picks.add(st);
	}
	return [...picks];
}

/** Collects non-undefined archetype signatures from an extracted BIM model. */
export function collectTakeoffSignatures(extracted: ExtractedBimModel): string[] {
	return extracted.archetypes.flatMap((a) => (a.signature === undefined ? [] : [a.signature]));
}

/** Keeps archetypes that still need snapshot pictures rendered (missing signature or not yet pictured). */
export function selectArchetypesToPicture(
	archetypes: readonly BimArchetype[],
	alreadyPictured: ReadonlySet<string>
): readonly BimArchetype[] {
	return archetypes.filter((a) => a.signature === undefined || !alreadyPictured.has(a.signature));
}

/** Attaches uploaded visual file IDs onto extracted archetypes and building/storey overview specs. */
export function assembleUploadedTakeoff(
	extracted: ExtractedBimModel,
	overviews: readonly OverviewSpec[],
	fileOf: ReadonlyMap<string, string>
): ExtractedBimModel {
	const overview_views = overviews.flatMap((ov) => {
		const visual_file = fileOf.get(ov.key);
		return visual_file === undefined
			? []
			: [
					{
						label: ov.label,
						kind: ov.kind,
						...(ov.storey ? { storey: ov.storey } : {}),
						visual_file
					}
				];
	});
	return {
		...extracted,
		...(overview_views.length > 0 ? { overview_views } : {}),
		archetypes: extracted.archetypes.map((a) => {
			const visual_file = fileOf.get(a.archetype_id);
			return visual_file === undefined ? a : { ...a, visual_file };
		})
	};
}

/** Picks the workspace's active BIM settings row (`default` code first, else first row). */
export function pickWorkspaceBimSettings<R extends { readonly code: string }>(
	rows: readonly R[]
): R | undefined {
	return rows.find((r) => r.code === 'default') ?? rows[0];
}
