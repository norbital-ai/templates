// Dated rows, for any chain of changes: what is in force on a day does not hang on the order rows are read in; a
// change and the patch an edit makes of it give back the edited row; a correction makes the day hold what was asked;
// and a write to one change moves nothing outside the days it says it reaches, so the periods it amends are all the
// periods it changes. The breadth the engine's correction suites (`tests/corrections/`) leave to generated chains.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Arbitrary, Schema } from 'effect';
import { corrected, inForce, patchOf, reachOf, type Change } from '../../src/lib/dated.ts';
import { addDays, isJsonObject, type Json, type JsonObject } from '../../src/lib/foundation.ts';

const RUNS = { arbitrary: { runs: 500 } };
/** Two keys deep, as terms and a law's lookups are read. */
const DEPTH = 2;
const between = (minimum: number, maximum: number) =>
	Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
const FIRSTS = ['2026-01-01', '2026-02-01', '2026-03-01', '2026-03-16', '2026-05-01', '2026-08-01'];
const first = Arbitrary.map(
	between(0, FIRSTS.length - 1),
	(index) => FIRSTS[index] ?? '2026-01-01'
);
/** What a patch may take away: nothing, a value, or a value and the whole `lookup` block. */
type Taken = 'nothing' | 'values' | 'blocks';
/** A value a patch names: a number, or `null` where `taken` lets it take the value away. */
const value = (taken: Taken): Arbitrary.Arbitrary<Json> =>
	Arbitrary.map(between(taken === 'nothing' ? 0 : -1, 9), (n): Json => (n < 0 ? null : n));
/** A patch of some of `rate`, `hours` and `lookup.{x,y}`; with `blocks`, `lookup` may be taken away whole. */
const patch = (taken: Taken) =>
	Arbitrary.map(
		Arbitrary.all({
			rate: between(0, 3),
			hours: between(0, 3),
			lookup: between(0, 3),
			x: value(taken),
			y: value(taken),
			hoursValue: value(taken),
			rateValue: value(taken)
		}),
		({ rate, hours, lookup, x, y, hoursValue, rateValue }): JsonObject => ({
			...(rate === 0 ? {} : { rate: rateValue }),
			...(hours === 0 ? {} : { hours: hoursValue }),
			...(lookup === 0
				? {}
				: lookup === 1 && taken === 'blocks'
					? { lookup: null }
					: { lookup: { ...(lookup === 2 ? { x } : { y }), ...(lookup === 3 ? { x } : {}) } })
		})
	);
const chain = (taken: Taken) =>
	Arbitrary.map(
		Arbitrary.array(Arbitrary.all({ on: first, patch: patch(taken) }), { maxLength: 6 }),
		(rows): readonly Change[] =>
			rows.map(({ on, patch }, index) => ({ id: `c${index}`, effective_from: on, patch }))
	);
/** Every day a change can start on, and the day before each. */
const DAYS = [...FIRSTS.flatMap((day) => [addDays(day, -1), day]), '2026-12-31'];
/** A document as it reads, with the keys that hold nothing left out. */
const shown = (doc: JsonObject): JsonObject =>
	Object.fromEntries(
		Object.entries(doc).flatMap(([key, held]): [string, Json][] => {
			if (!isJsonObject(held)) return held === null ? [] : [[key, held]];
			const inner = shown(held);
			return Object.keys(inner).length === 0 ? [] : [[key, inner]];
		})
	);
/** `doc` with `patch` laid over it, two keys deep, `null` taking a value away. */
const over = (doc: JsonObject, patch: JsonObject, depth = DEPTH): JsonObject =>
	shown(
		Object.fromEntries(
			[...new Set([...Object.keys(doc), ...Object.keys(patch)])].map((key): [string, Json] => {
				const held = doc[key] ?? null;
				const next = patch[key];
				if (next === undefined) return [key, held];
				if (isJsonObject(next) && depth > 1)
					return [key, over(isJsonObject(held) ? held : {}, next, depth - 1)];
				return [key, next];
			})
		)
	);

describe('what is in force on a day, for any chain of dated changes', () => {
	it.prop(
		'is the same whatever order the rows are read in',
		{ rows: chain('blocks') },
		({ rows }) => {
			for (const day of DAYS)
				assert.deepEqual(inForce(rows.toReversed(), day, DEPTH), inForce(rows, day, DEPTH), day);
		},
		RUNS
	);
	it.prop(
		'after an edit is the edited row: the patch an edit makes gives the document back',
		{ before: patch('nothing'), after: patch('nothing') },
		({ before, after }) => {
			const edit = patchOf(shown(before), shown(after), DEPTH);
			const rows = [
				{ id: 'a', effective_from: '2026-01-01', patch: shown(before) },
				{ id: 'b', effective_from: '2026-02-01', patch: edit }
			];
			assert.deepEqual(shown(inForce(rows, '2026-02-01', DEPTH).state), shown(after));
		},
		RUNS
	);
	it.prop(
		'after a correction holds on that day what was asked, the values put on the changes that set them',
		{ rows: chain('nothing'), day: between(0, DAYS.length - 1), fix: patch('blocks') },
		({ rows, day, fix }) => {
			const on = DAYS[day] ?? '2026-12-31';
			const earliest = rows.map((row) => row.effective_from).toSorted()[0];
			// a day before every change has nothing in force to correct
			if (earliest === undefined || earliest > on) return;
			const was = inForce(rows, on, DEPTH);
			const out = corrected(rows, was.set_by, fix, DEPTH);
			const now = rows.map((row) => ({ ...row, patch: out.get(row.id) ?? row.patch }));
			assert.deepEqual(shown(inForce(now, on, DEPTH).state), over(was.state, fix));
		},
		RUNS
	);
});

describe('a write to one dated change, for any chain', () => {
	const write = Arbitrary.all({
		others: chain('blocks'),
		kind: Arbitrary.schema(Schema.Literals(['create', 'edit', 'delete'])),
		before: Arbitrary.all({ on: first, patch: patch('blocks') }),
		after: Arbitrary.all({ on: first, patch: patch('blocks') })
	});
	it('that takes a block away whole reaches past a later change that sets one key of it', () => {
		const others: readonly Change[] = [
			{ id: 'c0', effective_from: '2026-01-01', patch: { lookup: { x: 1, y: 2 } } },
			{ id: 'c1', effective_from: '2026-05-01', patch: { lookup: { x: 3 } } }
		];
		const gone: Change = { id: 'w', effective_from: '2026-03-01', patch: { lookup: null } };
		// the later change sets `lookup.x` again, and `lookup.y` stays gone after it
		assert.deepEqual(inForce([...others, gone], '2026-05-01', DEPTH).state, {
			lookup: { x: 3 }
		});
		assert.deepEqual(reachOf(others, undefined, gone, DEPTH), { from: '2026-03-01', to: null });
	});
	it.prop(
		'changes nothing in force outside the days it reaches',
		{ write },
		({ write: { others, kind, before, after } }) => {
			const was =
				kind === 'create' ? undefined : { id: 'w', effective_from: before.on, patch: before.patch };
			const now =
				kind === 'delete' ? undefined : { id: 'w', effective_from: after.on, patch: after.patch };
			const reach = reachOf(others, was, now, DEPTH);
			const fold = (row: Change | undefined, day: string) =>
				shown(inForce(row === undefined ? others : [...others, row], day, DEPTH).state);
			for (const day of DAYS) {
				if (reach !== undefined && reach.from <= day && (reach.to === null || day <= reach.to))
					continue;
				assert.deepEqual(fold(now, day), fold(was, day), `${day} outside ${JSON.stringify(reach)}`);
			}
		},
		RUNS
	);
});
