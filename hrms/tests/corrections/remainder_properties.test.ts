// The one mechanism of a correction, for any lines: what a period should pay now, less what has been paid for it. Run
// after run, whatever HR changes in between, the period ends up paid exactly what its records say now, never twice, line
// by line: the breadth of the clean-slate oracles the chaos suites check through the engine on a few seeds.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Arbitrary, Schema } from 'effect';
import type { Wanted } from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import {
	postingsBetween,
	remainderLines
} from '../../src/data/model/payroll_run/service/history_slice.ts';
import { jsonObject, type JsonObject } from '../../src/lib/foundation.ts';

const RUNS = { arbitrary: { runs: 500 } };
const between = (minimum: number, maximum: number) =>
	Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
const PERIOD = '2026-03';
/** A payslip's lines: a code, its party, an earlier period's back pay or none, and an amount in cents either way. */
const lines = Arbitrary.array(
	Arbitrary.map(
		Arbitrary.all({
			code: Arbitrary.schema(Schema.Literals(['BASIC', 'NPL', 'SUA', 'FUND', 'BONUS'])),
			party: Arbitrary.schema(Schema.Literals(['EMPLOYEE', 'EMPLOYER'])),
			back_pay_period: Arbitrary.schema(Schema.Literals(['', '2026-01', '2026-02'])),
			cents: between(-500_000, 500_000)
		}),
		({ code, party, back_pay_period, cents }): JsonObject => ({
			code,
			label: code,
			subtotal: code === 'NPL' ? 'PAID_BASIC' : 'NET',
			party,
			source: 'employment',
			direction: cents < 0 ? 'DEDUCT' : 'ADD',
			amount: Math.abs(cents) / 100,
			...(back_pay_period === '' ? {} : { back_pay_period })
		})
	),
	{ maxLength: 10 }
);
/** What lines pay, by code, party and back-pay period, to the cent. */
const owed = (rows: readonly JsonObject[]) => {
	const held = new Map<string, number>();
	for (const row of rows) {
		const key = `${String(row.code)}/${String(row.party)}/${String(row.back_pay_period ?? '')}`;
		held.set(
			key,
			(held.get(key) ?? 0) + (row.direction === 'DEDUCT' ? -1 : 1) * Number(row.amount)
		);
	}
	return new Map(
		[...held].flatMap(([key, value]) => {
			const cents = Math.round(value * 100);
			return cents === 0 ? [] : [[key, cents] as const];
		})
	);
};

describe('a paid period worked out again, whatever was paid and is due', () => {
	it.prop(
		'carries what takes the paid lines to the due ones, each line tagged with its period and never negative',
		{ due: lines, paid: lines },
		({ due, paid }) => {
			const carried = remainderLines(due, paid, PERIOD);
			assert.deepEqual(owed([...paid, ...carried.map(jsonObject)]), owed(due));
			for (const line of carried) {
				assert.ok(line.amount > 0, `${line.code} ${line.amount}`);
				assert.equal(line.period, PERIOD);
			}
		},
		RUNS
	);
	it.prop(
		'carries nothing more once carried, and nothing at all where nothing changed',
		{ due: lines, paid: lines },
		({ due, paid }) => {
			const carried = remainderLines(due, paid, PERIOD).map(jsonObject);
			assert.deepEqual(remainderLines(due, [...paid, ...carried], PERIOD), []);
			assert.deepEqual(remainderLines(paid, paid, PERIOD), []);
		},
		RUNS
	);
	it.prop(
		'pays in the end what the records say now, whatever HR changed run after run',
		{ first: lines, edits: Arbitrary.array(lines, { maxLength: 6 }) },
		({ first, edits }) => {
			// each later run carries the period's remainder against everything paid for it so far
			const paid = edits.reduce<readonly JsonObject[]>(
				(sofar, due) => [...sofar, ...remainderLines(due, sofar, PERIOD).map(jsonObject)],
				first
			);
			assert.deepEqual(owed(paid), owed(edits.at(-1) ?? first));
		},
		RUNS
	);
});

describe('a period’s ledger postings worked out again', () => {
	const wanted = Arbitrary.array(
		Arbitrary.map(
			Arbitrary.all({
				account: Arbitrary.schema(Schema.Literals(['pay', 'statutory'])),
				code: Arbitrary.schema(Schema.Literals(['GROSS', 'FUND.employee', 'FUND.employer'])),
				month: Arbitrary.schema(Schema.Literals(['2026-01', '2026-02', '2026-03'])),
				cents: between(-500_000, 500_000)
			}),
			({ account, code, month, cents }): Wanted => ({
				account,
				code,
				period: `ZZ.M.${month}-01`,
				measure: account === 'pay' ? 'total' : 'paid',
				amount: cents / 100,
				effective_on: `${month}-28`
			})
		),
		{ maxLength: 10 }
	);
	const net = (rows: readonly Wanted[]) => {
		const held = new Map<string, number>();
		for (const row of rows) {
			const key = `${row.account}/${row.code}/${row.period}/${row.measure}`;
			held.set(key, (held.get(key) ?? 0) + row.amount);
		}
		return new Map(
			[...held].flatMap(([key, value]) => {
				const cents = Math.round(value * 100);
				return cents === 0 ? [] : [[key, cents] as const];
			})
		);
	};
	it.prop(
		'posts what takes what was posted to what is due, and nothing once posted',
		{ due: wanted, paid: wanted },
		({ due, paid }) => {
			const moves = postingsBetween(due, paid);
			assert.deepEqual(net([...paid, ...moves]), net(due));
			assert.deepEqual(postingsBetween(due, [...paid, ...moves]), []);
		},
		RUNS
	);
});
