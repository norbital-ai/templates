// Direct-import formal verification of BIM duplicate elimination, MEP network service propagation, proxy promotion, archetype merging, and asset signatures.
import type { ElementMeasure } from '../bim_geometry/+service.ts';
import type { BimAssetRecord, ExtractedBimModel } from '../bim_schema/+service.ts';
import {
	assetSignature,
	cleanupAndMeasure,
	dropDuplicates,
	fillFromGeometry,
	mergeIdenticalArchetypes
} from './+service.ts';

type CleanupCase = 'direct_steps' | 'fast_dedup' | 'proxy_pipeline';

let cleanupCase: CleanupCase = 'direct_steps';

export function setCleanupCase(next: CleanupCase) {
	cleanupCase = next;
}

const COMPACT_PIPE_A: ElementMeasure = {
	volume: 0.0031,
	netArea: 0.04,
	triangles: 12,
	extents: [0.4, 0.1, 0.1],
	center: [0.2, 0.1, 0.1],
	worldMin: [0, 0.05, 0.05],
	worldMax: [0.4, 0.15, 0.15]
};

const COMPACT_PIPE_B: ElementMeasure = {
	volume: 0.0031,
	netArea: 0.04,
	triangles: 12,
	extents: [0.4, 0.1, 0.1],
	center: [0.61, 0.1, 0.1],
	worldMin: [0.41, 0.05, 0.05],
	worldMax: [0.81, 0.15, 0.15]
};

const BASE_ARCH_A = {
	archetype_id: 'A1',
	representative_express_id: 1,
	representative_part_ids: [],
	ifc_class: 'IFCPIPESEGMENT',
	continuity: 'contiguous_linear' as const,
	service: 'chilled_water',
	nominal_size_mm: 100,
	family: 'Pipe',
	type_name: 'CHW Pipe',
	object_type: null,
	predefined_type: null,
	operation_type: null,
	classification_code: null,
	classification_name: null,
	materials: ['steel'],
	material_layers: [],
	layer_count: 0,
	properties: [],
	sample_names: ['Elem-1'],
	total_count: 2,
	has_length: false,
	has_area: false,
	has_volume: false,
	has_weight: false
};

const DUP_EXTRACTED: ExtractedBimModel = {
	schema: 'IFC4',
	project_name: 'Plant',
	storeys: ['L1'],
	total_asset_count: 2,
	archetypes: [BASE_ARCH_A],
	buckets: [
		{
			archetype_id: 'A1',
			storey: 'L1',
			element_count: 2,
			length_m: 0,
			length_measured_count: 0,
			area_m2: 0,
			area_measured_count: 0,
			volume_m3: 0,
			volume_measured_count: 0,
			weight_kg: 0,
			weight_measured_count: 0,
			sample_express_ids: [1, 2],
			element_ids: [1, 2]
		}
	]
};

const PIPE_REC_A: BimAssetRecord = {
	express_id: 1,
	global_id: 'G1',
	ifc_class: 'IFCPIPESEGMENT',
	original_ifc_class: null,
	continuity: 'contiguous_linear',
	name: 'Elem-1',
	family: 'Pipe',
	type_id: null,
	type_entity: null,
	type_name: 'CHW Pipe',
	object_type: null,
	predefined_type: null,
	operation_type: null,
	storey: 'L1',
	system_name: null,
	system_type: 'Chilled Water',
	service: 'chilled_water',
	nominal_size_mm: 100,
	size_label: null,
	insulated: false,
	insulation_mm: null,
	fire_rating: null,
	is_external: null,
	load_bearing: null,
	has_openings: false,
	classification_code: null,
	classification_name: null,
	materials: ['steel'],
	material_layers: [],
	layer_count: 0,
	properties: [],
	part_ids: [],
	length_m: null,
	area_m2: null,
	volume_m3: null,
	weight_kg: null,
	cleanup_note: null
};

const PROXY_REC_B: BimAssetRecord = {
	...PIPE_REC_A,
	express_id: 2,
	global_id: 'G2',
	ifc_class: 'IFCBUILDINGELEMENTPROXY',
	continuity: 'discontiguous',
	name: 'ProxyRun-2',
	family: 'Proxy',
	type_name: null,
	system_type: null,
	service: null
};

/** Deduplication conserves counts, geometry fills missing metrics, signatures are prefix-typed, merging conserves total_count, and connected proxies inherit class & service. */
export function bimCleanupPipelineSound() {
	if (cleanupCase === 'direct_steps') {
		const measured = new Map<number, ElementMeasure>([
			[1, COMPACT_PIPE_A],
			[2, COMPACT_PIPE_A]
		]);
		const dedup = dropDuplicates(DUP_EXTRACTED, measured);
		if (
			dedup.duplicates !== 1 ||
			dedup.extracted.total_asset_count + dedup.duplicates !== DUP_EXTRACTED.total_asset_count
		) {
			return false;
		}
		const filled = fillFromGeometry(dedup.extracted, measured);
		if (!filled.archetypes.every((a) => a.total_count === 0 || (a.has_length && a.has_volume))) {
			return false;
		}
		const reps = new Map<string, ElementMeasure>([['A1', COMPACT_PIPE_A]]);
		const merged = mergeIdenticalArchetypes(filled, reps);
		const mergedCount = merged.archetypes.reduce((s, a) => s + a.total_count, 0);
		if (mergedCount !== dedup.extracted.total_asset_count) return false;
		const firstArch = merged.archetypes[0];
		return firstArch !== undefined && assetSignature(firstArch, COMPACT_PIPE_A).startsWith('LIN|');
	}

	if (cleanupCase === 'fast_dedup') {
		const measured = new Map<number, ElementMeasure>([
			[1, COMPACT_PIPE_A],
			[2, COMPACT_PIPE_A]
		]);
		const full = cleanupAndMeasure(DUP_EXTRACTED, measured, { auto_split_multi_storey: false });
		return (
			full.duplicates === 1 &&
			full.extracted.total_asset_count === 1 &&
			full.extracted.archetypes.every(
				(a) => typeof a.signature === 'string' && a.signature.startsWith('LIN|')
			)
		);
	}

	const extracted: ExtractedBimModel = {
		schema: 'IFC4',
		project_name: 'Plant',
		storeys: ['L1'],
		total_asset_count: 2,
		archetypes: [
			{ ...BASE_ARCH_A, total_count: 1 },
			{
				...BASE_ARCH_A,
				archetype_id: 'A2',
				representative_express_id: 2,
				ifc_class: 'IFCBUILDINGELEMENTPROXY',
				continuity: 'discontiguous',
				service: null,
				family: 'Proxy',
				type_name: null,
				sample_names: ['ProxyRun-2'],
				total_count: 1
			}
		],
		buckets: [
			{
				archetype_id: 'A1',
				storey: 'L1',
				element_count: 1,
				length_m: 0,
				length_measured_count: 0,
				area_m2: 0,
				area_measured_count: 0,
				volume_m3: 0,
				volume_measured_count: 0,
				weight_kg: 0,
				weight_measured_count: 0,
				sample_express_ids: [1],
				element_ids: [1]
			},
			{
				archetype_id: 'A2',
				storey: 'L1',
				element_count: 1,
				length_m: 0,
				length_measured_count: 0,
				area_m2: 0,
				area_measured_count: 0,
				volume_m3: 0,
				volume_measured_count: 0,
				weight_kg: 0,
				weight_measured_count: 0,
				sample_express_ids: [2],
				element_ids: [2]
			}
		],
		elements: [PIPE_REC_A, PROXY_REC_B],
		topology_edges: [[1, 2]]
	};
	const measured = new Map<number, ElementMeasure>([
		[1, COMPACT_PIPE_A],
		[2, COMPACT_PIPE_B]
	]);
	const full = cleanupAndMeasure(extracted, measured, { auto_split_multi_storey: false });
	return (
		full.duplicates === 0 &&
		full.extracted.total_asset_count === 2 &&
		full.cleanup.upgraded_classes >= 1 &&
		full.cleanup.propagated_services >= 1 &&
		full.extracted.archetypes.every(
			(a) =>
				a.ifc_class === 'IFCPIPESEGMENT' &&
				typeof a.signature === 'string' &&
				a.signature.length > 0
		)
	);
}
