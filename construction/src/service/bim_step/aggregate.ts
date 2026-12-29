/**
 * Pure IFC asset aggregation & archetype signature helpers shared by `bim_step` and `bim_cleanup`.
 */
import { resolveBimConfig, snapSizeBandLabel } from '../bim_config/+service.ts';
import type {
	BimArchetype,
	BimAssetRecord,
	BimConfig,
	BimSettingsRow,
	BimStoreyBucket,
	ContinuityMode,
	ExtractedBimModel
} from '../bim_schema/+service.ts';

export const UPGRADEABLE_GENERIC_CLASSES = new Set(
	'IFCBUILDINGELEMENTPROXY IFCDISTRIBUTIONFLOWELEMENT IFCFLOWSEGMENT IFCFLOWFITTING IFCFLOWTERMINAL IFCFLOWCONTROLLER IFCFLOWMOVINGDEVICE IFCFLOWSTORAGEDEVICE IFCENERGYCONVERSIONDEVICE IFCFLOWTREATMENTDEVICE IFCDISTRIBUTIONCONTROLELEMENT'.split(
		' '
	)
);

function normalizeInstanceName(raw: string): string {
	let s = raw.trim();
	if (!s) return '';
	const parts = s
		.split(':')
		.map((p) => p.trim())
		.filter(Boolean);
	if (parts.length >= 3) {
		if (/^(?:[A-Za-z]{0,2}\d{1,7}|[0-9A-Fa-f]{6,})$/.test(parts[parts.length - 1] ?? ''))
			parts.pop();
		s = parts.join(':');
	} else if (
		parts.length === 2 &&
		/^(?:[A-Za-z]{0,2}\d{1,7}|Zone\s*[A-Za-z0-9]+)$/i.test(parts[1] ?? '')
	) {
		s = parts[0] ?? s;
	}
	return s
		.replace(/(?:[\s_-]+(?:#|no\.?|id|L\d{1,2}[\s_-]?)?\d{1,6})$/i, '')
		.trim()
		.toLowerCase()
		.replace(/\s+/g, ' ');
}

function computeArchetypeSignature(elem: BimAssetRecord, config: BimConfig): string {
	const layerSig = (elem.material_layers.length > 0 ? elem.material_layers : elem.materials)
		.map((s) => s.toLowerCase())
		.join('+');
	const needsBand =
		elem.continuity === 'contiguous_linear' ||
		elem.continuity === 'contiguous_planar' ||
		elem.ifc_class.includes('FITTING') ||
		elem.ifc_class === 'IFCVALVE';
	const sizeBand = needsBand
		? (snapSizeBandLabel(elem.nominal_size_mm, config.size_bands_mm) ?? '')
		: '';
	const serviceSig = (elem.service ?? elem.system_type ?? '').toLowerCase();
	const q10 = (v: number | null | undefined) =>
		v != null && v > 0 ? Math.round(v / 10) * 10 : null;
	const clsUp = elem.ifc_class.toUpperCase();
	const dimSig = [
		clsUp.startsWith('IFCSTAIR') && elem.riser_mm != null ? `r=${Math.round(elem.riser_mm)}` : '',
		clsUp.startsWith('IFCSTAIR') && elem.tread_mm != null ? `tr=${Math.round(elem.tread_mm)}` : '',
		clsUp.startsWith('IFCRAMP') && elem.slope_pct != null
			? `sl=${Math.round(elem.slope_pct * 2) / 2}`
			: '',
		clsUp === 'IFCRAILING' && elem.height_mm != null ? `h=${q10(elem.height_mm)}` : '',
		(clsUp.startsWith('IFCDOOR') || clsUp.startsWith('IFCWINDOW')) && elem.width_mm != null
			? `w=${q10(elem.width_mm)}`
			: '',
		(clsUp.startsWith('IFCDOOR') || clsUp.startsWith('IFCWINDOW')) && elem.height_mm != null
			? `h=${q10(elem.height_mm)}`
			: ''
	]
		.filter(Boolean)
		.join(',');
	const traitsSig = [
		elem.fire_rating ? `fr=${elem.fire_rating.toLowerCase()}` : '',
		elem.is_external === true ? 'ext' : elem.is_external === false ? 'int' : '',
		elem.load_bearing === true ? 'lb' : '',
		dimSig
	]
		.filter(Boolean)
		.join(',');
	const tail = [
		serviceSig,
		sizeBand,
		elem.insulated ? 'INS' : '',
		elem.operation_type ?? '',
		elem.predefined_type ?? '',
		(elem.classification_code ?? '').toLowerCase(),
		layerSig,
		traitsSig
	];
	if (elem.type_id !== null) {
		const typeKey = elem.type_name?.trim()
			? normalizeInstanceName(elem.type_name) || elem.type_name.trim().toLowerCase()
			: `#${elem.type_id}`;
		return ['TYPE', elem.ifc_class, elem.continuity, typeKey, ...tail].join('|');
	}
	const normName = normalizeInstanceName(elem.name) || elem.family.toLowerCase();
	return [
		'INST',
		elem.ifc_class,
		elem.continuity,
		normName,
		(elem.object_type ?? '').toLowerCase(),
		...tail
	].join('|');
}

export function aggregateResolvedAssets(
	schema: string,
	projectName: string | null,
	explicitStoreys: readonly string[],
	assets: readonly BimAssetRecord[],
	configInput?: BimSettingsRow | Partial<BimConfig> | null,
	storeyElevations?: Readonly<Record<string, number>>
): ExtractedBimModel {
	const config = resolveBimConfig(configInput);
	const sigToId = new Map<string, string>();
	type ArchAcc = {
		archetype_id: string;
		representative_express_id: number;
		representative_part_ids: readonly number[];
		ifc_class: string;
		original_ifc_class: string | null;
		continuity: ContinuityMode;
		service: string | null;
		nominal_size_mm: number | null;
		size_band: string | null;
		min_width_mm: number | null;
		min_height_mm: number | null;
		min_thickness_mm: number | null;
		max_thickness_mm: number | null;
		max_riser_mm: number | null;
		min_tread_mm: number | null;
		max_slope_pct: number | null;
		has_sgpset: boolean;
		insulated: boolean;
		cleanup_note: string | null;
		family: string;
		type_name: string | null;
		object_type: string | null;
		predefined_type: string | null;
		operation_type: string | null;
		classification_code: string | null;
		classification_name: string | null;
		materials: Set<string>;
		material_layers: readonly string[];
		layer_count: number;
		properties: Set<string>;
		sample_names: Set<string>;
		total_count: number;
		has_length: boolean;
		has_area: boolean;
		has_volume: boolean;
		has_weight: boolean;
	};
	type BucketAcc = {
		archetype_id: string;
		storey: string;
		element_count: number;
		length_m: number;
		length_measured_count: number;
		area_m2: number;
		area_measured_count: number;
		volume_m3: number;
		volume_measured_count: number;
		weight_kg: number;
		weight_measured_count: number;
		sample_express_ids: number[];
		element_ids: number[];
	};
	const archetypes = new Map<string, ArchAcc>();
	const buckets = new Map<string, BucketAcc>();
	const elementGlobalIds: Record<string, string> = {};
	const seenStoreys = new Set(explicitStoreys);
	let nextArchNum = 1;

	for (const elem of assets) {
		if (elem.global_id) elementGlobalIds[String(elem.express_id)] = elem.global_id;
		seenStoreys.add(elem.storey);
		const sig = computeArchetypeSignature(elem, config);
		let archId = sigToId.get(sig);
		let arch = archId ? archetypes.get(archId) : undefined;
		if (!archId || !arch) {
			archId = `A${nextArchNum++}`;
			sigToId.set(sig, archId);
			arch = {
				archetype_id: archId,
				representative_express_id: elem.express_id,
				representative_part_ids: elem.part_ids,
				ifc_class: elem.ifc_class,
				original_ifc_class: elem.original_ifc_class,
				continuity: elem.continuity,
				service: elem.service,
				nominal_size_mm: elem.nominal_size_mm,
				size_band: snapSizeBandLabel(elem.nominal_size_mm, config.size_bands_mm),
				min_width_mm: elem.width_mm ?? null,
				min_height_mm: elem.height_mm ?? null,
				min_thickness_mm: elem.thickness_mm ?? null,
				max_thickness_mm: elem.thickness_mm ?? null,
				max_riser_mm: elem.riser_mm ?? null,
				min_tread_mm: elem.tread_mm ?? null,
				max_slope_pct: elem.slope_pct ?? null,
				has_sgpset: elem.has_sgpset === true,
				insulated: elem.insulated,
				cleanup_note: elem.cleanup_note,
				family: elem.family,
				type_name: elem.type_name,
				object_type: elem.object_type,
				predefined_type: elem.predefined_type,
				operation_type: elem.operation_type,
				classification_code: elem.classification_code,
				classification_name: elem.classification_name,
				materials: new Set(elem.materials),
				material_layers: elem.material_layers,
				layer_count: elem.layer_count,
				properties: new Set(elem.properties),
				sample_names: new Set([elem.name]),
				total_count: 0,
				has_length: false,
				has_area: false,
				has_volume: false,
				has_weight: false
			};
			archetypes.set(archId, arch);
		}
		arch.total_count += 1;
		if (arch.sample_names.size < 3) arch.sample_names.add(elem.name);
		for (const m of elem.materials) if (arch.materials.size < 6) arch.materials.add(m);
		for (const p of elem.properties) if (arch.properties.size < 16) arch.properties.add(p);
		if (arch.material_layers.length === 0 && elem.material_layers.length > 0) {
			arch.material_layers = elem.material_layers;
			arch.layer_count = elem.layer_count;
		}
		if (arch.representative_part_ids.length === 0 && elem.part_ids.length > 0)
			arch.representative_part_ids = elem.part_ids;
		arch.service ??= elem.service;
		if (arch.nominal_size_mm === null && elem.nominal_size_mm !== null) {
			arch.nominal_size_mm = elem.nominal_size_mm;
			arch.size_band = snapSizeBandLabel(elem.nominal_size_mm, config.size_bands_mm);
		}
		if (
			elem.width_mm != null &&
			elem.width_mm > 0 &&
			(arch.min_width_mm === null || elem.width_mm < arch.min_width_mm)
		)
			arch.min_width_mm = elem.width_mm;
		if (
			elem.height_mm != null &&
			elem.height_mm > 0 &&
			(arch.min_height_mm === null || elem.height_mm < arch.min_height_mm)
		)
			arch.min_height_mm = elem.height_mm;
		if (elem.thickness_mm != null && elem.thickness_mm > 0) {
			if (arch.min_thickness_mm === null || elem.thickness_mm < arch.min_thickness_mm)
				arch.min_thickness_mm = elem.thickness_mm;
			if (arch.max_thickness_mm === null || elem.thickness_mm > arch.max_thickness_mm)
				arch.max_thickness_mm = elem.thickness_mm;
		}
		if (
			elem.riser_mm != null &&
			elem.riser_mm > 0 &&
			(arch.max_riser_mm === null || elem.riser_mm > arch.max_riser_mm)
		)
			arch.max_riser_mm = elem.riser_mm;
		if (
			elem.tread_mm != null &&
			elem.tread_mm > 0 &&
			(arch.min_tread_mm === null || elem.tread_mm < arch.min_tread_mm)
		)
			arch.min_tread_mm = elem.tread_mm;
		if (
			elem.slope_pct != null &&
			elem.slope_pct > 0 &&
			(arch.max_slope_pct === null || elem.slope_pct > arch.max_slope_pct)
		)
			arch.max_slope_pct = elem.slope_pct;
		if (elem.has_sgpset) arch.has_sgpset = true;
		if (elem.insulated) arch.insulated = true;
		arch.cleanup_note ??= elem.cleanup_note;
		if (elem.length_m !== null) arch.has_length = true;
		if (elem.area_m2 !== null) arch.has_area = true;
		if (elem.volume_m3 !== null) arch.has_volume = true;
		if (elem.weight_kg !== null) arch.has_weight = true;

		const bKey = `${archId}::${elem.storey}`;
		let b = buckets.get(bKey);
		if (!b) {
			b = {
				archetype_id: archId,
				storey: elem.storey,
				element_count: 0,
				length_m: 0,
				length_measured_count: 0,
				area_m2: 0,
				area_measured_count: 0,
				volume_m3: 0,
				volume_measured_count: 0,
				weight_kg: 0,
				weight_measured_count: 0,
				sample_express_ids: [],
				element_ids: []
			};
			buckets.set(bKey, b);
		}
		b.element_count += 1;
		if (elem.length_m !== null) {
			b.length_m += elem.length_m;
			b.length_measured_count += 1;
		}
		if (elem.area_m2 !== null) {
			b.area_m2 += elem.area_m2;
			b.area_measured_count += 1;
		}
		if (elem.volume_m3 !== null) {
			b.volume_m3 += elem.volume_m3;
			b.volume_measured_count += 1;
		}
		if (elem.weight_kg !== null) {
			b.weight_kg += elem.weight_kg;
			b.weight_measured_count += 1;
		}
		if (b.sample_express_ids.length < 10) b.sample_express_ids.push(elem.express_id);
		b.element_ids.push(elem.express_id);
	}

	const orderedStoreys = [...new Set([...explicitStoreys, ...seenStoreys])].filter(
		(s) => s !== 'Unassigned' || seenStoreys.has('Unassigned')
	);
	const f4 = (n: number) => Number(n.toFixed(4));

	return {
		schema,
		project_name: projectName,
		storeys: explicitStoreys.length > 0 ? [...explicitStoreys] : orderedStoreys,
		...(storeyElevations && Object.keys(storeyElevations).length > 0
			? { storey_elevations: storeyElevations }
			: {}),
		total_asset_count: assets.length,
		archetypes: [...archetypes.values()]
			.sort(
				(a, b) =>
					b.total_count - a.total_count ||
					(a.archetype_id < b.archetype_id ? -1 : a.archetype_id > b.archetype_id ? 1 : 0)
			)
			.map((a): BimArchetype => ({
				archetype_id: a.archetype_id,
				representative_express_id: a.representative_express_id,
				representative_part_ids: [...a.representative_part_ids],
				ifc_class: a.ifc_class,
				...(a.original_ifc_class ? { original_ifc_class: a.original_ifc_class } : {}),
				continuity: a.continuity,
				...(a.service ? { service: a.service } : {}),
				...(a.nominal_size_mm !== null ? { nominal_size_mm: a.nominal_size_mm } : {}),
				...(a.size_band ? { size_band: a.size_band } : {}),
				...(a.min_width_mm !== null ? { min_width_mm: a.min_width_mm } : {}),
				...(a.min_height_mm !== null ? { min_height_mm: a.min_height_mm } : {}),
				...(a.min_thickness_mm !== null ? { min_thickness_mm: a.min_thickness_mm } : {}),
				...(a.max_thickness_mm !== null ? { max_thickness_mm: a.max_thickness_mm } : {}),
				...(a.max_riser_mm !== null ? { max_riser_mm: a.max_riser_mm } : {}),
				...(a.min_tread_mm !== null ? { min_tread_mm: a.min_tread_mm } : {}),
				...(a.max_slope_pct !== null ? { max_slope_pct: a.max_slope_pct } : {}),
				...(a.has_sgpset ? { has_sgpset: true } : {}),
				...(a.insulated ? { insulated: true } : {}),
				...(a.cleanup_note ? { cleanup_note: a.cleanup_note } : {}),
				family: a.family,
				type_name: a.type_name,
				object_type: a.object_type,
				predefined_type: a.predefined_type,
				operation_type: a.operation_type,
				classification_code: a.classification_code,
				classification_name: a.classification_name,
				materials: [...a.materials],
				material_layers: [...a.material_layers],
				layer_count: a.layer_count,
				properties: [...a.properties],
				sample_names: [...a.sample_names],
				total_count: a.total_count,
				has_length: a.has_length,
				has_area: a.has_area,
				has_volume: a.has_volume,
				has_weight: a.has_weight
			})),
		buckets: [...buckets.values()].map((b): BimStoreyBucket => ({
			...b,
			length_m: f4(b.length_m),
			area_m2: f4(b.area_m2),
			volume_m3: f4(b.volume_m3),
			weight_kg: f4(b.weight_kg)
		})),
		...(Object.keys(elementGlobalIds).length > 0 ? { element_global_ids: elementGlobalIds } : {})
	};
}
