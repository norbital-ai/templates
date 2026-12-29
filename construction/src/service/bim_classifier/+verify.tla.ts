// Direct-import formal verification of BIM classifier decision gating, request building, mapping persistence planning, and System 2 proposal deduplication.
import {
	UNKNOWN_CATALOG_CHOICE,
	type BimArchetype,
	type MatrixItem
} from '../bim_schema/+service.ts';
import {
	buildCatalogCriteria,
	buildProposalPromptPayload,
	buildRememberedMappingMap,
	buildTextSys1Request,
	buildVisualSys1Request,
	chunkItems,
	decisionOf,
	dedupeFreshArchetypesBySignature,
	labelOfArchetype,
	planAssetMappingWrites,
	planUnseenItemProposals
} from './+service.ts';

type ConfidenceLevel = 'high' | 'low' | 'unknown';
type KnownStatus = 'none' | 'pending' | 'verified';
type CodeCollision = 'fresh' | 'collides';

let confidenceLevel: ConfidenceLevel = 'high';
let knownStatus: KnownStatus = 'none';
let codeCollision: CodeCollision = 'fresh';

export function setConfidenceLevel(next: ConfidenceLevel) {
	confidenceLevel = next;
}

export function setKnownStatus(next: KnownStatus) {
	knownStatus = next;
}

export function setCodeCollision(next: CodeCollision) {
	codeCollision = next;
}

const RULE: MatrixItem = {
	code: 'MEP-CHW-100',
	name: 'Chilled Water Pipe DN100',
	category: 'bim_asset',
	discipline: 'mep',
	trade_specialty: 'hvac',
	ifc_classes: ['IFCPIPESEGMENT'],
	match_keywords: ['chilled'],
	system_services: ['chilled_water'],
	min_size_mm: 80,
	max_size_mm: 125,
	unit: 'm',
	quantity_basis: 'length',
	currency: 'SGD',
	unit_rate: '55.00',
	waste_factor_pct: '0',
	carbon_factor: '12',
	active: true
};

const ARCH_A: BimArchetype = {
	archetype_id: 'A1',
	representative_express_id: 1,
	representative_part_ids: [],
	ifc_class: 'IFCPIPESEGMENT',
	continuity: 'contiguous_linear',
	service: 'chilled_water',
	nominal_size_mm: 100,
	size_band: 'DN100',
	signature: 'LIN|IFCPIPESEGMENT|chilled_water|DN100',
	family: 'Pipe',
	type_name: 'CHW DN100',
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
	total_count: 4,
	has_length: true,
	has_area: false,
	has_volume: false,
	has_weight: false
};

const ARCH_B: BimArchetype = {
	...ARCH_A,
	archetype_id: 'A2',
	representative_express_id: 2
};

/** Confidence gating, verified-review preservation, signature deduplication, and unique collision-free proposal planning hold in every state. */
export function bimClassifierPlanningSound() {
	const chunks = chunkItems([ARCH_A, ARCH_B], 1);
	if (chunks.length !== 2 || chunks[0]?.length !== 1) return false;

	const label = labelOfArchetype(ARCH_A);
	if (!label.includes('CHW DN100')) return false;

	const criteria = buildCatalogCriteria([RULE]);
	if (criteria[UNKNOWN_CATALOG_CHOICE] === undefined || criteria['MEP-CHW-100'] === undefined) {
		return false;
	}

	const ruleByCode = new Map<string, MatrixItem>([['MEP-CHW-100', RULE]]);
	const ans =
		confidenceLevel === 'unknown'
			? { choice: UNKNOWN_CATALOG_CHOICE, confidence: 0.95 }
			: confidenceLevel === 'high'
				? { choice: 'MEP-CHW-100', confidence: 0.92 }
				: { choice: 'MEP-CHW-100', confidence: 0.45 };
	const decA = decisionOf(ans, ruleByCode, ARCH_A, 'AI (System 1)', 0.7);
	const decB = decisionOf(
		{ choice: 'MEP-CHW-100', confidence: 0.5 },
		ruleByCode,
		ARCH_B,
		'AI',
		0.7
	);

	if (confidenceLevel === 'high' && decA.matrix_code !== 'MEP-CHW-100') return false;
	if (confidenceLevel !== 'high' && decA.matrix_code !== null) return false;

	const archById = new Map<string, BimArchetype>([
		['A1', ARCH_A],
		['A2', ARCH_B]
	]);
	const visReq = buildVisualSys1Request(
		{ schema: 'IFC4' },
		'SGD',
		[{ arch: ARCH_A, candidates: [RULE], imageBase64: 'AA==' }],
		archById
	);
	const txtReq = buildTextSys1Request({ schema: 'IFC4', storeys: ['L1'] }, 'SGD', [ARCH_A], [RULE]);
	if (visReq.state.assets.length !== 1 || txtReq.questions['A1']?.type !== 'choice') return false;

	const decisions = { A1: decA, A2: decB };
	const deduped = dedupeFreshArchetypesBySignature([ARCH_A, ARCH_B], decisions);
	if (deduped.length !== 1) return false;
	const winner = deduped[0];
	if (winner === undefined) return false;
	if (confidenceLevel === 'low' && winner.archetype_id !== 'A2') return false;
	if (confidenceLevel !== 'low' && winner.archetype_id !== 'A1') return false;

	const known = buildRememberedMappingMap(
		knownStatus === 'none'
			? []
			: [
					{
						id: 'm1',
						revision: 2,
						signature: 'LIN|IFCPIPESEGMENT|chilled_water|DN100',
						source: 'qs',
						review_status: knownStatus,
						ifc_class: 'IFCPIPESEGMENT',
						continuity: 'contiguous_linear',
						service: 'chilled_water',
						item_id: 'i1'
					}
				],
		[{ id: 'i1', code: 'MEP-CHW-100', active: true }]
	);

	const planned = planAssetMappingWrites({
		freshWithSigs: deduped,
		known,
		decisions,
		pictureBySig: new Map(),
		itemIdByCode: new Map([['MEP-CHW-100', 'i1']]),
		warnedArchetypes: new Set(),
		config: { min_confidence: 0.7 }
	});
	if (knownStatus === 'none' && (planned.creates.length !== 1 || planned.updates.length !== 0)) {
		return false;
	}
	if (knownStatus === 'verified' && planned.updates[0]?.set.review_status !== 'verified') {
		return false;
	}
	if (
		knownStatus === 'pending' &&
		confidenceLevel !== 'high' &&
		planned.updates[0]?.set.review_status !== 'flagged'
	) {
		return false;
	}

	const promptText = buildProposalPromptPayload(
		[ARCH_A],
		[{ code: 'MEP-CHW-100', name: 'CHW', unit: 'm', currency: 'SGD' }],
		'SGD'
	);
	if (!promptText.includes('MEP-CHW-100')) return false;

	let idSeq = 0;
	const existingCodes = codeCollision === 'collides' ? ['NEW-PIPE'] : ['MEP-CHW-100'];
	const proposalKnown = buildRememberedMappingMap(
		[
			{
				id: 'm1',
				revision: 2,
				signature: 'LIN|IFCPIPESEGMENT|chilled_water|DN100',
				source: 'system_1',
				review_status: 'flagged',
				ifc_class: 'IFCPIPESEGMENT',
				continuity: 'contiguous_linear',
				service: 'chilled_water',
				item_id: null
			}
		],
		[]
	);
	const propPlan = planUnseenItemProposals({
		proposals: [
			{
				assets: [0],
				code: 'new pipe',
				name: 'Proposed Pipe',
				discipline: 'mep',
				trade_specialty: 'hvac',
				quantity_basis: 'length',
				unit_rate: 40,
				carbon_factor: 8,
				rationale: 'Unseen pipe size'
			},
			// Duplicate claim on the same mapping must be ignored
			{
				assets: [0],
				code: 'dup-claim',
				name: 'Duplicate Claim',
				discipline: 'mep',
				trade_specialty: 'hvac',
				quantity_basis: 'length',
				unit_rate: 40,
				carbon_factor: 8,
				rationale: 'Should be dropped'
			}
		],
		assets: [ARCH_A],
		mappings: proposalKnown,
		existingCodes,
		currency: 'SGD',
		nextId: () => `new_${++idSeq}`
	});
	if (propPlan.itemCreates.length !== 1 || propPlan.mappingUpdates.length !== 1) return false;
	const expectedCode = codeCollision === 'collides' ? 'NEW-PIPE-2' : 'NEW-PIPE';
	return propPlan.itemCreates[0]?.code === expectedCode;
}
