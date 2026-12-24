// Every input of the list (`INPUTS`), changed after its months were closed. No month that ended before the day the list
// dates the change by moves; the next run brings every closed month to what a company that had it right from the start
// would have paid; and the change does move pay, or the test proves nothing. `HR_SEED=<n>` draws the same changes again.
import assert from 'node:assert/strict';
import { it } from 'vitest';
import type { JsonObject } from '../../src/lib/foundation.ts';
import { objectValue } from '../../src/lib/reads.ts';
import {
	INPUTS,
	INPUT_MODELS,
	type InputModel
} from '../../src/data/model/payroll_run/service/inputs.ts';
import { OFF, WORK } from '../kit.ts';
import { A, agree, clocked, entry, hire, id, pay, put, rostered } from '../leaks/kit.ts';
import { chance, dice, wrong, type Changed } from './life.ts';
import {
	COMPANY,
	apply,
	neverWrong,
	paidFor,
	people,
	real,
	text,
	world,
	type Edit,
	type World
} from './world.ts';

const [ROSTERED = '', OFFICE = '', LEFT = ''] = people(3);

/** Four closed months of three people: one on a roster and docked, one with every kind of entry, one who left in March. */
const start = () => {
	const life = world(real);
	const week = id();
	put(life, 'shift_pattern', {
		id: week,
		entity_id: COMPANY,
		code: 'WEEK',
		name: 'Week',
		effective_range: { from: '2025-01-01', to: null },
		pattern: {
			days: {
				...Object.fromEntries(
					['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'].map((day) => [day, WORK])
				),
				SATURDAY: OFF,
				SUNDAY: OFF
			}
		}
	});
	const own = hire(life, ROSTERED);
	agree(life, own, '2026-01-01', { dock_undertime: true, shift_pattern_id: week });
	rostered(life, own, '2025-12-15', '2026-05-31');
	clocked(life, own, '2026-02-10', 11, 3);
	const office = hire(life, OFFICE);
	agree(life, office, '2026-01-01', { shift_pattern_id: week });
	const left = hire(life, LEFT, { to: '2026-03-31' });
	for (const employment of [office, left]) {
		put(life, 'leave_catalog_entry', {
			id: id(),
			entity_id: COMPANY,
			employment_id: employment,
			catalog_code: 'NPL',
			encashment: false,
			leave_catalog_entry_day: ['AM', 'PM'].map((part) => ({
				id: id(),
				incurred_on: '2026-02-04',
				part
			}))
		});
		entry(life, 'claim_catalog_entry', employment, 'MEDICAL_CLAIM', 700, '2026-02-12');
		entry(life, 'adhoc_catalog_entry', employment, 'BONUS', 500, '2026-02-12');
		const loan = id();
		put(life, 'loan_catalog_entry', {
			id: loan,
			employment_id: employment,
			catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
			quantity: 300,
			repayment_period: { from: '2026-01-10', to: '2026-03-10' }
		});
		for (const paid_on of ['2026-01-10', '2026-02-10', '2026-03-10'])
			put(life, 'loan_catalog_entry_repayment', {
				id: id(),
				employment_id: employment,
				loan_id: loan,
				paid_on,
				amount: 100
			});
	}
	for (const period of ['2026-01', '2026-02', '2026-03', '2026-04']) pay(life, A, period);
	return life;
};

const isInput = (model: string): model is InputModel => model in INPUTS;
/** The days a row is dated by, as the list says its model is. */
const daysOf = (model: string, row: JsonObject): readonly string[] => {
	assert.ok(isInput(model), model);
	const [field = '', of = ''] = INPUTS[model].dated.split('.');
	const held = row[field];
	if (Array.isArray(held)) return held.map((one) => text(objectValue(one)[of]));
	return [text(of === '' ? held : objectValue(held)[of])];
};
/** The first day an edit says something else of: the row's own as it was and as it is, or where its last day moved. */
const since = (life: World, edit: Edit): readonly string[] => {
	const was = life.rows[edit.model]?.find(
		(row) => row.id === ('put' in edit ? edit.put.id : edit.remove)
	);
	if (was === undefined) return 'put' in edit ? daysOf(edit.model, edit.put) : [];
	if (!('put' in edit)) return daysOf(edit.model, was);
	const differ = Object.keys(edit.put).filter(
		(key) => JSON.stringify(edit.put[key]) !== JSON.stringify(was[key] ?? null)
	);
	const ends = [was, edit.put].map((row) => objectValue(row.effective_range ?? {}).to);
	return differ.length > 0 && differ.every((key) => key === 'effective_range' || key === 'ending')
		? ends.map((end) => text(end) || '~')
		: [was, edit.put].flatMap((row) => daysOf(edit.model, row));
};
const figures = (life: World) =>
	new Map(
		[...paidFor(life)].flatMap(([at, items]) =>
			[...items].map(([item, value]) => [`${at} ${item}`, value] as const)
		)
	);
const apart = (one: ReadonlyMap<string, number>, other: ReadonlyMap<string, number>) =>
	[...new Set([...one.keys(), ...other.keys()])].filter(
		(key) => Math.abs((one.get(key) ?? 0) - (other.get(key) ?? 0)) > 0.0005
	);

const closed = start();
const before = figures(neverWrong(closed));
/** What was paid says nothing of what a month should be: the lives close runs, and settle what a leaver owed. */
const isSaid = (model: InputModel): model is Exclude<Changed, 'obligation'> =>
	model !== 'payroll_run' && model !== 'obligation';
/** How many changes of each input that move pay are looked at. */
const DRAWS = Number(process.env.HR_DRAWS ?? 3);

it.each(INPUT_MODELS.filter(isSaid))('%s, changed after its months are closed', (model) => {
	const seed = Number(process.env.HR_SEED ?? Math.floor(Math.random() * 1e9));
	const die = dice(seed);
	let moved = 0;
	for (let n = 0; moved < DRAWS; n++) {
		assert.ok(n < 40 * DRAWS, `HR_SEED=${seed}: a change of ${model} moves no pay`);
		const life: World = { ...closed, rows: structuredClone(closed.rows), drafts: [] };
		const { changes } = chance(life, die, people(3), [A]);
		const [what, change] = die.pick(changes[model]) ?? [];
		const edits = change?.(die.pick(people(3)) ?? '') ?? [];
		if (what === undefined || edits.length === 0) continue;
		const on = edits.flatMap((edit) => since(life, edit)).toSorted()[0] ?? '';
		const said = `HR_SEED=${seed}: ${what} from ${on}: ${JSON.stringify(edits)}`;
		apply(life, { act: 'edit', what, edits });
		const changed = apart(before, figures(neverWrong(life)));
		if (changed.length === 0) continue;
		moved++;
		assert.deepEqual(
			changed.filter((key) => (key.split(' ')[2] ?? '') < on.slice(0, 7)),
			[],
			`${said}: a month before it moves`
		);
		const slips = pay(life, A, '2026-05');
		const run = life.rows.payroll_run?.find((row) => row.period === '2026-05');
		assert.ok(run !== undefined);
		const fault = wrong(
			life,
			run,
			slips.map((slip) => slip.employee_id)
		);
		assert.equal(fault, undefined, said);
	}
});
