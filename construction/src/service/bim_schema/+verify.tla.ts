// Direct-import formal verification of BIM matrix item narrowing and structural takeoff/config parsing.
import {
	parseBimConfig,
	parseExtractedBimModel,
	parseExtractedBimModelJson,
	toMatrixItem
} from './+service.ts';

type MatrixCase = 'direct' | 'derived_valid' | 'derived_missing_ratio';
type ModelCase = 'valid' | 'bad_json' | 'missing_buckets';

let matrixCase: MatrixCase = 'direct';
let modelCase: ModelCase = 'valid';

export function setSchemaCase(mc: MatrixCase, mdc: ModelCase) {
	matrixCase = mc;
	modelCase = mdc;
}

/** `toMatrixItem` rejects incomplete derived rules, and BIM config/model parsers enforce exact shapes. */
export function bimSchemaValidatorsSound() {
	const item = toMatrixItem({
		code: 'CONC-01',
		name: 'Concrete',
		category: 'bim_asset',
		discipline: 'structural',
		trade_specialty: 'structural',
		ifc_classes: ['IFCSLAB'],
		match_keywords: ['concrete'],
		system_services: null,
		min_size_mm: '100',
		max_size_mm: '300',
		insulated: 'any',
		topology_mode: 'auto',
		unit: 'm3',
		quantity_basis: matrixCase === 'direct' ? 'volume' : 'derived',
		currency: 'SGD',
		unit_rate: '200.00',
		waste_factor_pct: '5',
		carbon_factor: '300',
		derived_from: matrixCase === 'direct' ? null : 'SLAB-01',
		ratio: matrixCase === 'derived_valid' ? '1.5' : null,
		stands_in_for: null,
		active: true,
		notes: null
	});
	if (matrixCase === 'derived_missing_ratio' && item !== null) return false;
	if (matrixCase !== 'derived_missing_ratio' && item === null) return false;

	const cfg = parseBimConfig({
		min_confidence: 0.7,
		duplicate_center_tol_m: 0.05,
		shape_tolerance_pct: 3,
		size_band_step_mm: 25,
		connection_gap_tol_m: 0.05,
		variance_flag_pct: 15,
		auto_reclassify_generic: true,
		auto_split_multi_storey: true,
		auto_deduplicate: true,
		exclude_ifc_classes: ['IFCSPACE'],
		size_bands_mm: [50, 100],
		material_densities: { steel: 7850 },
		service_aliases: { chilled_water: ['chw'] },
		extra_property_keys: [],
		max_visual_archetypes: 100,
		max_proposals: 10,
		max_candidates: 20
	});
	if (cfg === null || parseBimConfig({ min_confidence: 'bad' }) !== null) return false;

	const validObj = {
		schema: 'IFC4',
		project_name: 'Tower A',
		storeys: ['L1'],
		total_asset_count: 1,
		archetypes: [],
		buckets: []
	};
	if (modelCase === 'bad_json') {
		return parseExtractedBimModelJson('{broken') === null;
	}
	if (modelCase === 'missing_buckets') {
		return parseExtractedBimModel({ schema: 'IFC4', project_name: null, storeys: [] }) === null;
	}
	const parsed = parseExtractedBimModelJson(JSON.stringify(validObj));
	return parsed !== null && parsed.schema === 'IFC4';
}
