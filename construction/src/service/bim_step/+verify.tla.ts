// Direct-import formal verification of streaming IFC STEP parsing, chunk-boundary invariance, unit scaling, IFC2x3->IFC4 upgrades, and asset aggregation.
import type { BimAssetRecord } from '../bim_schema/+service.ts';
import {
	aggregateResolvedAssets,
	createIfcStepStreamParser,
	UPGRADEABLE_GENERIC_CLASSES
} from './+service.ts';

type ChunkMode = 'single' | 'split_mid_stmt';
type UnitPrefix = 'MILLI' | 'NONE';
type UpgradeFlag = true | false;

let chunkMode: ChunkMode = 'single';
let unitPrefix: UnitPrefix = 'MILLI';
let upgradeGeneric: UpgradeFlag = true;

export function setChunkMode(next: ChunkMode) {
	chunkMode = next;
}

export function setUnitPrefix(next: UnitPrefix) {
	unitPrefix = next;
}

export function setUpgradeGeneric(next: UpgradeFlag) {
	upgradeGeneric = next;
}

function sampleStep(prefix: UnitPrefix): string {
	const p = prefix === 'MILLI' ? '.MILLI.' : '$';
	const doorH = prefix === 'MILLI' ? '2100.' : '2.1';
	const doorW = prefix === 'MILLI' ? '900.' : '0.9';
	return [
		'ISO-10303-21;',
		'HEADER;',
		"FILE_SCHEMA(('IFC4'));",
		'ENDSEC;',
		'DATA;',
		"#1=IFCPROJECT('G0',$,'Tower',$,$,'Tower Project',$,$,$);",
		`#2=IFCSIUNIT(*,.LENGTHUNIT.,${p},.METRE.);`,
		'#3=IFCUNITASSIGNMENT((#2));',
		"#4=IFCPROJECTEDCRS('EPSG:3414',$,'SVY21',$,$,$,$);",
		"#5=IFCBUILDINGSTOREY('GS1',$,'L1',$,$,$,$,$,$,0.);",
		"#10=IFCPIPESEGMENTTYPE('GT1',$,'CHW DN100',$,$,$,$,$,$,.RIGIDSEGMENT.);",
		"#11=IFCFLOWSEGMENT('G1',$,'Pipe:1',$,$,$,$,$,$);",
		"#12=IFCRELDEFINESBYTYPE('GR1',$,$,$,(#11),#10);",
		`#20=IFCDOOR('G2',$,'Door:1',$,$,$,$,$,${doorH},${doorW});`,
		"#21=IFCPROPERTYSET('GP1',$,'SGPset_Door',$,(#22));",
		"#22=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);",
		"#23=IFCRELDEFINESBYPROPERTIES('GR2',$,$,$,(#20),#21);",
		"#30=IFCRELCONTAINEDINSPATIALSTRUCTURE('GC1',$,$,$,(#11,#20),#5);",
		'ENDSEC;',
		'END-ISO-10303-21;'
	].join('\n');
}

/** Streaming STEP parser is chunk-boundary invariant, converts length units to mm/m accurately, upgrades IFCFLOWSEGMENT when enabled, and conserves element counts in aggregation. */
export function bimStepParserSound() {
	if (!UPGRADEABLE_GENERIC_CLASSES.has('IFCFLOWSEGMENT')) return false;

	const text = sampleStep(unitPrefix);
	const parser = createIfcStepStreamParser({ auto_reclassify_generic: upgradeGeneric });
	if (chunkMode === 'single') {
		parser.push(text);
	} else {
		const cut1 = Math.floor(text.length / 3);
		const cut2 = Math.floor((text.length * 2) / 3);
		parser.push(text.slice(0, cut1));
		parser.push(text.slice(cut1, cut2));
		parser.push(text.slice(cut2));
	}
	const stats = parser.stats();
	const model = parser.finish();

	if (stats.raw_assets !== 2 || model.total_asset_count !== 2) return false;
	if (model.schema !== 'IFC4' || model.crs_name === undefined || (model.sgpset_count ?? 0) !== 1) {
		return false;
	}

	const archSum = model.archetypes.reduce((s, a) => s + a.total_count, 0);
	const bucketSum = model.buckets.reduce((s, b) => s + b.element_count, 0);
	if (archSum !== model.total_asset_count || bucketSum !== model.total_asset_count) return false;

	const pipeArch = model.archetypes.find((a) => a.representative_express_id === 11);
	const doorArch = model.archetypes.find((a) => a.representative_express_id === 20);
	if (pipeArch === undefined || doorArch === undefined) return false;
	if (upgradeGeneric && pipeArch.ifc_class !== 'IFCPIPESEGMENT') return false;
	if (!upgradeGeneric && pipeArch.ifc_class !== 'IFCFLOWSEGMENT') return false;
	if (doorArch.min_width_mm !== 900 || doorArch.min_height_mm !== 2100 || !doorArch.has_sgpset) {
		return false;
	}

	const sampleRec: BimAssetRecord = {
		express_id: 99,
		global_id: 'G99',
		ifc_class: 'IFCWALL',
		original_ifc_class: null,
		continuity: 'contiguous_planar',
		name: 'Wall-1',
		family: 'Basic Wall',
		type_id: null,
		type_entity: null,
		type_name: null,
		object_type: null,
		predefined_type: null,
		operation_type: null,
		storey: 'L1',
		system_name: null,
		system_type: null,
		service: null,
		nominal_size_mm: 200,
		size_label: null,
		insulated: false,
		insulation_mm: null,
		fire_rating: null,
		is_external: true,
		load_bearing: true,
		has_openings: false,
		classification_code: null,
		classification_name: null,
		materials: ['Concrete'],
		material_layers: [],
		layer_count: 0,
		properties: [],
		part_ids: [],
		length_m: 5,
		area_m2: 15,
		volume_m3: 3,
		weight_kg: null,
		cleanup_note: null
	};
	const reagg = aggregateResolvedAssets('IFC4', 'Tower', ['L1'], [sampleRec]);
	return reagg.total_asset_count === 1 && reagg.buckets[0]?.area_m2 === 15;
}
