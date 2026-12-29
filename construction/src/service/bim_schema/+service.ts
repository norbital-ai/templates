/**
 * Pure zero-runtime-dep BIM domain types, `toMatrixItem` narrowing, and structural validators
 * for `BimConfig` and `ExtractedBimModel` shared across browser workers, UI, and server automations.
 */
import type { Row } from '@norbital-ai/fuselage';
import type { DecimalLike } from '../decimal/+service.ts';

export type ContinuityMode = 'discontiguous' | 'contiguous_linear' | 'contiguous_planar';

export type BimConfig = {
	readonly min_confidence: number;
	readonly duplicate_center_tol_m: number;
	readonly shape_tolerance_pct: number;
	readonly size_band_step_mm: number;
	readonly connection_gap_tol_m: number;
	readonly variance_flag_pct: number;
	readonly auto_reclassify_generic: boolean;
	readonly auto_split_multi_storey: boolean;
	readonly auto_deduplicate: boolean;
	readonly exclude_ifc_classes: readonly string[];
	readonly size_bands_mm: readonly number[];
	readonly material_densities: Readonly<Record<string, number>>;
	readonly service_aliases: Readonly<Record<string, readonly string[]>>;
	readonly extra_property_keys: readonly string[];
	readonly max_visual_archetypes: number;
	readonly max_proposals: number;
	readonly max_candidates: number;
};

export type BimSettingsRow = Partial<
	Pick<
		Row<'bim_settings'>,
		| 'min_confidence'
		| 'duplicate_center_tol_m'
		| 'shape_tolerance_pct'
		| 'size_band_step_mm'
		| 'connection_gap_tol_m'
		| 'variance_flag_pct'
		| 'auto_reclassify_generic'
		| 'auto_split_multi_storey'
		| 'auto_deduplicate'
		| 'exclude_ifc_classes'
		| 'size_bands_mm'
		| 'material_densities'
		| 'service_aliases'
		| 'extra_property_keys'
		| 'max_visual_archetypes'
		| 'max_proposals'
		| 'max_candidates'
	>
>;

export type BimCleanupReport = {
	readonly upgraded_classes: number;
	readonly propagated_services: number;
	readonly split_mixed_archetypes: number;
	readonly multi_storey_splits: number;
	readonly dropped_duplicates: number;
	readonly variance_warnings: number;
	readonly dropped_duplicate_ids?: readonly number[];
};

export type BimAssetRecord = {
	readonly express_id: number;
	readonly global_id: string | null;
	readonly ifc_class: string;
	readonly original_ifc_class: string | null;
	readonly continuity: ContinuityMode;
	readonly name: string;
	readonly family: string;
	readonly type_id: number | null;
	readonly type_entity: string | null;
	readonly type_name: string | null;
	readonly object_type: string | null;
	readonly predefined_type: string | null;
	readonly operation_type: string | null;
	readonly storey: string;
	readonly system_name: string | null;
	readonly system_type: string | null;
	readonly service: string | null;
	readonly nominal_size_mm: number | null;
	readonly size_label: string | null;
	readonly insulated: boolean;
	readonly insulation_mm: number | null;
	readonly fire_rating: string | null;
	readonly is_external: boolean | null;
	readonly load_bearing: boolean | null;
	readonly has_openings: boolean;
	readonly classification_code: string | null;
	readonly classification_name: string | null;
	readonly materials: readonly string[];
	readonly material_layers: readonly string[];
	readonly layer_count: number;
	readonly properties: readonly string[];
	readonly part_ids: readonly number[];
	readonly length_m: number | null;
	readonly area_m2: number | null;
	readonly volume_m3: number | null;
	readonly weight_kg: number | null;
	readonly width_mm?: number | null;
	readonly height_mm?: number | null;
	readonly thickness_mm?: number | null;
	readonly riser_mm?: number | null;
	readonly tread_mm?: number | null;
	readonly slope_pct?: number | null;
	readonly has_sgpset?: boolean;
	readonly cleanup_note: string | null;
};

export type BimArchetype = {
	readonly archetype_id: string;
	readonly representative_express_id: number;
	readonly representative_part_ids: readonly number[];
	readonly ifc_class: string;
	readonly original_ifc_class?: string | null;
	readonly continuity?: ContinuityMode;
	readonly service?: string | null;
	readonly nominal_size_mm?: number | null;
	readonly size_band?: string | null;
	readonly min_width_mm?: number | null;
	readonly min_height_mm?: number | null;
	readonly min_thickness_mm?: number | null;
	readonly max_thickness_mm?: number | null;
	readonly max_riser_mm?: number | null;
	readonly min_tread_mm?: number | null;
	readonly max_slope_pct?: number | null;
	readonly has_sgpset?: boolean;
	readonly dim_outlier_ids?: readonly number[];
	readonly insulated?: boolean;
	readonly connected_equipment?: readonly string[];
	readonly cleanup_note?: string | null;
	readonly family: string;
	readonly type_name: string | null;
	readonly object_type: string | null;
	readonly predefined_type: string | null;
	readonly operation_type: string | null;
	readonly classification_code: string | null;
	readonly classification_name: string | null;
	readonly materials: readonly string[];
	readonly material_layers: readonly string[];
	readonly layer_count: number;
	readonly properties: readonly string[];
	readonly sample_names: readonly string[];
	readonly total_count: number;
	readonly has_length: boolean;
	readonly has_area: boolean;
	readonly has_volume: boolean;
	readonly has_weight: boolean;
	readonly visual_file?: string;
	readonly signature?: string;
	readonly context_neighbor_ids?: readonly number[];
	readonly nearby_archetypes?: readonly {
		readonly archetype_id: string;
		readonly min_dist_m: number;
	}[];
};

export type BimStoreyBucket = {
	readonly archetype_id: string;
	readonly storey: string;
	readonly element_count: number;
	readonly length_m: number;
	readonly length_measured_count: number;
	readonly area_m2: number;
	readonly area_measured_count: number;
	readonly volume_m3: number;
	readonly volume_measured_count: number;
	readonly weight_kg: number;
	readonly weight_measured_count: number;
	readonly sample_express_ids: readonly number[];
	readonly quantity_warning?: string | null;
	readonly element_ids?: readonly number[];
};

/** Stored (or worker-transferred) takeoff as written by browser and read by pricing automation. */
export type ExtractedBimModel = {
	readonly schema: string;
	readonly project_name: string | null;
	readonly crs_name?: string | null;
	readonly sgpset_count?: number;
	readonly storeys: readonly string[];
	readonly storey_elevations?: Readonly<Record<string, number>>;
	readonly total_asset_count: number;
	readonly archetypes: readonly BimArchetype[];
	readonly buckets: readonly BimStoreyBucket[];
	readonly element_global_ids?: Readonly<Record<string, string>>;
	readonly overview_views?: readonly {
		readonly label: string;
		readonly kind: 'building' | 'storey';
		readonly storey?: string;
		readonly visual_file: string;
	}[];
	readonly cleanup?: BimCleanupReport;
	readonly elements?: readonly BimAssetRecord[];
	readonly topology_edges?: readonly (readonly [number, number])[];
	readonly assemblies?: Readonly<Record<string, readonly number[]>>;
};

export type IfcStreamStats = {
	readonly statements_scanned: number;
	readonly relevant_statements: number;
	readonly raw_assets: number;
};

export type MatrixDiscipline = Row<'item_matrix'>['discipline'];
export type MatrixUnit = Row<'item_matrix'>['unit'];
export type MatrixQuantityBasis = Row<'item_matrix'>['quantity_basis'];
export type DirectQuantityBasis = Exclude<MatrixQuantityBasis, 'derived'>;

type MatrixItemBase = {
	readonly code: string;
	readonly name: string;
	readonly category: 'bim_asset' | 'additional_cost';
	readonly discipline: MatrixDiscipline;
	readonly trade_specialty: string | null;
	readonly ifc_classes: readonly string[];
	readonly match_keywords: readonly string[];
	readonly system_services?: readonly string[] | null;
	readonly min_size_mm?: number | null;
	readonly max_size_mm?: number | null;
	readonly insulated?: 'any' | 'insulated' | 'uninsulated' | null;
	readonly topology_mode?:
		'auto' | 'discontiguous' | 'contiguous_linear' | 'contiguous_planar' | null;
	readonly unit: MatrixUnit;
	readonly currency: string;
	readonly unit_rate: DecimalLike;
	readonly waste_factor_pct: DecimalLike;
	readonly carbon_factor: DecimalLike;
	readonly active: boolean;
	readonly notes?: string | null;
};

export type DerivedMatrixItem = MatrixItemBase & {
	readonly quantity_basis: 'derived';
	readonly derived_from: string;
	readonly ratio: DecimalLike;
	readonly stands_in_for?: string | null;
};

export type DirectMatrixItem = MatrixItemBase & {
	readonly quantity_basis: DirectQuantityBasis;
	readonly derived_from?: null;
	readonly ratio?: null;
	readonly stands_in_for?: null;
};

export type MatrixItem = DirectMatrixItem | DerivedMatrixItem;

const optNum = (raw: string | number | null | undefined): number | null => {
	if (raw == null) return null;
	if (typeof raw === 'string' && raw.trim() === '') return null;
	const n = typeof raw === 'number' ? raw : Number(raw);
	return Number.isFinite(n) ? n : null;
};

/** Narrows a queried `item_matrix` row into a validated `MatrixItem` union member. */
export function toMatrixItem(
	r: Pick<
		Row<'item_matrix'>,
		| 'code'
		| 'name'
		| 'category'
		| 'discipline'
		| 'trade_specialty'
		| 'ifc_classes'
		| 'match_keywords'
		| 'system_services'
		| 'min_size_mm'
		| 'max_size_mm'
		| 'insulated'
		| 'topology_mode'
		| 'unit'
		| 'quantity_basis'
		| 'currency'
		| 'unit_rate'
		| 'waste_factor_pct'
		| 'carbon_factor'
		| 'derived_from'
		| 'ratio'
		| 'stands_in_for'
		| 'active'
		| 'notes'
	>
): MatrixItem | null {
	const base: MatrixItemBase = {
		code: r.code,
		name: r.name,
		category: r.category,
		discipline: r.discipline,
		trade_specialty: r.trade_specialty,
		ifc_classes: r.ifc_classes ?? [],
		match_keywords: r.match_keywords ?? [],
		system_services: r.system_services ?? [],
		min_size_mm: optNum(r.min_size_mm),
		max_size_mm: optNum(r.max_size_mm),
		insulated: r.insulated,
		topology_mode: r.topology_mode,
		unit: r.unit,
		currency: r.currency,
		unit_rate: r.unit_rate,
		waste_factor_pct: r.waste_factor_pct,
		carbon_factor: r.carbon_factor,
		active: r.active,
		notes: r.notes
	};
	if (r.quantity_basis === 'derived') {
		if (!r.derived_from || r.ratio == null) return null;
		return {
			...base,
			quantity_basis: 'derived',
			derived_from: r.derived_from,
			ratio: r.ratio,
			stands_in_for: r.stands_in_for
		};
	}
	return {
		...base,
		quantity_basis: r.quantity_basis
	};
}

export type MatchMethod = 'rule' | 'ai_sys1' | 'ai_sys2' | 'override';
export const UNKNOWN_CATALOG_CHOICE = 'unknown_unseen_catalog' as const;

export type ArchetypeDecision = {
	readonly matrix_code: string | null;
	readonly method: MatchMethod;
	readonly confidence: number;
	readonly reason: string;
};

export type BimTakeoffLine = NonNullable<Row<'cost_estimates'>['bim_assets']>[number];

export type BimCostEstimateResult = {
	readonly bim_asset_count: number;
	readonly archetype_count: number;
	readonly classified_asset_count: number;
	readonly ai_classified_count: number;
	readonly unmatched_asset_count: number;
	readonly bim_assets: readonly BimTakeoffLine[];
	readonly bim_subtotal: string;
	readonly contingency_amount: string;
	readonly total_estimate: string;
};

export type SopAuthority = 'corenet_x' | 'bca' | 'scdf' | 'pub' | 'ura' | 'company_sop';
export type SopSeverity = 'error' | 'warning' | 'info';
export type SopScope = 'model' | 'element' | 'estimate';
export type SopOperator = 'gte' | 'lte' | 'eq' | 'contains' | 'present';
export type SopMetric =
	| 'schema_version'
	| 'georef_crs'
	| 'sgpset_coverage_pct'
	| 'unassigned_storey_pct'
	| 'proxy_ratio_pct'
	| 'duplicate_count'
	| 'mep_untagged_pct'
	| 'min_width_mm'
	| 'min_height_mm'
	| 'min_thickness_mm'
	| 'max_thickness_mm'
	| 'max_riser_mm'
	| 'min_tread_mm'
	| 'max_slope_pct'
	| 'required_property'
	| 'required_material'
	| 'required_service'
	| 'min_classified_pct'
	| 'max_unmatched_count'
	| 'max_variance_warnings'
	| 'semantic_check';

export type SopRule = {
	readonly code: string;
	readonly name: string;
	readonly authority: SopAuthority;
	readonly severity: SopSeverity;
	readonly scope: SopScope;
	readonly metric: SopMetric;
	readonly operator: SopOperator;
	readonly threshold_num?: string | number | null;
	readonly threshold_text?: string | null;
	readonly ifc_classes?: readonly string[] | null;
	readonly name_contains?: readonly string[] | null;
	readonly service_filter?: readonly string[] | null;
	readonly clause_ref?: string | null;
	readonly remediation?: string | null;
	readonly active: boolean;
};

export type BimComplianceFinding = {
	readonly rule_code: string;
	readonly rule_name: string;
	readonly authority: SopAuthority;
	readonly severity: SopSeverity;
	readonly status: 'pass' | 'warning' | 'fail';
	readonly actual: string;
	readonly expected: string;
	readonly affected_count: number;
	readonly clause_ref?: string | null;
	readonly remediation?: string | null;
	readonly sample_express_ids?: readonly number[];
};

export type BimComplianceReport = {
	readonly checked_at: string;
	readonly total_rules: number;
	readonly pass_count: number;
	readonly warn_count: number;
	readonly fail_count: number;
	readonly score_pct: number;
	readonly findings: readonly BimComplianceFinding[];
};

// ── Pure structural validators (zero runtime deps; shared across browser, worker, and server) ──

const isRec = (u: unknown): u is Readonly<Record<string, unknown>> =>
	typeof u === 'object' && u !== null && !Array.isArray(u);
const isNum = (u: unknown): u is number => typeof u === 'number' && Number.isFinite(u);
const isStr = (u: unknown): u is string => typeof u === 'string';
const isBool = (u: unknown): u is boolean => typeof u === 'boolean';
const isNullStr = (u: unknown): u is string | null => u === null || isStr(u);
const isNullNum = (u: unknown): u is number | null => u === null || isNum(u);
const isNullBool = (u: unknown): u is boolean | null => u === null || isBool(u);
const isStrArr = (u: unknown): u is readonly string[] => Array.isArray(u) && u.every(isStr);
const isNumArr = (u: unknown): u is readonly number[] => Array.isArray(u) && u.every(isNum);
const isContinuity = (u: unknown): u is ContinuityMode =>
	u === 'discontiguous' || u === 'contiguous_linear' || u === 'contiguous_planar';

function parseNumRecord(u: unknown): Readonly<Record<string, number>> | null {
	if (!isRec(u)) return null;
	const out: Record<string, number> = {};
	for (const [k, v] of Object.entries(u)) {
		if (!isNum(v)) return null;
		out[k] = v;
	}
	return out;
}

function parseStrRecord(u: unknown): Readonly<Record<string, string>> | null {
	if (!isRec(u)) return null;
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(u)) {
		if (!isStr(v)) return null;
		out[k] = v;
	}
	return out;
}

function parseStrArrRecord(u: unknown): Readonly<Record<string, readonly string[]>> | null {
	if (!isRec(u)) return null;
	const out: Record<string, readonly string[]> = {};
	for (const [k, v] of Object.entries(u)) {
		if (!isStrArr(v)) return null;
		out[k] = v;
	}
	return out;
}

function parseNumArrRecord(u: unknown): Readonly<Record<string, readonly number[]>> | null {
	if (!isRec(u)) return null;
	const out: Record<string, readonly number[]> = {};
	for (const [k, v] of Object.entries(u)) {
		if (!isNumArr(v)) return null;
		out[k] = v;
	}
	return out;
}

export function parseBimConfig(raw: unknown): BimConfig | null {
	if (!isRec(raw)) return null;
	const densities = parseNumRecord(raw['material_densities']);
	const aliases = parseStrArrRecord(raw['service_aliases']);
	if (
		!isNum(raw['min_confidence']) ||
		!isNum(raw['duplicate_center_tol_m']) ||
		!isNum(raw['shape_tolerance_pct']) ||
		!isNum(raw['size_band_step_mm']) ||
		!isNum(raw['connection_gap_tol_m']) ||
		!isNum(raw['variance_flag_pct']) ||
		!isBool(raw['auto_reclassify_generic']) ||
		!isBool(raw['auto_split_multi_storey']) ||
		!isBool(raw['auto_deduplicate']) ||
		!isStrArr(raw['exclude_ifc_classes']) ||
		!isNumArr(raw['size_bands_mm']) ||
		densities === null ||
		aliases === null ||
		!isStrArr(raw['extra_property_keys']) ||
		!isNum(raw['max_visual_archetypes']) ||
		!isNum(raw['max_proposals']) ||
		!isNum(raw['max_candidates'])
	) {
		return null;
	}
	return {
		min_confidence: raw['min_confidence'],
		duplicate_center_tol_m: raw['duplicate_center_tol_m'],
		shape_tolerance_pct: raw['shape_tolerance_pct'],
		size_band_step_mm: raw['size_band_step_mm'],
		connection_gap_tol_m: raw['connection_gap_tol_m'],
		variance_flag_pct: raw['variance_flag_pct'],
		auto_reclassify_generic: raw['auto_reclassify_generic'],
		auto_split_multi_storey: raw['auto_split_multi_storey'],
		auto_deduplicate: raw['auto_deduplicate'],
		exclude_ifc_classes: raw['exclude_ifc_classes'],
		size_bands_mm: raw['size_bands_mm'],
		material_densities: densities,
		service_aliases: aliases,
		extra_property_keys: raw['extra_property_keys'],
		max_visual_archetypes: raw['max_visual_archetypes'],
		max_proposals: raw['max_proposals'],
		max_candidates: raw['max_candidates']
	};
}

function parseCleanupReport(raw: unknown): BimCleanupReport | null {
	if (!isRec(raw)) return null;
	if (
		!isNum(raw['upgraded_classes']) ||
		!isNum(raw['propagated_services']) ||
		!isNum(raw['split_mixed_archetypes']) ||
		!isNum(raw['multi_storey_splits']) ||
		!isNum(raw['dropped_duplicates']) ||
		!isNum(raw['variance_warnings'])
	) {
		return null;
	}
	const dropped = raw['dropped_duplicate_ids'];
	if (dropped !== undefined && !isNumArr(dropped)) return null;
	return {
		upgraded_classes: raw['upgraded_classes'],
		propagated_services: raw['propagated_services'],
		split_mixed_archetypes: raw['split_mixed_archetypes'],
		multi_storey_splits: raw['multi_storey_splits'],
		dropped_duplicates: raw['dropped_duplicates'],
		variance_warnings: raw['variance_warnings'],
		...(dropped === undefined ? {} : { dropped_duplicate_ids: dropped })
	};
}

function parseArchetype(raw: unknown): BimArchetype | null {
	if (!isRec(raw)) return null;
	if (
		!isStr(raw['archetype_id']) ||
		!isNum(raw['representative_express_id']) ||
		!isNumArr(raw['representative_part_ids']) ||
		!isStr(raw['ifc_class']) ||
		!isStr(raw['family']) ||
		!isNullStr(raw['type_name']) ||
		!isNullStr(raw['object_type']) ||
		!isNullStr(raw['predefined_type']) ||
		!isNullStr(raw['operation_type']) ||
		!isNullStr(raw['classification_code']) ||
		!isNullStr(raw['classification_name']) ||
		!isStrArr(raw['materials']) ||
		!isStrArr(raw['material_layers']) ||
		!isNum(raw['layer_count']) ||
		!isStrArr(raw['properties']) ||
		!isStrArr(raw['sample_names']) ||
		!isNum(raw['total_count']) ||
		!isBool(raw['has_length']) ||
		!isBool(raw['has_area']) ||
		!isBool(raw['has_volume']) ||
		!isBool(raw['has_weight'])
	) {
		return null;
	}
	const continuity = raw['continuity'];
	if (continuity !== undefined && !isContinuity(continuity)) return null;
	const nearbyRaw = raw['nearby_archetypes'];
	let nearby: { readonly archetype_id: string; readonly min_dist_m: number }[] | undefined;
	if (nearbyRaw !== undefined) {
		if (!Array.isArray(nearbyRaw)) return null;
		nearby = [];
		for (const n of nearbyRaw) {
			if (!isRec(n) || !isStr(n['archetype_id']) || !isNum(n['min_dist_m'])) return null;
			nearby.push({ archetype_id: n['archetype_id'], min_dist_m: n['min_dist_m'] });
		}
	}
	const origClass = raw['original_ifc_class'];
	if (origClass !== undefined && !isNullStr(origClass)) return null;
	const service = raw['service'];
	if (service !== undefined && !isNullStr(service)) return null;
	const sizeBand = raw['size_band'];
	if (sizeBand !== undefined && !isNullStr(sizeBand)) return null;
	const cleanupNote = raw['cleanup_note'];
	if (cleanupNote !== undefined && !isNullStr(cleanupNote)) return null;
	const nominalSize = raw['nominal_size_mm'];
	if (nominalSize !== undefined && !isNullNum(nominalSize)) return null;
	const minWidth = raw['min_width_mm'];
	if (minWidth !== undefined && !isNullNum(minWidth)) return null;
	const minHeight = raw['min_height_mm'];
	if (minHeight !== undefined && !isNullNum(minHeight)) return null;
	const minThickness = raw['min_thickness_mm'];
	if (minThickness !== undefined && !isNullNum(minThickness)) return null;
	const maxThickness = raw['max_thickness_mm'];
	if (maxThickness !== undefined && !isNullNum(maxThickness)) return null;
	const maxRiser = raw['max_riser_mm'];
	if (maxRiser !== undefined && !isNullNum(maxRiser)) return null;
	const minTread = raw['min_tread_mm'];
	if (minTread !== undefined && !isNullNum(minTread)) return null;
	const maxSlope = raw['max_slope_pct'];
	if (maxSlope !== undefined && !isNullNum(maxSlope)) return null;
	const hasSgpset = raw['has_sgpset'];
	if (hasSgpset !== undefined && !isBool(hasSgpset)) return null;
	const insulated = raw['insulated'];
	if (insulated !== undefined && !isBool(insulated)) return null;
	const dimOutliers = raw['dim_outlier_ids'];
	if (dimOutliers !== undefined && !isNumArr(dimOutliers)) return null;
	const connected = raw['connected_equipment'];
	if (connected !== undefined && !isStrArr(connected)) return null;
	const visualFile = raw['visual_file'];
	if (visualFile !== undefined && !isStr(visualFile)) return null;
	const signature = raw['signature'];
	if (signature !== undefined && !isStr(signature)) return null;
	const neighbors = raw['context_neighbor_ids'];
	if (neighbors !== undefined && !isNumArr(neighbors)) return null;

	return {
		archetype_id: raw['archetype_id'],
		representative_express_id: raw['representative_express_id'],
		representative_part_ids: raw['representative_part_ids'],
		ifc_class: raw['ifc_class'],
		family: raw['family'],
		type_name: raw['type_name'],
		object_type: raw['object_type'],
		predefined_type: raw['predefined_type'],
		operation_type: raw['operation_type'],
		classification_code: raw['classification_code'],
		classification_name: raw['classification_name'],
		materials: raw['materials'],
		material_layers: raw['material_layers'],
		layer_count: raw['layer_count'],
		properties: raw['properties'],
		sample_names: raw['sample_names'],
		total_count: raw['total_count'],
		has_length: raw['has_length'],
		has_area: raw['has_area'],
		has_volume: raw['has_volume'],
		has_weight: raw['has_weight'],
		...(origClass !== undefined ? { original_ifc_class: origClass } : {}),
		...(continuity !== undefined ? { continuity } : {}),
		...(service !== undefined ? { service } : {}),
		...(nominalSize !== undefined ? { nominal_size_mm: nominalSize } : {}),
		...(sizeBand !== undefined ? { size_band: sizeBand } : {}),
		...(minWidth !== undefined ? { min_width_mm: minWidth } : {}),
		...(minHeight !== undefined ? { min_height_mm: minHeight } : {}),
		...(minThickness !== undefined ? { min_thickness_mm: minThickness } : {}),
		...(maxThickness !== undefined ? { max_thickness_mm: maxThickness } : {}),
		...(maxRiser !== undefined ? { max_riser_mm: maxRiser } : {}),
		...(minTread !== undefined ? { min_tread_mm: minTread } : {}),
		...(maxSlope !== undefined ? { max_slope_pct: maxSlope } : {}),
		...(hasSgpset !== undefined ? { has_sgpset: hasSgpset } : {}),
		...(dimOutliers !== undefined ? { dim_outlier_ids: dimOutliers } : {}),
		...(insulated !== undefined ? { insulated } : {}),
		...(connected !== undefined ? { connected_equipment: connected } : {}),
		...(cleanupNote !== undefined ? { cleanup_note: cleanupNote } : {}),
		...(visualFile !== undefined ? { visual_file: visualFile } : {}),
		...(signature !== undefined ? { signature } : {}),
		...(neighbors !== undefined ? { context_neighbor_ids: neighbors } : {}),
		...(nearby !== undefined ? { nearby_archetypes: nearby } : {})
	};
}

function parseBucket(raw: unknown): BimStoreyBucket | null {
	if (!isRec(raw)) return null;
	if (
		!isStr(raw['archetype_id']) ||
		!isStr(raw['storey']) ||
		!isNum(raw['element_count']) ||
		!isNum(raw['length_m']) ||
		!isNum(raw['length_measured_count']) ||
		!isNum(raw['area_m2']) ||
		!isNum(raw['area_measured_count']) ||
		!isNum(raw['volume_m3']) ||
		!isNum(raw['volume_measured_count']) ||
		!isNum(raw['weight_kg']) ||
		!isNum(raw['weight_measured_count']) ||
		!isNumArr(raw['sample_express_ids'])
	) {
		return null;
	}
	const warning = raw['quantity_warning'];
	if (warning !== undefined && !isNullStr(warning)) return null;
	const elemIds = raw['element_ids'];
	if (elemIds !== undefined && !isNumArr(elemIds)) return null;
	return {
		archetype_id: raw['archetype_id'],
		storey: raw['storey'],
		element_count: raw['element_count'],
		length_m: raw['length_m'],
		length_measured_count: raw['length_measured_count'],
		area_m2: raw['area_m2'],
		area_measured_count: raw['area_measured_count'],
		volume_m3: raw['volume_m3'],
		volume_measured_count: raw['volume_measured_count'],
		weight_kg: raw['weight_kg'],
		weight_measured_count: raw['weight_measured_count'],
		sample_express_ids: raw['sample_express_ids'],
		...(warning !== undefined ? { quantity_warning: warning } : {}),
		...(elemIds !== undefined ? { element_ids: elemIds } : {})
	};
}

function parseAssetRecord(raw: unknown): BimAssetRecord | null {
	if (!isRec(raw)) return null;
	if (
		!isNum(raw['express_id']) ||
		!isNullStr(raw['global_id']) ||
		!isStr(raw['ifc_class']) ||
		!isNullStr(raw['original_ifc_class']) ||
		!isContinuity(raw['continuity']) ||
		!isStr(raw['name']) ||
		!isStr(raw['family']) ||
		!isNullNum(raw['type_id']) ||
		!isNullStr(raw['type_entity']) ||
		!isNullStr(raw['type_name']) ||
		!isNullStr(raw['object_type']) ||
		!isNullStr(raw['predefined_type']) ||
		!isNullStr(raw['operation_type']) ||
		!isStr(raw['storey']) ||
		!isNullStr(raw['system_name']) ||
		!isNullStr(raw['system_type']) ||
		!isNullStr(raw['service']) ||
		!isNullNum(raw['nominal_size_mm']) ||
		!isNullStr(raw['size_label']) ||
		!isBool(raw['insulated']) ||
		!isNullNum(raw['insulation_mm']) ||
		!isNullStr(raw['fire_rating']) ||
		!isNullBool(raw['is_external']) ||
		!isNullBool(raw['load_bearing']) ||
		!isBool(raw['has_openings']) ||
		!isNullStr(raw['classification_code']) ||
		!isNullStr(raw['classification_name']) ||
		!isStrArr(raw['materials']) ||
		!isStrArr(raw['material_layers']) ||
		!isNum(raw['layer_count']) ||
		!isStrArr(raw['properties']) ||
		!isNumArr(raw['part_ids']) ||
		!isNullNum(raw['length_m']) ||
		!isNullNum(raw['area_m2']) ||
		!isNullNum(raw['volume_m3']) ||
		!isNullNum(raw['weight_kg']) ||
		!isNullStr(raw['cleanup_note'])
	) {
		return null;
	}
	const widthMm = raw['width_mm'];
	if (widthMm !== undefined && !isNullNum(widthMm)) return null;
	const heightMm = raw['height_mm'];
	if (heightMm !== undefined && !isNullNum(heightMm)) return null;
	const thicknessMm = raw['thickness_mm'];
	if (thicknessMm !== undefined && !isNullNum(thicknessMm)) return null;
	const riserMm = raw['riser_mm'];
	if (riserMm !== undefined && !isNullNum(riserMm)) return null;
	const treadMm = raw['tread_mm'];
	if (treadMm !== undefined && !isNullNum(treadMm)) return null;
	const slopePct = raw['slope_pct'];
	if (slopePct !== undefined && !isNullNum(slopePct)) return null;
	const hasSgpset = raw['has_sgpset'];
	if (hasSgpset !== undefined && !isBool(hasSgpset)) return null;
	return {
		express_id: raw['express_id'],
		global_id: raw['global_id'],
		ifc_class: raw['ifc_class'],
		original_ifc_class: raw['original_ifc_class'],
		continuity: raw['continuity'],
		name: raw['name'],
		family: raw['family'],
		type_id: raw['type_id'],
		type_entity: raw['type_entity'],
		type_name: raw['type_name'],
		object_type: raw['object_type'],
		predefined_type: raw['predefined_type'],
		operation_type: raw['operation_type'],
		storey: raw['storey'],
		system_name: raw['system_name'],
		system_type: raw['system_type'],
		service: raw['service'],
		nominal_size_mm: raw['nominal_size_mm'],
		size_label: raw['size_label'],
		insulated: raw['insulated'],
		insulation_mm: raw['insulation_mm'],
		fire_rating: raw['fire_rating'],
		is_external: raw['is_external'],
		load_bearing: raw['load_bearing'],
		has_openings: raw['has_openings'],
		classification_code: raw['classification_code'],
		classification_name: raw['classification_name'],
		materials: raw['materials'],
		material_layers: raw['material_layers'],
		layer_count: raw['layer_count'],
		properties: raw['properties'],
		part_ids: raw['part_ids'],
		length_m: raw['length_m'],
		area_m2: raw['area_m2'],
		volume_m3: raw['volume_m3'],
		weight_kg: raw['weight_kg'],
		cleanup_note: raw['cleanup_note'],
		...(widthMm !== undefined ? { width_mm: widthMm } : {}),
		...(heightMm !== undefined ? { height_mm: heightMm } : {}),
		...(thicknessMm !== undefined ? { thickness_mm: thicknessMm } : {}),
		...(riserMm !== undefined ? { riser_mm: riserMm } : {}),
		...(treadMm !== undefined ? { tread_mm: treadMm } : {}),
		...(slopePct !== undefined ? { slope_pct: slopePct } : {}),
		...(hasSgpset !== undefined ? { has_sgpset: hasSgpset } : {})
	};
}

export function parseExtractedBimModel(raw: unknown): ExtractedBimModel | null {
	if (!isRec(raw)) return null;
	if (
		!isStr(raw['schema']) ||
		!isNullStr(raw['project_name']) ||
		!isStrArr(raw['storeys']) ||
		!isNum(raw['total_asset_count']) ||
		!Array.isArray(raw['archetypes']) ||
		!Array.isArray(raw['buckets'])
	) {
		return null;
	}
	const archetypes: BimArchetype[] = [];
	for (const a of raw['archetypes']) {
		const parsed = parseArchetype(a);
		if (parsed === null) return null;
		archetypes.push(parsed);
	}
	const buckets: BimStoreyBucket[] = [];
	for (const b of raw['buckets']) {
		const parsed = parseBucket(b);
		if (parsed === null) return null;
		buckets.push(parsed);
	}
	const crsName = raw['crs_name'];
	if (crsName !== undefined && !isNullStr(crsName)) return null;
	const sgpsetCount = raw['sgpset_count'];
	if (sgpsetCount !== undefined && !isNum(sgpsetCount)) return null;
	const storeyElevations =
		raw['storey_elevations'] === undefined ? undefined : parseNumRecord(raw['storey_elevations']);
	if (raw['storey_elevations'] !== undefined && storeyElevations === null) return null;
	const globalIds =
		raw['element_global_ids'] === undefined ? undefined : parseStrRecord(raw['element_global_ids']);
	if (raw['element_global_ids'] !== undefined && globalIds === null) return null;
	let overviewViews:
		| {
				readonly label: string;
				readonly kind: 'building' | 'storey';
				readonly storey?: string;
				readonly visual_file: string;
		  }[]
		| undefined;
	if (raw['overview_views'] !== undefined) {
		if (!Array.isArray(raw['overview_views'])) return null;
		overviewViews = [];
		for (const v of raw['overview_views']) {
			if (
				!isRec(v) ||
				!isStr(v['label']) ||
				(v['kind'] !== 'building' && v['kind'] !== 'storey') ||
				!isStr(v['visual_file']) ||
				(v['storey'] !== undefined && !isStr(v['storey']))
			) {
				return null;
			}
			overviewViews.push({
				label: v['label'],
				kind: v['kind'],
				visual_file: v['visual_file'],
				...(v['storey'] === undefined ? {} : { storey: v['storey'] })
			});
		}
	}
	const cleanup = raw['cleanup'] === undefined ? undefined : parseCleanupReport(raw['cleanup']);
	if (raw['cleanup'] !== undefined && cleanup === null) return null;
	let elements: BimAssetRecord[] | undefined;
	if (raw['elements'] !== undefined) {
		if (!Array.isArray(raw['elements'])) return null;
		elements = [];
		for (const el of raw['elements']) {
			const parsed = parseAssetRecord(el);
			if (parsed === null) return null;
			elements.push(parsed);
		}
	}
	let topologyEdges: (readonly [number, number])[] | undefined;
	if (raw['topology_edges'] !== undefined) {
		if (!Array.isArray(raw['topology_edges'])) return null;
		topologyEdges = [];
		for (const edge of raw['topology_edges']) {
			if (!Array.isArray(edge) || edge.length !== 2 || !isNum(edge[0]) || !isNum(edge[1]))
				return null;
			topologyEdges.push([edge[0], edge[1]]);
		}
	}
	const assemblies =
		raw['assemblies'] === undefined ? undefined : parseNumArrRecord(raw['assemblies']);
	if (raw['assemblies'] !== undefined && assemblies === null) return null;

	return {
		schema: raw['schema'],
		project_name: raw['project_name'],
		storeys: raw['storeys'],
		total_asset_count: raw['total_asset_count'],
		archetypes,
		buckets,
		...(crsName !== undefined ? { crs_name: crsName } : {}),
		...(sgpsetCount !== undefined ? { sgpset_count: sgpsetCount } : {}),
		...(storeyElevations !== undefined && storeyElevations !== null
			? { storey_elevations: storeyElevations }
			: {}),
		...(globalIds !== undefined && globalIds !== null ? { element_global_ids: globalIds } : {}),
		...(overviewViews !== undefined ? { overview_views: overviewViews } : {}),
		...(cleanup !== undefined && cleanup !== null ? { cleanup } : {}),
		...(elements !== undefined ? { elements } : {}),
		...(topologyEdges !== undefined ? { topology_edges: topologyEdges } : {}),
		...(assemblies !== undefined && assemblies !== null ? { assemblies } : {})
	};
}

export function parseExtractedBimModelJson(text: string): ExtractedBimModel | null {
	try {
		return parseExtractedBimModel(JSON.parse(text));
	} catch {
		return null;
	}
}
