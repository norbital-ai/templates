// Direct-import formal verification of BIM discipline inference, candidate ranking, pricing, derived rules, and totals.
import type { BimArchetype, ExtractedBimModel, MatrixItem } from '../bim_schema/+service.ts';
import { moneyStr, toDecimal } from '../decimal/+service.ts';
import {
	buildBimCostEstimateFromExtracted,
	computeDerivedTakeoffLines,
	describeArchetypeForAi,
	inferDiscipline,
	priceLineCalc,
	rankCandidateMatrixRules,
	recomputeCostEstimateTotals,
	recomputeTakeoffLine
} from './+service.ts';

type PricingMode = 'matched_with_derived' | 'unmatched' | 'rebar_modelled';

let pricingMode: PricingMode = 'matched_with_derived';

export function setPricingMode(next: PricingMode) {
	pricingMode = next;
}

const ARCH: BimArchetype = {
	archetype_id: 'a1',
	representative_express_id: 10,
	representative_part_ids: [10],
	ifc_class: 'IFCSLAB',
	family: 'Slab',
	type_name: 'RC Slab',
	object_type: null,
	predefined_type: null,
	operation_type: null,
	classification_code: null,
	classification_name: null,
	materials: ['Concrete'],
	material_layers: [],
	layer_count: 0,
	properties: [],
	sample_names: ['Floor Slab'],
	total_count: 2,
	has_length: false,
	has_area: true,
	has_volume: true,
	has_weight: false
};

const MATRIX: readonly MatrixItem[] = [
	{
		code: 'CONC',
		name: 'RC Concrete',
		category: 'bim_asset',
		discipline: 'structural',
		trade_specialty: 'structural',
		ifc_classes: ['IFCSLAB'],
		match_keywords: ['concrete'],
		unit: 'm3',
		quantity_basis: 'volume',
		currency: 'SGD',
		unit_rate: '200.00',
		waste_factor_pct: '10',
		carbon_factor: '300',
		active: true
	},
	{
		code: 'REBAR_DER',
		name: 'Derived Rebar',
		category: 'bim_asset',
		discipline: 'structural',
		trade_specialty: 'structural',
		ifc_classes: [],
		match_keywords: [],
		unit: 'kg',
		quantity_basis: 'derived',
		derived_from: 'CONC',
		ratio: '100',
		stands_in_for: 'REBAR_MOD',
		currency: 'SGD',
		unit_rate: '2.00',
		waste_factor_pct: '0',
		carbon_factor: '2',
		active: true
	}
];

/** BIM pricing conserves asset counts, skips derived stand-ins when modelled, and keeps subtotal + contingency exact. */
export function bimPricingAndDerivedConservationSound() {
	if (inferDiscipline('IFCPIPESEGMENT', 'CHW') !== 'mep') return false;
	if (inferDiscipline('IFCSLAB', 'Concrete') !== 'structural') return false;
	const ranked = rankCandidateMatrixRules([ARCH], MATRIX, 5);
	if (ranked.length !== 1 || ranked[0]?.code !== 'CONC') return false;
	if (!describeArchetypeForAi(ARCH).includes('class=IFCSLAB')) return false;

	const calc = priceLineCalc(toDecimal('10'), '10', '200', '300');
	if (moneyStr(calc.amount) !== '2200.00') return false;

	const extracted: ExtractedBimModel = {
		schema: 'IFC4',
		project_name: 'Tower',
		storeys: ['L1'],
		total_asset_count: 2,
		archetypes: [ARCH],
		buckets: [
			{
				archetype_id: 'a1',
				storey: 'L1',
				element_count: 2,
				length_m: 0,
				length_measured_count: 0,
				area_m2: 50,
				area_measured_count: 2,
				volume_m3: 10,
				volume_measured_count: 2,
				weight_kg: 0,
				weight_measured_count: 0,
				sample_express_ids: [10, 11]
			}
		]
	};

	const estimate = buildBimCostEstimateFromExtracted({
		extracted,
		matrix: MATRIX,
		currency: 'SGD',
		ai_decisions:
			pricingMode === 'unmatched'
				? {}
				: { a1: { matrix_code: 'CONC', method: 'rule', confidence: 1, reason: 'Matched' } },
		contingency_pct: '10'
	});
	if (estimate.classified_asset_count + estimate.unmatched_asset_count !== 2) return false;

	const derivedCheck = computeDerivedTakeoffLines(
		MATRIX,
		new Map([
			['CONC::L1', { storey: 'L1', measured_qty: toDecimal('10'), unit: 'm3' }],
			...(pricingMode === 'rebar_modelled'
				? [['REBAR_MOD::L1', { storey: 'L1', measured_qty: toDecimal('500'), unit: 'kg' }] as const]
				: [])
		])
	);
	if (pricingMode === 'rebar_modelled' && derivedCheck.length !== 0) return false;
	if (pricingMode !== 'rebar_modelled' && derivedCheck.length !== 1) return false;

	const firstLine = estimate.bim_assets[0];
	if (firstLine === undefined) return false;
	const overridden = recomputeTakeoffLine(firstLine, { unit_rate: '100.00' });
	const recomputed = recomputeCostEstimateTotals({
		bim_assets: [overridden],
		contingency_pct: '0'
	});
	return overridden.status === 'override' && recomputed.bim_subtotal === overridden.amount;
}
