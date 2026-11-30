/**
 * Pure BIM workbench helpers for:
 * - 3D element tap resolution (works with both full `ExtractedBimModel` and estimate-only fallback),
 * - Instant downstream BOQ & embodied carbon repricing after any manual classification/cleaning edit,
 * - Classification-agnostic IFC GlobalId → ExpressId remapping for 4D task bindings across re-exports.
 */
import type { FileRef, Id } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import type { TradeSpecialty } from '../../lib/trades.js';
import { formatTrimmed, toDecimal, toNumber, type DecimalLike } from '../commercial/decimal.js';
import { buildBimCostEstimateFromExtracted, recomputeCostEstimateTotals } from './pricing.js';
import type {
	ArchetypeDecision,
	BimTakeoffLine,
	ContinuityMode,
	ExtractedBimModel,
	MatrixItem
} from './schema.js';

export type AssetMappingRef = {
	readonly id: Id<'asset_mappings'>;
	readonly revision: number;
	readonly signature: string;
	readonly label: string;
	readonly ifc_class: string;
	readonly continuity: ContinuityMode;
	readonly service: string | null;
	readonly size_mm?: string | null;
	readonly source: 'system_1' | 'qs' | 'proposal';
	readonly review_status: 'pending' | 'verified' | 'flagged';
	readonly confidence?: string | null;
	readonly cleanup_note?: string | null;
	readonly picture?: FileRef | null;
	readonly $approval?: { readonly request_id: string } | null;
	readonly item_id: {
		readonly id: Id<'item_matrix'>;
		readonly code: string;
		readonly name: string;
		readonly unit?: string;
		readonly active?: boolean;
	} | null;
};

export type BimTapMatch = {
	readonly key: string;
	readonly archetypeId: string | null;
	readonly signature: string | null;
	readonly label: string;
	readonly ifcClass: string;
	readonly service: string | null;
	readonly continuity: ContinuityMode;
	readonly matrixCode: string | null;
	readonly mapping: AssetMappingRef | null;
	readonly matchedLines: readonly BimTakeoffLine[];
	readonly expressIds: readonly number[];
	readonly elementCount: number;
};

export type ReclassifyOverride = {
	readonly signature?: string | null;
	readonly archetypeId?: string | null;
	readonly lineKey?: string | null;
	readonly expressId?: number | null;
	readonly storey?: string | null;
	readonly previousMatrixCode?: string | null;
	readonly previousClassification?: string | null;
	readonly previousIfcClass?: string | null;
	readonly nextItem: MatrixItem | null;
	readonly ifcClass?: string;
	readonly service?: string | null;
	readonly continuity?: ContinuityMode;
};

export type NewMatrixItemSuggestion = {
	readonly code: string;
	readonly name: string;
	readonly discipline:
		'architecture' | 'structural' | 'mep' | 'civil' | 'preliminaries' | 'general';
	readonly trade_specialty: TradeSpecialty;
	readonly unit: 'ea' | 'm' | 'm2' | 'm3' | 'kg' | 'ls' | 'month' | 'pct';
	readonly quantity_basis: 'count' | 'length' | 'area' | 'volume' | 'weight';
};

/** Infers clean defaults (code, discipline, trade category, unit & basis) when creating a brand-new Item Matrix item from an unmatched BIM asset. */
export function suggestNewMatrixItemDefaults(input: {
	readonly label?: string | null;
	readonly ifcClass?: string | null;
	readonly service?: string | null;
	readonly existingCodes?: ReadonlySet<string> | readonly string[];
}): NewMatrixItemSuggestion {
	const ifc = normalizeClass(input.ifcClass);
	const svc = (input.service ?? '').toLowerCase();
	const rawLabel = (input.label ?? '').trim();
	const cleanLabel = rawLabel.replace(/\s*\(Unknown\s*\/\s*Unseen Catalog\)\s*/i, '').trim();
	const hay = `${ifc} ${svc} ${cleanLabel}`.toLowerCase();

	let discipline: NewMatrixItemSuggestion['discipline'] = 'architecture';
	if (
		/pipe|duct|cable|conduit|flow|distribution|pump|boiler|chiller|fan|valve|switch|light|luminaire|panel|sprinkler|sanitary|hvac|mep|elec|plumb|fire/.test(
			hay
		)
	) {
		discipline = 'mep';
	} else if (/beam|column|footing|pile|foundation|rebar|reinforcing|member|truss|steel/.test(hay)) {
		discipline = 'structural';
	} else if (/site|earth|road|drain|civil|paving/.test(hay)) {
		discipline = 'civil';
	}

	let trade_specialty: TradeSpecialty = 'general';
	if (discipline === 'mep') {
		if (/fire|sprinkler|hydrant|alarm|smoke/.test(hay)) trade_specialty = 'fire_protection';
		else if (/duct|chiller|hvac|ahu|fcu|boiler|fan|vent/.test(hay)) trade_specialty = 'hvac';
		else if (/pipe|water|sanitary|plumb|drain|pump|basin|wc|tap/.test(hay))
			trade_specialty = 'plumbing';
		else if (/elec|light|luminaire|cable|conduit|panel|switch|socket|outlet|receptacle/.test(hay))
			trade_specialty = 'electrical';
		else trade_specialty = 'mne';
	} else if (discipline === 'structural') {
		trade_specialty = /pile/.test(hay) ? 'piling' : 'structural';
	} else if (discipline === 'civil') {
		trade_specialty = 'civil_earthworks';
	} else {
		if (/roof/.test(hay)) trade_specialty = 'roofing';
		else if (/curtain|facade|cladding|window|glaz/.test(hay)) trade_specialty = 'facade';
		else if (/floor|slab|tile|carpet/.test(hay)) trade_specialty = 'flooring';
		else if (/waterproof|membrane/.test(hay)) trade_specialty = 'waterproofing';
		else if (/wall|ceiling|door|furnish|cabinet|covering|paint|partition|railing|stair/.test(hay))
			trade_specialty = 'finishing';
	}

	let unit: NewMatrixItemSuggestion['unit'] = 'ea';
	let quantity_basis: NewMatrixItemSuggestion['quantity_basis'] = 'count';
	if (/segment|pipe|duct|conduit|cable|railing|beam|curb/.test(hay)) {
		unit = 'm';
		quantity_basis = 'length';
	} else if (/wall|slab|covering|roof|curtain|floor|ceiling|cladding/.test(hay)) {
		unit = 'm2';
		quantity_basis = 'area';
	} else if (/footing|concrete|earth|excavat/.test(hay)) {
		unit = 'm3';
		quantity_basis = 'volume';
	}

	const prefix =
		discipline === 'mep'
			? 'MEP'
			: discipline === 'structural'
				? 'STR'
				: discipline === 'civil'
					? 'CIV'
					: 'ARC';
	const ifcTag =
		ifc
			.replace(/^IFC/, '')
			.replace(/STANDARDCASE$|ELEMENT$|SEGMENT$|TERMINAL$|PROXY$/, '')
			.slice(0, 4)
			.toUpperCase() || 'ITEM';
	const slug = cleanLabel
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, '')
		.slice(0, 6);
	const baseCode = `${prefix}-${ifcTag}${slug ? `-${slug}` : ''}`;
	const taken =
		input.existingCodes instanceof Set ? input.existingCodes : new Set(input.existingCodes ?? []);
	let code = baseCode;
	let suffix = 2;
	while (taken.has(code)) {
		code = `${baseCode}-${suffix}`;
		suffix += 1;
	}

	return {
		code,
		name: cleanLabel || ifc || 'Custom BIM Item',
		discipline,
		trade_specialty,
		unit,
		quantity_basis
	};
}

const MAX_COLLECTED_IDS = 500;

function collectUniqueIds(sources: readonly (readonly number[] | null | undefined)[]): number[] {
	const out: number[] = [];
	const seen = new Set<number>();
	for (const list of sources) {
		for (const id of list ?? []) {
			if (!seen.has(id)) {
				seen.add(id);
				out.push(id);
				if (out.length >= MAX_COLLECTED_IDS) return out;
			}
		}
	}
	return out;
}

const normalizeClass = (raw: string | null | undefined): string =>
	(raw ?? '').trim().replace(/\s+/g, '').toUpperCase();

/** Resolves a tapped 3D element to its archetype, `asset_mappings` row, and BOQ lines. */
export function resolveTappedElement(input: {
	readonly expressId: number;
	readonly ifcClassHint?: string | null;
	readonly extracted: ExtractedBimModel | null;
	readonly estimateLines: readonly BimTakeoffLine[];
	readonly mappings: readonly AssetMappingRef[];
}): BimTapMatch | null {
	const { expressId, extracted, estimateLines, mappings } = input;
	const mappingBySig = new Map(mappings.map((m) => [m.signature, m] as const));

	if (extracted) {
		const hitBucket = extracted.buckets.find(
			(b) => b.element_ids?.includes(expressId) || b.sample_express_ids.includes(expressId)
		);
		const hitArch = hitBucket
			? (extracted.archetypes.find((a) => a.archetype_id === hitBucket.archetype_id) ?? null)
			: (extracted.archetypes.find((a) => a.representative_express_id === expressId) ?? null);
		if (hitArch) {
			const mapping = hitArch.signature ? (mappingBySig.get(hitArch.signature) ?? null) : null;
			const archBuckets = extracted.buckets.filter((b) => b.archetype_id === hitArch.archetype_id);
			const expressIds = collectUniqueIds([
				[expressId],
				...archBuckets.map((b) => (b.element_ids?.length ? b.element_ids : b.sample_express_ids))
			]);
			const matrixCode = mapping?.item_id?.code ?? null;
			const matchedLines = estimateLines.filter(
				(line) =>
					(matrixCode !== null && line.matrix_code === matrixCode) ||
					line.asset_key.startsWith(`UNMATCHED::${hitArch.archetype_id}::`) ||
					(line.sample_express_ids?.includes(expressId) ?? false)
			);
			return {
				key: hitArch.signature ?? hitArch.archetype_id,
				archetypeId: hitArch.archetype_id,
				signature: hitArch.signature ?? null,
				label: mapping?.label ?? hitArch.type_name ?? hitArch.family,
				ifcClass: mapping?.ifc_class ?? hitArch.ifc_class,
				service: mapping?.service ?? hitArch.service ?? null,
				continuity: mapping?.continuity ?? hitArch.continuity ?? 'discontiguous',
				matrixCode: matrixCode ?? matchedLines[0]?.matrix_code ?? null,
				mapping,
				matchedLines,
				expressIds,
				elementCount: hitArch.total_count
			};
		}
	}

	const directLine = estimateLines.find((l) => l.sample_express_ids?.includes(expressId)) ?? null;
	if (directLine) {
		const groupLines = estimateLines.filter((l) =>
			directLine.matrix_code
				? l.matrix_code === directLine.matrix_code
				: l.classification === directLine.classification && l.ifc_class === directLine.ifc_class
		);
		const mapping =
			(directLine.matrix_code
				? mappings.find((m) => m.item_id?.code === directLine.matrix_code)
				: undefined) ??
			mappings.find((m) => normalizeClass(m.ifc_class) === normalizeClass(directLine.ifc_class)) ??
			null;
		return {
			key:
				mapping?.signature ??
				directLine.matrix_code ??
				`${directLine.ifc_class}::${directLine.classification}`,
			archetypeId: null,
			signature: mapping?.signature ?? null,
			label: mapping?.label ?? directLine.classification,
			ifcClass: mapping?.ifc_class ?? directLine.ifc_class,
			service: mapping?.service ?? null,
			continuity: mapping?.continuity ?? 'discontiguous',
			matrixCode: directLine.matrix_code ?? mapping?.item_id?.code ?? null,
			mapping,
			matchedLines: groupLines,
			expressIds: collectUniqueIds([[expressId], ...groupLines.map((l) => l.sample_express_ids)]),
			elementCount: groupLines.reduce((sum, l) => sum + l.element_count, 0)
		};
	}

	const hintClass = normalizeClass(input.ifcClassHint);
	if (!hintClass) return null;

	const classLines = estimateLines.filter(
		(l) => normalizeClass(l.ifc_class) === hintClass && l.quantity_basis !== 'derived'
	);
	const classMapping = mappings.find((m) => normalizeClass(m.ifc_class) === hintClass) ?? null;
	if (classLines.length === 0 && !classMapping) return null;

	const firstLine = classLines[0] ?? null;
	return {
		key: classMapping?.signature ?? firstLine?.matrix_code ?? hintClass,
		archetypeId: null,
		signature: classMapping?.signature ?? null,
		label: classMapping?.label ?? firstLine?.classification ?? hintClass,
		ifcClass: classMapping?.ifc_class ?? firstLine?.ifc_class ?? hintClass,
		service: classMapping?.service ?? null,
		continuity: classMapping?.continuity ?? 'discontiguous',
		matrixCode: classMapping?.item_id?.code ?? firstLine?.matrix_code ?? null,
		mapping: classMapping,
		matchedLines: classLines,
		expressIds: collectUniqueIds([[expressId], ...classLines.map((l) => l.sample_express_ids)]),
		elementCount: classLines.reduce((sum, l) => sum + l.element_count, 0)
	};
}

/** Recomputes BOQ lines, totals, and embodied carbon immediately after a manual classification/cleaning edit. */
export function recomputeEstimateAfterReclassify(input: {
	readonly extracted: ExtractedBimModel | null;
	readonly estimateLines: readonly BimTakeoffLine[];
	readonly contingencyPct: DecimalLike;
	readonly currency: string;
	readonly matrix: readonly MatrixItem[];
	readonly mappings: readonly AssetMappingRef[];
	readonly override?: ReclassifyOverride;
}) {
	const { extracted, estimateLines, contingencyPct, currency, matrix, mappings, override } = input;
	const targetCurrency = currency.trim().toUpperCase();
	const activeCurrencyMatrix = matrix.filter(
		(r) => r.active && r.currency.trim().toUpperCase() === targetCurrency
	);
	const ruleByCode = new Map(
		activeCurrencyMatrix.filter((r) => r.category === 'bim_asset').map((r) => [r.code, r] as const)
	);

	if (extracted) {
		const mappingBySig = new Map(mappings.map((m) => [m.signature, m] as const));
		const lineByExpressId = new Map<number, BimTakeoffLine>();
		for (const line of estimateLines) {
			if (line.quantity_basis === 'derived') continue;
			for (const eid of line.sample_express_ids ?? []) {
				if (!lineByExpressId.has(eid)) lineByExpressId.set(eid, line);
			}
		}

		const isOverrideArch = (arch: ExtractedBimModel['archetypes'][number]) => {
			if (!override) return false;
			if (override.signature && arch.signature === override.signature) return true;
			if (override.archetypeId && arch.archetype_id === override.archetypeId) return true;
			return false;
		};

		const nextExtracted: ExtractedBimModel = {
			...extracted,
			archetypes: extracted.archetypes.map((a) => {
				const m = a.signature ? mappingBySig.get(a.signature) : undefined;
				const ovHit = isOverrideArch(a);
				return {
					...a,
					ifc_class:
						(ovHit && override?.ifcClass) || (m?.source === 'qs' ? m.ifc_class : a.ifc_class),
					continuity:
						(ovHit && override?.continuity) ||
						(m?.source === 'qs' ? m.continuity : (a.continuity ?? 'discontiguous')),
					service:
						ovHit && override?.service !== undefined
							? override.service
							: m?.source === 'qs'
								? m.service
								: (a.service ?? null)
				};
			})
		};

		const decisions: Record<string, ArchetypeDecision> = {};
		for (const arch of nextExtracted.archetypes) {
			if (isOverrideArch(arch) && override) {
				decisions[arch.archetype_id] = {
					matrix_code: override.nextItem?.code ?? null,
					method: 'override',
					confidence: 1,
					reason: override.nextItem
						? `Manual reclassification → ${override.nextItem.code}`
						: 'Unassigned by user'
				};
				continue;
			}
			const m = arch.signature ? mappingBySig.get(arch.signature) : undefined;
			if (m && m.item_id && m.$approval == null && ruleByCode.has(m.item_id.code)) {
				decisions[arch.archetype_id] = {
					matrix_code: m.item_id.code,
					method: m.source === 'qs' ? 'override' : m.source === 'proposal' ? 'ai_sys2' : 'ai_sys1',
					confidence: 1,
					reason: `${m.source === 'qs' ? 'QS override' : 'Classified'} → ${m.item_id.code}`
				};
				continue;
			}
			if (m?.source === 'qs' && m.item_id === null) {
				decisions[arch.archetype_id] = {
					matrix_code: null,
					method: 'override',
					confidence: 1,
					reason: 'Unassigned by user'
				};
				continue;
			}
			const existingLine = lineByExpressId.get(arch.representative_express_id);
			if (existingLine?.matrix_code && ruleByCode.has(existingLine.matrix_code)) {
				decisions[arch.archetype_id] = {
					matrix_code: existingLine.matrix_code,
					method: existingLine.match_method ?? 'rule',
					confidence: existingLine.match_confidence ?? 1,
					reason: existingLine.match_reason ?? `Classified → ${existingLine.matrix_code}`
				};
			}
		}

		const built = buildBimCostEstimateFromExtracted({
			extracted: nextExtracted,
			matrix: activeCurrencyMatrix,
			currency,
			ai_decisions: decisions,
			contingency_pct: contingencyPct
		});
		return recomputeCostEstimateTotals({
			bim_assets: built.bim_assets,
			contingency_pct: contingencyPct
		});
	}

	// Estimate-only fallback (e.g., seeded projects whose full takeoff JSON has not been re-parsed yet)
	const matchesTarget = (line: BimTakeoffLine): boolean => {
		if (!override || line.quantity_basis === 'derived') return false;
		if (override.previousMatrixCode) return line.matrix_code === override.previousMatrixCode;
		if (override.lineKey) return line.asset_key === override.lineKey;
		if (override.previousClassification && override.previousIfcClass) {
			return (
				line.classification === override.previousClassification &&
				normalizeClass(line.ifc_class) === normalizeClass(override.previousIfcClass)
			);
		}
		return false;
	};

	const nonDerived = estimateLines.filter((l) => l.quantity_basis !== 'derived');
	let matchedAny = false;
	const patched: BimTakeoffLine[] = nonDerived.map((line) => {
		if (!matchesTarget(line) || !override) return line;
		matchedAny = true;
		const nextItem = override.nextItem;
		const nextIfcClass = override.ifcClass?.trim().toUpperCase() || line.ifc_class;
		if (!nextItem) {
			return {
				...line,
				asset_key: `UNMATCHED::${nextIfcClass}::${line.storey}`,
				ifc_class: nextIfcClass,
				matrix_code: null,
				unit_rate: '0',
				waste_factor_pct: '0',
				carbon_factor: '0',
				status: 'unmatched' as const,
				match_method: 'override' as const,
				match_confidence: 1,
				match_reason: 'Unassigned by user'
			};
		}
		const measuredQty =
			nextItem.quantity_basis === 'count' && line.element_count > 0
				? String(line.element_count)
				: line.measured_qty;
		return {
			...line,
			asset_key: `${nextItem.code}::${line.storey}`,
			ifc_class: nextIfcClass,
			classification: nextItem.name,
			discipline: nextItem.discipline,
			measured_qty: measuredQty,
			unit: nextItem.unit,
			quantity_basis: nextItem.quantity_basis,
			matrix_code: nextItem.code,
			unit_rate: String(nextItem.unit_rate),
			waste_factor_pct: String(nextItem.waste_factor_pct),
			carbon_factor: String(nextItem.carbon_factor),
			status: toNumber(nextItem.unit_rate) > 0 ? ('override' as const) : ('rate_missing' as const),
			match_method: 'override' as const,
			match_confidence: 1,
			match_reason: `Manual reclassification → ${nextItem.code}`
		};
	});

	// If the user classified an unmapped 3D element not yet represented in any BOQ line, append it so BOQ & Carbon update immediately.
	if (!matchedAny && override?.nextItem) {
		const nextItem = override.nextItem;
		const storey = override.storey?.trim() || 'Unassigned';
		const ifcClass =
			override.ifcClass?.trim().toUpperCase() ||
			override.previousIfcClass?.trim().toUpperCase() ||
			'IFCBUILDINGELEMENTPROXY';
		patched.push({
			asset_key: `${nextItem.code}::${storey}`,
			ifc_class: ifcClass,
			classification: nextItem.name,
			discipline: nextItem.discipline,
			storey,
			element_count: 1,
			measured_qty: '1',
			unit: nextItem.unit,
			quantity_basis: nextItem.quantity_basis,
			matrix_code: nextItem.code,
			unit_rate: String(nextItem.unit_rate),
			waste_factor_pct: String(nextItem.waste_factor_pct),
			priced_qty: '0',
			amount: '0',
			carbon_factor: String(nextItem.carbon_factor),
			carbon: '0',
			status: toNumber(nextItem.unit_rate) > 0 ? 'override' : 'rate_missing',
			match_method: 'override',
			match_confidence: 1,
			match_reason: `Manual classification → ${nextItem.code}`,
			sample_express_ids: override.expressId != null ? [override.expressId] : []
		});
	}

	// Merge any lines that now share the same matrix_code + storey
	const merged = new Map<string, BimTakeoffLine>();
	for (const line of patched) {
		const key = line.matrix_code ? `${line.matrix_code}::${line.storey}` : line.asset_key;
		const prev = merged.get(key);
		if (!prev) {
			merged.set(key, line);
		} else {
			const qty = BigDecimal.sum(toDecimal(prev.measured_qty), toDecimal(line.measured_qty));
			merged.set(key, {
				...prev,
				element_count: prev.element_count + line.element_count,
				measured_qty: formatTrimmed(qty, 3),
				sample_express_ids: collectUniqueIds([
					prev.sample_express_ids,
					line.sample_express_ids
				]).slice(0, 25)
			});
		}
	}

	// Recompute derived rules (e.g. formwork/rebar derived from concrete) across storeys
	const storeys = [...new Set([...merged.values()].map((l) => l.storey))];
	for (const rule of activeCurrencyMatrix) {
		if (rule.category !== 'bim_asset' || rule.quantity_basis !== 'derived' || !rule.derived_from)
			continue;
		const ratio = toDecimal(rule.ratio ?? '0');
		if (!BigDecimal.isPositive(ratio)) continue;
		for (const storey of storeys) {
			const source = merged.get(`${rule.derived_from}::${storey}`);
			if (!source || !BigDecimal.isPositive(toDecimal(source.measured_qty))) continue;
			const modelled = rule.stands_in_for
				? merged.get(`${rule.stands_in_for}::${storey}`)
				: undefined;
			if (modelled && BigDecimal.isPositive(toDecimal(modelled.measured_qty))) continue;
			const derivedQty = BigDecimal.multiply(toDecimal(source.measured_qty), ratio);
			merged.set(`${rule.code}::${storey}`, {
				asset_key: `${rule.code}::${storey}`,
				ifc_class: '',
				classification: rule.name,
				discipline: rule.discipline,
				storey,
				element_count: 0,
				measured_qty: formatTrimmed(derivedQty, 3),
				unit: rule.unit,
				quantity_basis: 'derived',
				matrix_code: rule.code,
				unit_rate: String(rule.unit_rate),
				waste_factor_pct: String(rule.waste_factor_pct),
				priced_qty: '0',
				amount: '0',
				carbon_factor: String(rule.carbon_factor),
				carbon: '0',
				status: toNumber(rule.unit_rate) > 0 ? 'matched' : 'rate_missing',
				match_method: 'rule',
				match_reason: `Derived: ${formatTrimmed(ratio, 4)} ${rule.unit} per ${source.unit} of ${rule.derived_from}.`,
				sample_express_ids: []
			});
		}
	}

	const sorted = [...merged.values()].sort((a, b) => a.asset_key.localeCompare(b.asset_key));
	return recomputeCostEstimateTotals({ bim_assets: sorted, contingency_pct: contingencyPct });
}

/** Resolves stored IFC GlobalIds for a list of expressIds using the takeoff lookup table. */
export function resolveGlobalIdsForExpressIds(
	expressIds: readonly number[],
	elementGlobalIds: Readonly<Record<string, string>> | null | undefined
): string[] {
	if (!elementGlobalIds) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const id of expressIds) {
		const gid = elementGlobalIds[String(id)];
		if (gid && !seen.has(gid)) {
			seen.add(gid);
			out.push(gid);
		}
	}
	return out.sort();
}

/** Remaps task `bim_express_ids` from classification-agnostic `bim_global_ids` after an IFC re-export. */
export function remapTaskExpressIdsFromGlobalIds<
	T extends {
		readonly id: Id<'tasks'>;
		readonly revision: number;
		readonly bim_express_ids: readonly number[] | null;
		readonly bim_global_ids: readonly string[] | null;
	}
>(
	tasks: readonly T[],
	elementGlobalIds: Readonly<Record<string, string>> | null | undefined
): readonly {
	readonly id: Id<'tasks'>;
	readonly revision: number;
	readonly bim_express_ids: number[];
}[] {
	if (!elementGlobalIds) return [];
	const byGlobalId = new Map<string, number>();
	for (const [eidStr, gid] of Object.entries(elementGlobalIds)) {
		const eid = Number(eidStr);
		if (Number.isInteger(eid) && gid) byGlobalId.set(gid, eid);
	}
	if (byGlobalId.size === 0) return [];

	const updates: {
		readonly id: Id<'tasks'>;
		readonly revision: number;
		readonly bim_express_ids: number[];
	}[] = [];

	for (const task of tasks) {
		const gids = task.bim_global_ids ?? [];
		if (gids.length === 0) continue;
		const resolved = [
			...new Set(
				gids.flatMap((g) => {
					const id = byGlobalId.get(g);
					return id === undefined ? [] : [id];
				})
			)
		].sort((a, b) => a - b);
		if (resolved.length === 0) continue;
		const prev = [...new Set(task.bim_express_ids ?? [])].sort((a, b) => a - b);
		const same = resolved.length === prev.length && resolved.every((val, idx) => val === prev[idx]);
		if (!same) {
			updates.push({ id: task.id, revision: task.revision, bim_express_ids: resolved });
		}
	}
	return updates;
}
