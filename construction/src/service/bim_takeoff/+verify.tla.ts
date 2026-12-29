// Direct-import formal verification of BIM takeoff packaging: transient stripping, uniform sampling, storey selection, snapshot deduplication, and visual assembly.
import type { BimArchetype, ExtractedBimModel } from '../bim_schema/+service.ts';
import {
	assembleUploadedTakeoff,
	collectTakeoffSignatures,
	OVERVIEW_MAX_STOREYS,
	pickWorkspaceBimSettings,
	sampleIdsUniformly,
	selectArchetypesToPicture,
	selectOverviewStoreys,
	stripTransientTakeoff
} from './+service.ts';

type StoreyCount = 2 | 8;
type KnownMode = 'none' | 'pictured';
type SettingsMode = 'empty' | 'custom_only' | 'has_default';

let storeyCount: StoreyCount = 2;
let knownMode: KnownMode = 'none';
let settingsMode: SettingsMode = 'has_default';

export function setTakeoffCase(sc: StoreyCount, km: KnownMode, sm: SettingsMode) {
	storeyCount = sc;
	knownMode = km;
	settingsMode = sm;
}

const ARCH_1: BimArchetype = {
	archetype_id: 'A1',
	representative_express_id: 1,
	representative_part_ids: [],
	ifc_class: 'IFCWALL',
	signature: 'SIG_A1',
	context_neighbor_ids: [2, 3],
	family: 'Wall',
	type_name: 'W1',
	object_type: null,
	predefined_type: null,
	operation_type: null,
	classification_code: null,
	classification_name: null,
	materials: [],
	material_layers: [],
	layer_count: 0,
	properties: [],
	sample_names: ['W1'],
	total_count: 2,
	has_length: true,
	has_area: true,
	has_volume: true,
	has_weight: false
};

const { signature: _droppedSig, ...ARCH_BASE } = ARCH_1;
const ARCH_2: BimArchetype = {
	...ARCH_BASE,
	archetype_id: 'A2',
	representative_express_id: 2
};

/** Takeoff packaging strips transient payloads, respects storey & sampling bounds, skips already-pictured signatures, and attaches uploaded visual IDs. */
export function bimTakeoffPackagingSound() {
	const storeys = Array.from({ length: storeyCount }, (_, i) => `L${i + 1}`);
	const storeyElevations = Object.fromEntries(storeys.map((s, i) => [s, i * 4]));
	const model: ExtractedBimModel = {
		schema: 'IFC4',
		project_name: 'Demo',
		total_asset_count: storeyCount,
		storeys,
		storey_elevations: storeyElevations,
		archetypes: [ARCH_1, ARCH_2],
		buckets: [
			...storeys.map((storey, idx) => ({
				archetype_id: 'A1',
				storey,
				element_count: 1,
				length_m: 1,
				length_measured_count: 1,
				area_m2: 1,
				area_measured_count: 1,
				volume_m3: 1,
				volume_measured_count: 1,
				weight_kg: 0,
				weight_measured_count: 0,
				sample_express_ids: [idx + 1],
				element_ids: [idx + 1]
			})),
			// Empty storey must be excluded
			{
				archetype_id: 'A1',
				storey: 'EMPTY',
				element_count: 0,
				length_m: 0,
				length_measured_count: 0,
				area_m2: 0,
				area_measured_count: 0,
				volume_m3: 0,
				volume_measured_count: 0,
				weight_kg: 0,
				weight_measured_count: 0,
				sample_express_ids: []
			}
		],
		assemblies: { '1': [99] },
		elements: [],
		topology_edges: [[1, 2]]
	};

	const stripped = stripTransientTakeoff(model);
	if (
		stripped.assemblies !== undefined ||
		stripped.elements !== undefined ||
		stripped.topology_edges !== undefined ||
		stripped.archetypes.some((a) => a.context_neighbor_ids !== undefined)
	) {
		return false;
	}

	const sampleSource = [10, 20, 30, 40, 50, 60];
	const sampled = sampleIdsUniformly(sampleSource, 3);
	if (sampled.length !== 3 || !sampled.every((id) => sampleSource.includes(id))) return false;
	if (sampleIdsUniformly(sampleSource, 10).length !== 6) return false;
	if (sampleIdsUniformly(sampleSource, 0).length !== 0) return false;

	const selectedStoreys = selectOverviewStoreys(stripped);
	if (selectedStoreys.includes('EMPTY')) return false;
	if (selectedStoreys.length > OVERVIEW_MAX_STOREYS) return false;
	if (storeyCount === 8) {
		if (!selectedStoreys.includes('L1') || !selectedStoreys.includes('L8')) return false;
	} else if (selectedStoreys.length !== 2) {
		return false;
	}

	const sigs = collectTakeoffSignatures(stripped);
	if (sigs.length !== 1 || sigs[0] !== 'SIG_A1') return false;

	const already = knownMode === 'pictured' ? new Set(['SIG_A1']) : new Set<string>();
	const toPicture = selectArchetypesToPicture(stripped.archetypes, already);
	if (knownMode === 'pictured' && (toPicture.length !== 1 || toPicture[0]?.archetype_id !== 'A2')) {
		return false;
	}
	if (knownMode === 'none' && toPicture.length !== 2) return false;

	const fileOf =
		knownMode === 'pictured'
			? new Map<string, string>([
					['A2', 'file_a2'],
					['__overview_building__', 'file_bldg']
				])
			: new Map<string, string>();
	const assembled = assembleUploadedTakeoff(
		stripped,
		[{ key: '__overview_building__', label: 'Building', kind: 'building' }],
		fileOf
	);
	if (knownMode === 'pictured') {
		if (assembled.overview_views?.length !== 1) return false;
		if (assembled.archetypes.find((a) => a.archetype_id === 'A2')?.visual_file !== 'file_a2') {
			return false;
		}
	} else if (assembled.overview_views !== undefined) {
		return false;
	}

	const settingsRows =
		settingsMode === 'empty'
			? []
			: settingsMode === 'custom_only'
				? [{ code: 'alt' }]
				: [{ code: 'alt' }, { code: 'default' }];
	const picked = pickWorkspaceBimSettings(settingsRows);
	if (settingsMode === 'empty' && picked !== undefined) return false;
	if (settingsMode === 'custom_only' && picked?.code !== 'alt') return false;
	if (settingsMode === 'has_default' && picked?.code !== 'default') return false;

	return true;
}
