// Direct-import formal verification of dated change folding, patch round-trip, correction ownership,
// date range coverage, and dated fact row write planning.
import {
	ALWAYS,
	corrected,
	covers,
	factWrites,
	factsOf,
	firstTouched,
	inForce,
	leafLength,
	leaves,
	opens,
	ordered,
	patchOf,
	type Change,
	type Fact,
	type FactShape
} from './+service.ts';
import { isJsonObject, stableJson, type JsonObject } from '../foundation/+service.ts';

type EvalDay = '2025-12-01' | '2026-06-01';
type PatchMode = 'update_rate' | 'clear_bonus' | 'noop';
type FactAction = 'keep' | 'add_date' | 'clear_field' | 'delete_row';

let evalDay: EvalDay = '2026-06-01';
let patchMode: PatchMode = 'update_rate';
let factAction: FactAction = 'keep';
let reverseInput = false;

export function setDayAndOrder(day: EvalDay, reversed: boolean) {
	evalDay = day;
	reverseInput = reversed;
}

export function setPatchMode(mode: PatchMode) {
	patchMode = mode;
}

export function setFactCase(action: FactAction) {
	factAction = action;
}

const BASE_CHANGES: readonly Change[] = [
	{
		id: 'c1',
		effective_from: '2025-12-01',
		patch: { rate: { amount: 100 }, bonus: { amount: 20 } }
	},
	{
		id: 'c2',
		effective_from: '2026-01-01',
		patch: { rate: { amount: 120 } }
	}
];

/** Folding dated changes is permutation-invariant, tracks exact owning change ids, and preserves depth rules. */
export function foldOrderAndDepthSound() {
	const input = reverseInput ? [...BASE_CHANGES].reverse() : BASE_CHANGES;
	const sorted = ordered(input);
	if (sorted[0]?.id !== 'c1' || sorted[1]?.id !== 'c2') return false;

	const folded = inForce(input, evalDay, 2);
	const forward = inForce(BASE_CHANGES, evalDay, 2);
	if (stableJson(folded.state) !== stableJson(forward.state)) return false;

	const expectedRate = evalDay < '2026-01-01' ? 100 : 120;
	const expectedOwner = evalDay < '2026-01-01' ? 'c1' : 'c2';
	const rateObj = folded.state.rate;
	if (!isJsonObject(rateObj)) return false;
	if (rateObj.amount !== expectedRate) return false;
	if (folded.set_by['rate/amount'] !== expectedOwner) return false;

	if (!opens(2, ['rate']) || opens(2, ['rate', 'amount'])) return false;
	if (leafLength(2, ['rate', 'amount', 'extra']) !== 2) return false;
	if (leaves({ rate: { amount: 120 } }, 2).length !== 1) return false;

	const range = { from: ALWAYS, to: '2026-03-01' };
	if (covers(range, evalDay) !== evalDay <= '2026-03-01') return false;
	return true;
}

/** `patchOf`, `corrected`, and `firstTouched` preserve round-trip equality and exact earliest altered date. */
export function patchAndCorrectionSound() {
	const before = inForce(BASE_CHANGES, evalDay, 2);
	const afterState: JsonObject =
		patchMode === 'update_rate'
			? { rate: { amount: 150 }, bonus: { amount: 20 } }
			: patchMode === 'clear_bonus'
				? { rate: before.state.rate ?? { amount: 100 } }
				: before.state;

	const diffPatch = patchOf(before.state, afterState, 2);
	if (patchMode === 'noop' && Object.keys(diffPatch).length !== 0) return false;

	const updates = corrected(BASE_CHANGES, before.set_by, diffPatch, 2);
	const nextChanges: readonly Change[] = BASE_CHANGES.map((row) => ({
		...row,
		patch: updates.get(row.id) ?? row.patch
	}));
	const refolded = inForce(nextChanges, evalDay, 2);
	if (stableJson(refolded.state) !== stableJson(afterState)) return false;

	const touched = firstTouched(BASE_CHANGES, nextChanges);
	if (patchMode === 'noop') return touched === undefined;
	if (patchMode === 'clear_bonus') return touched === '2025-12-01';
	return touched === (evalDay < '2026-01-01' ? '2025-12-01' : '2026-01-01');
}

/** `factsOf` and `factWrites` are idempotent on unchanged facts and produce exact create/update/delete sets. */
export function datedFactsWritePlanSound() {
	const shape: FactShape = { fields: ['job_title'], attributes: ['signed_on'], record: 'extra' };
	const stored: readonly JsonObject[] = [
		{
			id: 'r1',
			revision: 1,
			effective_from: '2026-01-01',
			job_title: 'Engineer',
			extra: { tier: 1 }
		}
	];
	const baseFacts = factsOf(stored, shape);
	const edited: readonly Fact[] =
		factAction === 'keep'
			? baseFacts
			: factAction === 'add_date'
				? [...baseFacts, { name: 'job_title', value: 'Senior', from: '2026-04-01' }]
				: factAction === 'clear_field'
					? [{ name: 'job_title', value: null, from: '2026-01-01' }]
					: [];

	const plan = factWrites(stored, edited, { employment_id: 'e1' }, shape);
	if (factAction === 'keep') {
		return (
			plan.create.length === 0 &&
			plan.update.length === 0 &&
			plan.delete.length === 0 &&
			plan.dates.length === 0
		);
	}
	if (factAction === 'add_date') {
		return (
			plan.create.length === 1 &&
			plan.update.length === 0 &&
			plan.delete.length === 0 &&
			plan.dates.length === 1 &&
			plan.dates[0] === '2026-04-01'
		);
	}
	if (factAction === 'clear_field') {
		return (
			plan.create.length === 0 &&
			plan.update.length === 1 &&
			plan.delete.length === 0 &&
			plan.dates.length === 1 &&
			plan.dates[0] === '2026-01-01'
		);
	}
	return (
		plan.create.length === 0 &&
		plan.update.length === 0 &&
		plan.delete.length === 1 &&
		plan.dates.length === 1 &&
		plan.dates[0] === '2026-01-01'
	);
}
