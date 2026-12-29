// Direct-import formal verification of jurisdiction law folding and save write planning
// (`lawsOf`, `chained`, `standing`, `standingChanges`, `changeOf`, `merged`, `lawWrites`, `LAW_DEPTH`).
import {
	LAW_DEPTH,
	LAW_ROWS,
	chained,
	changeOf,
	lawWrites,
	lawsOf,
	merged,
	standing,
	standingChanges,
	type LawChangeRow
} from './+service.ts';
import { isJsonObject, type JsonObject } from '../foundation/+service.ts';

type QueryDay = '2025-11-01' | '2025-12-15' | '2026-02-01';
type ResearchStatus = 'NONE' | 'DRAFT' | 'CONFIRMED';
type ChainMode = 'linear' | 'broken';

let queryDay: QueryDay = '2025-12-15';
let researchStatus: ResearchStatus = 'NONE';
let chainMode: ChainMode = 'linear';

export function setLawCase(day: QueryDay, status: ResearchStatus, chain: ChainMode) {
	queryDay = day;
	researchStatus = status;
	chainMode = chain;
}

/**
 * Jurisdiction law folding clamps pre-seed dates to the first change, ignores unconfirmed research findings,
 * preserves subtotal chain ordering, detects stray top-level keys, enforces `LAW_DEPTH` lookup granularity,
 * and plans save writes (`standingChanges`, `merged`, `lawWrites`) without overwriting research findings.
 */
export function lawFoldingAndStandingSound() {
	const finding = researchStatus === 'NONE' ? null : { id: 'f1', status: researchStatus };
	const baseChangeRow: LawChangeRow = {
		id: 'jc1',
		effective_from: '2025-12-01',
		finding_id: null,
		law: {
			subtotal: {
				GROSS: { previous: 'BASIC' },
				BASIC: {}
			},
			allowance_catalog: {
				MEAL: { lookup: { cap: 100, tax_free: true } }
			},
			unknown_block: 1
		}
	};
	const draftChangeRow: LawChangeRow = {
		id: 'jc2',
		effective_from: '2026-01-01',
		finding_id: finding,
		law: {
			allowance_catalog: {
				MEAL: { lookup: { cap: 200 } }
			}
		}
	};
	const draftChangeJson: JsonObject = {
		id: 'jc2',
		jurisdiction_code: 'MY',
		effective_from: '2026-01-01',
		finding_id: finding,
		law: {
			allowance_catalog: {
				MEAL: { lookup: { cap: 200 } }
			}
		}
	};

	const expectedStanding = researchStatus === 'NONE' || researchStatus === 'CONFIRMED';
	if (standing(draftChangeJson) !== expectedStanding) return false;
	if (changeOf(draftChangeRow).id !== 'jc2') return false;

	const chain: readonly LawChangeRow[] = [baseChangeRow, draftChangeRow];
	const liveChain = standingChanges(chain);
	if (liveChain.length !== (expectedStanding ? 2 : 1)) return false;
	if (liveChain[0]?.id !== 'jc1') return false;

	// LAW_DEPTH opens 3 levels + `lookup` on known row families, and stops inside row fields
	if (!LAW_DEPTH(['allowance_catalog', 'MEAL', 'lookup'])) return false;
	if (LAW_DEPTH(['allowance_catalog', 'MEAL', 'conversion'])) return false;
	if (LAW_DEPTH(['conversions', 'day', 'basis'])) return false;

	// `merged` deep-merges nested lookup keys and preserves explicit `null` removals for the fold
	const mergedPatch = merged(
		{ allowance_catalog: { MEAL: { lookup: { cap: 100, tax_free: true } } } },
		{ allowance_catalog: { MEAL: { lookup: { cap: 250, old: null } } } },
		LAW_DEPTH
	);
	const mergedCatalog = mergedPatch.allowance_catalog;
	const mergedMeal = isJsonObject(mergedCatalog) ? mergedCatalog.MEAL : undefined;
	const mergedLookup = isJsonObject(mergedMeal) ? mergedMeal.lookup : undefined;
	if (
		!isJsonObject(mergedLookup) ||
		mergedLookup.cap !== 250 ||
		mergedLookup.tax_free !== true ||
		mergedLookup.old !== null
	) {
		return false;
	}

	const subtotals =
		chainMode === 'linear'
			? [
					{ code: 'NET', previous: 'GROSS' },
					{ code: 'BASIC', previous: null },
					{ code: 'GROSS', previous: 'BASIC' }
				]
			: [
					{ code: 'NET', previous: 'MISSING' },
					{ code: 'BASIC', previous: null }
				];
	const linked = chained(subtotals);
	if (chainMode === 'linear') {
		if (linked.map((r) => r.code).join(',') !== 'BASIC,GROSS,NET') return false;
	} else {
		if (linked.length !== 1 || linked[0]?.code !== 'BASIC') return false;
	}

	const lookup = lawsOf({
		jurisdiction: [{ id: 'j1', code: 'MY', currency: 'MYR', time_zone: 'Asia/Kuala_Lumpur' }],
		jurisdiction_change: [
			{
				id: 'jc1',
				jurisdiction_code: 'MY',
				effective_from: '2025-12-01',
				finding_id: null,
				law: {
					subtotal: {
						GROSS: { previous: 'BASIC' },
						BASIC: {}
					},
					allowance_catalog: {
						MEAL: { lookup: { cap: 100, tax_free: true } }
					},
					unknown_block: 1
				}
			},
			draftChangeJson
		]
	});

	const law = lookup('MY', queryDay);
	if (law === undefined) return false;
	if (law.on !== queryDay || law.settings.currency !== 'MYR') return false;
	if (!law.strays.includes('unknown_block')) return false;
	if (law.rows.subtotal.map((r) => r.code).join(',') !== 'BASIC,GROSS') return false;

	const meal = law.rows.allowance_catalog.find((r) => r.code === 'MEAL');
	if (meal === undefined || !isJsonObject(meal.lookup)) return false;

	const secondApplies = queryDay >= '2026-01-01' && expectedStanding;
	if (meal.lookup.cap !== (secondApplies ? 200 : 100) || meal.lookup.tax_free !== true) {
		return false;
	}

	// `lawWrites` correction mode (`from === null`) updates the standing owner row and never creates
	const capPatch: JsonObject = { allowance_catalog: { MEAL: { lookup: { cap: 300 } } } };
	const correctedWrites = lawWrites(chain, law, capPatch, null);
	if (correctedWrites.create.length !== 0 || correctedWrites.update.length !== 1) return false;
	const expectedOwnerId = secondApplies ? 'jc2' : 'jc1';
	if (correctedWrites.update[0]?.target.id !== expectedOwnerId) return false;

	// `lawWrites` on an existing manual date merges in place; on a finding date it creates a new manual row
	const onManualDate = lawWrites(chain, law, capPatch, '2025-12-01');
	if (onManualDate.create.length !== 0 || onManualDate.update.length !== 1) return false;
	if (onManualDate.update[0]?.target.id !== 'jc1') return false;

	const onSecondDate = lawWrites(chain, law, capPatch, '2026-01-01');
	if (researchStatus === 'NONE') {
		if (onSecondDate.create.length !== 0 || onSecondDate.update.length !== 1) return false;
		if (onSecondDate.update[0]?.target.id !== 'jc2') return false;
	} else {
		if (onSecondDate.update.length !== 0 || onSecondDate.create.length !== 1) return false;
		if (
			onSecondDate.create[0]?.jurisdiction_code !== 'MY' ||
			onSecondDate.create[0]?.effective_from !== '2026-01-01'
		) {
			return false;
		}
	}

	// `lawWrites` on a new date creates a fresh change row
	const onNewDate = lawWrites(chain, law, capPatch, '2026-03-01');
	if (
		onNewDate.update.length !== 0 ||
		onNewDate.create.length !== 1 ||
		onNewDate.create[0]?.effective_from !== '2026-03-01'
	) {
		return false;
	}

	return LAW_ROWS.length === 12;
}
