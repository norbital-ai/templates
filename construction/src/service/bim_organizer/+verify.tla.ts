// Direct-import formal verification of BIM trade package derivation, BOQ CSV quoting, and STEP cleaning/promotion/pruning invariants.
import type { ExtractedBimModel } from '../bim_schema/+service.ts';
import {
	buildTenderBoqCsv,
	cleanAndOrganizeIfcStep,
	tradePackageOf,
	type BimAssetOverride
} from './+service.ts';

type SchemaKind = 'IFC4' | 'IFC2X3' | 'malformed';
type OverrideMode = 'none' | 'qs_promote';

let schemaKind: SchemaKind = 'IFC4';
let overrideMode: OverrideMode = 'none';

export function setOrganizerCase(s: SchemaKind, o: OverrideMode) {
	schemaKind = s;
	overrideMode = o;
}

const EXTRACTED: ExtractedBimModel = {
	schema: 'IFC4',
	project_name: 'Tower',
	total_asset_count: 2,
	storeys: ['L1'],
	archetypes: [
		{
			archetype_id: 'A1',
			representative_express_id: 10,
			representative_part_ids: [],
			ifc_class: 'IFCBUILDINGELEMENTPROXY',
			continuity: 'contiguous_linear',
			service: 'chilled_water',
			signature: 'SIG_1',
			family: 'Pipe',
			type_name: 'CHW',
			object_type: null,
			predefined_type: null,
			operation_type: null,
			classification_code: null,
			classification_name: null,
			materials: [],
			material_layers: [],
			layer_count: 0,
			properties: [],
			sample_names: ['P-1'],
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
			sample_express_ids: [10],
			element_ids: [10, 20]
		}
	],
	cleanup: {
		upgraded_classes: 0,
		propagated_services: 0,
		split_mixed_archetypes: 0,
		multi_storey_splits: 0,
		dropped_duplicates: 1,
		variance_warnings: 0,
		dropped_duplicate_ids: [20]
	}
};

/** Trade package naming, CSV RFC-4180 quoting, and STEP duplicate pruning / IFC4 promotion / Pset tagging hold. */
export function bimOrganizerSound() {
	const pkgTrade = tradePackageOf({
		ifc_class: 'IFCWALL',
		discipline: 'architecture',
		trade_specialty: 'drywall'
	});
	const pkgPrefix = tradePackageOf({
		ifc_class: 'IFCPIPESEGMENT',
		discipline: 'mep',
		matrix_code: 'MEP-CHW-100'
	});
	const pkgClass = tradePackageOf({ ifc_class: 'IFCWALLSTANDARDCASE', discipline: 'architecture' });
	if (pkgTrade.code !== 'DRYWAL' || pkgPrefix.code !== 'MEP-CHW' || pkgClass.code !== 'WALL') {
		return false;
	}

	const csv = buildTenderBoqCsv({
		projectName: 'Tower, "A"',
		currency: 'SGD',
		bimAssets: [
			{
				asset_key: 'A1::L1',
				ifc_class: 'IFCPIPESEGMENT',
				discipline: 'mep',
				classification: 'Pipe, "CHW"',
				storey: 'L1',
				element_count: 1,
				measured_qty: '10',
				unit: 'm',
				quantity_basis: 'length',
				waste_factor_pct: '0',
				priced_qty: '10',
				unit_rate: '50.00',
				amount: '500.00',
				carbon_factor: '1',
				carbon: '10',
				status: 'matched',
				matrix_code: 'MEP-CHW-100',
				match_reason: '=HYPERLINK("https://evil.example")'
			}
		],
		bimSubtotal: '500.00',
		contingencyPct: '5',
		contingencyAmount: '25.00',
		totalEstimate: '525.00'
	});
	if (
		!csv.startsWith('\uFEFF') ||
		!csv.includes('"Pipe, ""CHW"""') ||
		!csv.includes('"\'=HYPERLINK(""https://evil.example"")"') ||
		!csv.includes('525.00')
	) {
		return false;
	}

	if (schemaKind === 'malformed') {
		return !cleanAndOrganizeIfcStep('ISO-10303-21; END-ISO;', EXTRACTED).ok;
	}

	const rawIfc = [
		'ISO-10303-21;',
		'HEADER;',
		`FILE_SCHEMA(('${schemaKind}'));`,
		'ENDSEC;',
		'DATA;',
		"#10= IFCBUILDINGELEMENTPROXY('g1',$,'P1',$,$,$,$,$,$);",
		"#20= IFCBUILDINGELEMENTPROXY('g2',$,'Dup',$,$,$,$,$,$);",
		"#21= IFCBUILDINGELEMENTPROXY('g3',$,'DupChild',$,$,$,$,$,$);",
		"#30= IFCRELAGGREGATES('g4',$,$,$,#20,(#21));",
		"#31= IFCRELCONTAINEDINSPATIALSTRUCTURE('g5',$,$,$,(#10,#20),#1);",
		'ENDSEC;',
		'END-ISO-10303-21;'
	].join('\n');

	const overrides =
		overrideMode === 'qs_promote'
			? new Map<string, BimAssetOverride>([
					[
						'SIG_1',
						{
							ifc_class: 'IFCPIPESEGMENT',
							service: 'chilled_water',
							matrix_code: 'MEP-CHW-100',
							source: 'qs',
							review_status: 'verified'
						}
					]
				])
			: undefined;

	const res = cleanAndOrganizeIfcStep(rawIfc, EXTRACTED, overrides);
	if (!res.ok) return false;
	if (res.stats.duplicates_removed !== 1 || res.stats.total_elements_tagged !== 1) return false;
	// Dropped duplicate #20 and its aggregated child #21 must not appear anywhere in the cleaned STEP
	if (res.ifcText.includes('#20') || res.ifcText.includes('#21')) return false;
	if (!res.ifcText.includes('Pset_NorbitalOrganized')) return false;
	if (schemaKind === 'IFC4' && !res.ifcText.includes('IFCDISTRIBUTIONSYSTEM')) return false;
	if (schemaKind === 'IFC2X3' && !res.ifcText.includes('IFCSYSTEM')) return false;
	if (schemaKind === 'IFC4' && overrideMode === 'qs_promote') {
		if (res.stats.classes_promoted !== 1 || res.stats.qs_overrides_applied !== 1) return false;
		if (!res.ifcText.includes('#10= IFCPIPESEGMENT(')) return false;
	}
	if (schemaKind === 'IFC2X3' && res.stats.classes_promoted !== 0) return false;
	return true;
}
