// Direct-import formal verification of BIM tap resolution, new item defaults, instant BOQ reclassification, and 4D GlobalId remapping.
import type { BimTakeoffLine, ExtractedBimModel, MatrixItem } from '../bim_schema/+service.ts';
import {
	recomputeEstimateAfterReclassify,
	remapTaskExpressIdsFromGlobalIds,
	resolveTappedElement,
	suggestNewMatrixItemDefaults,
	type AssetMappingRef
} from './+service.ts';

type ReclassMode =
	'extracted_assign' | 'extracted_unassign' | 'fallback_assign' | 'fallback_unassign';
type RemapState = 'same' | 'moved';

let reclassMode: ReclassMode = 'extracted_assign';
let remapState: RemapState = 'moved';

export function setReclassMode(next: ReclassMode) {
	reclassMode = next;
}

export function setRemapState(next: RemapState) {
	remapState = next;
}

const PIPE_ITEM: MatrixItem = {
	code: 'MEP-PIPE-100',
	name: 'Chilled Water Pipe DN100',
	category: 'bim_asset',
	discipline: 'mep',
	trade_specialty: 'hvac',
	ifc_classes: ['IFCPIPESEGMENT'],
	match_keywords: ['chilled'],
	unit: 'm',
	quantity_basis: 'length',
	currency: 'SGD',
	unit_rate: '50.00',
	waste_factor_pct: '0',
	carbon_factor: '10',
	active: true
};

const EXTRACTED: ExtractedBimModel = {
	schema: 'IFC4',
	project_name: 'Tower',
	storeys: ['L1'],
	total_asset_count: 1,
	archetypes: [
		{
			archetype_id: 'A1',
			representative_express_id: 101,
			representative_part_ids: [],
			ifc_class: 'IFCPIPESEGMENT',
			continuity: 'contiguous_linear',
			service: 'chilled_water',
			signature: 'LIN|IFCPIPESEGMENT|chilled_water|DN100',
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
			sample_names: ['CHW-1'],
			total_count: 1,
			has_length: true,
			has_area: false,
			has_volume: false,
			has_weight: false
		}
	],
	buckets: [
		{
			archetype_id: 'A1',
			storey: 'L1',
			element_count: 1,
			length_m: 10,
			length_measured_count: 1,
			area_m2: 0,
			area_measured_count: 0,
			volume_m3: 0,
			volume_measured_count: 0,
			weight_kg: 0,
			weight_measured_count: 0,
			sample_express_ids: [101],
			element_ids: [101]
		}
	]
};

const BASE_LINE: BimTakeoffLine = {
	asset_key: 'UNMATCHED::A1::L1',
	ifc_class: 'IFCPIPESEGMENT',
	classification: 'CHW Pipe',
	discipline: 'mep',
	storey: 'L1',
	element_count: 1,
	measured_qty: '10',
	unit: 'm',
	quantity_basis: 'length',
	matrix_code: null,
	unit_rate: '0',
	waste_factor_pct: '0',
	priced_qty: '10',
	amount: '0',
	carbon_factor: '0',
	carbon: '0',
	status: 'unmatched',
	sample_express_ids: [101]
};

const MAPPING: AssetMappingRef<string, string> = {
	id: 'map_1',
	revision: 1,
	signature: 'LIN|IFCPIPESEGMENT|chilled_water|DN100',
	label: 'CHW Pipe',
	ifc_class: 'IFCPIPESEGMENT',
	continuity: 'contiguous_linear',
	service: 'chilled_water',
	source: 'system_1',
	review_status: 'pending',
	item_id: null
};

/** New item code suggestions avoid collisions, taps resolve elements, reclassification updates BOQ totals deterministically, and 4D remapping only writes changed tasks. */
export function bimReclassifySound() {
	const first = suggestNewMatrixItemDefaults({
		label: 'Sprinkler Pipe',
		ifcClass: 'IFCPIPESEGMENT',
		service: 'fire'
	});
	const second = suggestNewMatrixItemDefaults({
		label: 'Sprinkler Pipe',
		ifcClass: 'IFCPIPESEGMENT',
		service: 'fire',
		existingCodes: [first.code]
	});
	if (first.discipline !== 'mep' || first.unit !== 'm' || second.code === first.code) return false;

	const tap = resolveTappedElement({
		expressId: 101,
		ifcClassHint: 'IFCPIPESEGMENT',
		extracted: reclassMode.startsWith('extracted') ? EXTRACTED : null,
		estimateLines: [BASE_LINE],
		mappings: [MAPPING]
	});
	if (tap === null || !tap.expressIds.includes(101)) return false;

	const recomputed =
		reclassMode === 'extracted_assign'
			? recomputeEstimateAfterReclassify({
					extracted: EXTRACTED,
					estimateLines: [BASE_LINE],
					contingencyPct: '0',
					currency: 'SGD',
					matrix: [PIPE_ITEM],
					mappings: [MAPPING],
					override: { mode: 'archetype', archetypeId: 'A1', nextItem: PIPE_ITEM }
				})
			: reclassMode === 'extracted_unassign'
				? recomputeEstimateAfterReclassify({
						extracted: EXTRACTED,
						estimateLines: [BASE_LINE],
						contingencyPct: '0',
						currency: 'SGD',
						matrix: [PIPE_ITEM],
						mappings: [MAPPING],
						override: { mode: 'archetype', archetypeId: 'A1', nextItem: null }
					})
				: reclassMode === 'fallback_assign'
					? recomputeEstimateAfterReclassify({
							extracted: null,
							estimateLines: [BASE_LINE],
							contingencyPct: '0',
							currency: 'SGD',
							matrix: [PIPE_ITEM],
							mappings: [MAPPING],
							override: {
								mode: 'estimate_line',
								lineKey: BASE_LINE.asset_key,
								nextItem: PIPE_ITEM
							}
						})
					: recomputeEstimateAfterReclassify({
							extracted: null,
							estimateLines: [
								{ ...BASE_LINE, matrix_code: 'MEP-PIPE-100', asset_key: 'MEP-PIPE-100::L1' }
							],
							contingencyPct: '0',
							currency: 'SGD',
							matrix: [PIPE_ITEM],
							mappings: [MAPPING],
							override: {
								mode: 'estimate_line',
								previousMatrixCode: 'MEP-PIPE-100',
								nextItem: null
							}
						});

	if (reclassMode === 'extracted_assign' || reclassMode === 'fallback_assign') {
		if (recomputed.bim_subtotal !== '500.00' || recomputed.total_estimate !== '500.00')
			return false;
	} else if (recomputed.bim_subtotal !== '0.00') {
		return false;
	}

	const remapped = remapTaskExpressIdsFromGlobalIds(
		[{ id: 't1', revision: 1, bim_express_ids: [101], bim_global_ids: ['G-101'] }],
		remapState === 'same' ? { '101': 'G-101' } : { '205': 'G-101' }
	);
	if (remapState === 'same' && remapped.length !== 0) return false;
	if (
		remapState === 'moved' &&
		(remapped.length !== 1 || remapped[0]?.bim_express_ids[0] !== 205)
	) {
		return false;
	}
	return true;
}
