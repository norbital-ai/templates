// The ledger's pure core, for any history: a source posts the difference from what it has posted, so a sync started
// again finds nothing to write; no ledger row is negative; and a balance is the fold of its ledger rows, whatever their
// order. The breadth of what the every-day walks (`every_day_kit.ts`) check through the engine on a few seeds.
// A failure prints its shrunk input and a replay token: `{ arbitrary: { replay } }` reruns that case alone.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Arbitrary, Schema } from 'effect';
import {
	apply,
	diff,
	expired,
	windowStart,
	type Accounts,
	type Movement,
	type Wanted,
	type Window
} from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import { moved } from '../../src/data/model/employee_profile/employee_balance/service/ledger_store.ts';
import { addDays } from '../../src/lib/foundation.ts';

const RUNS = { arbitrary: { runs: 500 } };
const between = (minimum: number, maximum: number) =>
	Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
const Key = Schema.Struct({
	account: Schema.Literals(['leave', 'claim', 'pay', 'statutory']),
	code: Schema.Literals(['ANNUAL_LEAVE', 'NPL', 'FUND.employee']),
	period: Schema.Literals([
		'ZZ.Y.2026-01-01',
		'ZZ.M.2026-03-01',
		'ZZ.E.2026-02-14',
		'ZC.S.2025-07-09'
	]),
	measure: Schema.Literals(['entitled', 'carried', 'used', 'limit', 'paid', 'total'])
});
/** Amounts as a ledger holds them: half days and cents, either sign. */
const amount = Arbitrary.map(between(-200_000, 200_000), (cents) => cents / 100);
const wanted = Arbitrary.array(
	Arbitrary.map(
		Arbitrary.all({ key: Arbitrary.schema(Key), amount, day: between(0, 400) }),
		({ key, amount, day }): Wanted => ({ ...key, amount, effective_on: addDays('2026-01-01', day) })
	),
	{ maxLength: 12 }
);
/** What a source has posted already. */
const posted = Arbitrary.map(wanted, (rows) =>
	rows.map((row): Movement => ({ ...row, source: 's' }))
);
const balanceOf = (account: Accounts) => ({
	id: '00000000-0000-4000-8000-000000000001',
	revision: 1,
	account
});
const path = (row: { account: string; code: string; period: string; measure: string }) =>
	`${row.account}/${row.code}/${row.period}/${row.measure}`;
/** An independent sum, key by key, to the ledger's eight places. */
const sums = (rows: readonly { readonly key: string; readonly amount: number }[]) => {
	const held = new Map<string, number>();
	for (const { key, amount } of rows) held.set(key, (held.get(key) ?? 0) + amount);
	return new Map(
		[...held].flatMap(([key, value]) => {
			const rounded = Math.round(value * 1e8) / 1e8;
			return rounded === 0 ? [] : [[key, rounded] as const];
		})
	);
};
const flat = (accounts: Accounts) =>
	new Map(
		Object.entries(accounts).flatMap(([account, codes]) =>
			Object.entries(codes).flatMap(([code, periods]) =>
				Object.entries(periods).flatMap(([period, measures]) =>
					Object.entries(measures).flatMap(([measure, value]) =>
						value === 0 ? [] : [[path({ account, code, period, measure }), value] as const]
					)
				)
			)
		)
	);
const sorted = (rows: readonly Movement[]) =>
	rows.map((row) => `${path(row)} ${row.amount}`).toSorted();

describe('a source posting, whatever it posted before and wants now', () => {
	it.prop(
		'posts what takes its rows to what it wants, and a sync started again posts nothing',
		{ before: posted, now: wanted },
		({ before, now }) => {
			const moves = diff('s', now, before);
			const after = [...before, ...moves];
			assert.deepEqual(diff('s', now, after), []);
			assert.deepEqual(
				sums(after.map((row) => ({ key: path(row), amount: row.amount }))),
				sums(now.map((row) => ({ key: path(row), amount: row.amount })))
			);
		},
		RUNS
	);
	it.prop(
		'never posts a row that is zero, negative or another source’s',
		{ before: posted, now: wanted },
		({ before, now }) => {
			// a ledger row is never negative: its operation says which way it moves
			const moves = diff('s', now, before);
			const { rows } = moved(balanceOf({}), moves);
			assert.equal(rows.length, moves.length);
			for (const [at, row] of rows.entries()) {
				const amount = Number(row.amount);
				assert.ok(amount > 0 && Number.isFinite(amount), `${row.amount}`);
				assert.ok(row.operation === 'ADD' || row.operation === 'DEDUCT');
				assert.equal(row.operation === 'DEDUCT' ? -amount : amount, moves[at]?.amount);
				assert.equal(row.source, 's');
			}
		},
		RUNS
	);
	it.prop(
		'posts the same whatever order its rows are read in',
		{ before: posted, now: wanted },
		({ before, now }) =>
			assert.deepEqual(
				sorted(diff('s', now.toReversed(), before.toReversed())),
				sorted(diff('s', now, before))
			),
		RUNS
	);
});

describe('a balance, whatever its ledger', () => {
	const ledger = Arbitrary.array(
		Arbitrary.all({ source: Arbitrary.schema(Schema.Literals(['a', 'b', 'c'])), now: wanted }),
		{ maxLength: 6 }
	);
	it.prop(
		'holds the sum of its ledger rows, key by key, however the rows are split and ordered',
		{ syncs: ledger, cut: between(0, 40) },
		({ syncs, cut }) => {
			// each source syncs in turn: what it posts is the difference from its own rows so far
			const rows = syncs.reduce<readonly Movement[]>(
				(done, { source, now }) => [
					...done,
					...diff(
						source,
						now,
						done.filter((row) => row.source === source)
					)
				],
				[]
			);
			const independent = sums(rows.map((row) => ({ key: path(row), amount: row.amount })));
			assert.deepEqual(flat(apply({}, rows)), independent);
			const at = Math.min(cut, rows.length);
			assert.deepEqual(flat(apply(apply({}, rows.slice(0, at)), rows.slice(at))), independent);
			assert.deepEqual(flat(apply({}, rows.toReversed())), independent);
			// the last word of each source is what the balance holds of it
			const last = new Map(syncs.map(({ source, now }) => [source, now]));
			assert.deepEqual(
				independent,
				sums([...last.values()].flat().map((row) => ({ key: path(row), amount: row.amount })))
			);
		},
		RUNS
	);
	const periods = Arbitrary.array(
		Arbitrary.all({
			letter: Arbitrary.schema(Schema.Literals(['Y', 'M', 'S', 'B', 'L', 'E'])),
			start: between(0, 3650),
			amount
		}),
		{ maxLength: 10 }
	);
	it.prop(
		'lets old periods go once: what retention leaves, retention leaves alone, and a newer period stands',
		{ held: periods, today: between(1500, 3650), years: between(1, 7) },
		({ held, today, years }) => {
			const on = addDays('2018-01-01', today);
			const accounts = apply(
				{},
				held.map(({ letter, start, amount }): Movement => ({
					account: 'leave',
					code: 'ANNUAL_LEAVE',
					period: `ZZ.${letter}.${addDays('2018-01-01', start)}`,
					measure: 'entitled',
					amount,
					effective_on: on,
					source: 's'
				}))
			);
			const { account: kept } = moved(balanceOf(accounts), expired(accounts, on, years)).balance
				.set;
			assert.deepEqual(expired(kept, on, years), []);
			for (const [period, measures] of Object.entries(kept.leave?.['ANNUAL_LEAVE'] ?? {}))
				assert.deepEqual(measures, accounts.leave?.['ANNUAL_LEAVE']?.[period]);
		},
		RUNS
	);
});

describe('a leave or claim window, for any row and any start of service', () => {
	const month = between(1, 12);
	const window = Arbitrary.schema(
		Schema.Union([
			Schema.Struct({
				kind: Schema.Literal('YEAR'),
				start_month: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 }))
			}),
			Schema.Struct({ kind: Schema.Literal('MONTH') }),
			Schema.Struct({
				kind: Schema.Literal('SERVICE_YEAR'),
				offset_months: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 24 }))
			}),
			Schema.Struct({
				kind: Schema.Literal('BLOCK'),
				months: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 36 }))
			}),
			Schema.Struct({ kind: Schema.Literal('LIFETIME') })
		])
	);
	/** The first day a window of this row is open: a service year waits out its offset. */
	const opens = (w: Window, started: string) =>
		w.kind === 'SERVICE_YEAR' ? windowStart(w, started, started) : started;
	const days = {
		w: window,
		start: between(0, 7300),
		gap: between(0, 2000),
		within: between(0, 1000)
	};
	it.prop(
		'opens on or before the day, and its own first day falls in it',
		days,
		({ w, start, gap }) => {
			const started = addDays('2005-01-01', start);
			const on = addDays(opens(w, started), gap);
			const first = windowStart(w, on, started);
			assert.ok(first <= on, `${first} after ${on}`);
			assert.equal(windowStart(w, first, started), first);
		},
		RUNS
	);
	it.prop(
		'is one stretch of days: each next day is in the same window or opens the next',
		days,
		({ w, start, gap, within }) => {
			const started = addDays('2005-01-01', start);
			const on = addDays(opens(w, started), gap);
			const later = addDays(on, within);
			const next = windowStart(w, addDays(on, 1), started);
			assert.ok(next === windowStart(w, on, started) || next === addDays(on, 1), `${on}: ${next}`);
			// later days never fall in an earlier window
			assert.ok(windowStart(w, on, started) <= windowStart(w, later, started));
		},
		RUNS
	);
	it.prop(
		'a year or a month is the calendar’s, from its start month',
		{ start_month: month, day: between(0, 7300) },
		({ start_month, day }) => {
			const on = addDays('2005-01-01', day);
			const year = windowStart({ kind: 'YEAR', start_month }, on, '2000-01-01');
			assert.equal(Number(year.slice(5, 7)), start_month);
			assert.equal(year.slice(8), '01');
			assert.ok(on < `${Number(year.slice(0, 4)) + 1}${year.slice(4)}`);
			assert.equal(windowStart({ kind: 'MONTH' }, on, '2000-01-01'), `${on.slice(0, 7)}-01`);
		},
		RUNS
	);
});
