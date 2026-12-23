// A whole workforce: a run prices a month of more than a thousand roster days, and carries a correction for more people
// than one step works out.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { accountsOf } from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import { pay, run, stateOf } from '../pay_kit.ts';
import {
	ENTITY,
	PAY_GROUP,
	WORK,
	syncAll,
	lawWith,
	measureOf,
	pack,
	stintOver,
	storedQuery,
	uuid,
	workspace,
	packTerms
} from '../kit.ts';

const MONTH = '2026-03';
const days = Array.from({ length: 31 }, (_, at) => `${MONTH}-${String(at + 1).padStart(2, '0')}`);
const PEOPLE = 34; // 34 × 31 = 1,054 roster days
const base = pack(
	'ZZ',
	'Asia/Kuala_Lumpur',
	packTerms(3120, 'MANUAL_LABOUR'),
	{},
	days.map((date) => ({ date, shift: WORK, hours: 8 })),
	[]
);
const [profile] = base.employee_profile ?? [];
const [stint] = base.employment ?? [];
const [terms] = base.contract_terms ?? [];
const [parameters] = base.statutory_parameters ?? [];
const [day] = base.roster_entry ?? [];
const workforce = (size: number, roster: boolean) => {
	const people = Array.from({ length: size - 1 }, (_, at) => 1000 + at * 10);
	return {
		...base,
		sys_user: [
			...(base.sys_user ?? []),
			...people.map((n) => ({
				id: uuid(n),
				name: `P${n}`,
				email: `p${n}@example.test`,
				kind: 'staff'
			}))
		],
		employee_profile: [
			...(base.employee_profile ?? []),
			...people.map((n) => ({ ...profile, id: uuid(n + 1), user_id: uuid(n), name: `P${n}` }))
		],
		employee_balance: [
			...(base.employee_balance ?? []),
			...people.map((n) => ({ id: uuid(n + 2), employee_id: uuid(n + 1), account: {} }))
		],
		employment: [
			...(base.employment ?? []),
			...people.map((n) => ({
				...stint,
				id: uuid(n + 3),
				employee_id: uuid(n + 1),
				employee_number: `W${n}`
			}))
		],
		contract_terms: [
			...(base.contract_terms ?? []),
			...people.map((n) => ({ ...terms, id: uuid(n + 4), employment_id: uuid(n + 3) }))
		],
		statutory_parameters: [
			...(base.statutory_parameters ?? []),
			...people.map((n) => ({ ...parameters, id: uuid(n + 5), employment_id: uuid(n + 3) }))
		],
		roster_entry: !roster
			? []
			: [
					...(base.roster_entry ?? []),
					...people.flatMap((n) =>
						days.map((date, at) => ({
							...day,
							id: uuid(100000 + n * 40 + at),
							employment_id: uuid(n + 3),
							work_date: date
						}))
					)
				]
	};
};
const seed = workforce(PEOPLE, true);
/** With so many closed months behind it, a step works out one person: as many steps as people, and runs chain eight deep. */
const HIRED = 11;
const longClosed = Array.from({ length: 125 }, (_, at) => {
	const first = new Date(Date.UTC(2025, 7 + at, 1)).toISOString().slice(0, 10);
	const last = new Date(Date.UTC(2025, 8 + at, 0)).toISOString().slice(0, 10);
	return {
		id: uuid(900000 + at),
		entity_id: ENTITY,
		pay_group_id: PAY_GROUP,
		run_number: at + 1,
		period: first.slice(0, 7),
		kind: 'ON_CYCLE',
		salary_coverage: { from: first, to: last },
		pay_date: last,
		state: 'CLOSED'
	};
});

describe('scheduled entitlement batches', () => {
	it.live(
		'keeps updating both batches beyond eight calendar changes',
		() => {
			const seed = lawWith(workforce(41, false), {
				leave_catalog: {
					HOSPITALIZATION_LEAVE: {
						subtotal: 'WAGE_ARREARS',
						paid_share: '1',
						description: 'Daily grant for the continuation test.',
						lookup: {
							unit: 'DAY',
							window: 'CALENDAR_YEAR',
							entitlement: 'return Number(ctx.as_of.slice(-2));'
						}
					}
				}
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				assert.deepEqual((yield* syncAll(t)).failed, []);
				for (let day = 2; day <= 12; day++) {
					t.clock.set(`2026-03-${String(day).padStart(2, '0')}T02:00:00.000Z`);
					assert.deepEqual((yield* t.run_due()).failed, []);
					const { employee_balance } = yield* storedQuery(t, { employee_balance: { limit: 100 } });
					assert.equal(employee_balance.rows.length, 41);
					for (const row of employee_balance.rows)
						assert.equal(
							measureOf(accountsOf(row.account), 'leave', 'HOSPITALIZATION_LEAVE', 'entitled'),
							day
						);
				}
			}).pipe(Effect.provide(workspace({ seed, now: '2026-03-01T02:00:00.000Z' })));
		},
		120000
	);
});

describe('a correction for more people than one step works out', () => {
	it.live(
		'carries all 241 corrections in the next run and pays each person once',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-01');
				const admin = yield* t.as(t.admin);
				const { contract_terms } = yield* storedQuery(t, { contract_terms: { limit: 500 } });
				assert.equal(contract_terms.rows.length, 242);

				yield* admin.act({
					'contract_terms.update': contract_terms.rows.slice(0, 241).map((target) => ({
						target,
						set: { rate: { unit: 'MONTHLY' as const, amount: 3220 } }
					}))
				});
				yield* run(t, '2026-02');
				const { payslip } = yield* storedQuery(t, {
					payslip: { where: { period: { eq: '2026-02' } }, limit: 500 }
				});
				assert.equal(payslip.rows.length, 242);
				assert.equal(new Set(payslip.rows.map((row) => row.employee_id)).size, 242);
				// The fixture deducts a 5% fund and 2% tax on the remaining 95%.
				const breakdown = Schema.decodeUnknownSync(PayslipBreakdown);
				for (const row of payslip.rows) {
					const corrected = Number(row.basic_earnings) === 3220;
					assert.equal(Number(row.gross_earnings), corrected ? 3320 : 3120);
					assert.equal(Number(row.net_pay), corrected ? 3090.92 : 2904.72);
					assert.deepEqual(
						breakdown(row.breakdown)
							.lines.filter((line) => line.period === '2026-01' && line.code === 'BASIC')
							.map((line) => [line.direction, line.amount]),
						corrected ? [['ADD', 100]] : []
					);
				}
				assert.equal(payslip.rows.filter((row) => Number(row.basic_earnings) === 3220).length, 241);
			}).pipe(
				Effect.provide(workspace({ seed: workforce(242, false), now: '2026-02-28T02:00:00.000Z' }))
			),
		180_000
	);
});

describe('a draft with more pages of people than the host lets runs chain', () => {
	it.live(
		'is worked out to its last person',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const made = yield* run(t, '2036-01');
				assert.equal(yield* stateOf(t, made), 'DRAFT');
				const { payslip } = yield* storedQuery(t, { payslip: { limit: 100 } });
				assert.equal(payslip.rows.length, HIRED);
			}).pipe(
				Effect.provide(
					workspace({
						seed: { ...stintOver(workforce(HIRED, false), '2036-01-01'), payroll_run: longClosed },
						now: '2036-01-20T02:00:00.000Z'
					})
				)
			),
		120_000
	);
});

describe('a run over a whole month of rosters', () => {
	it.live('prices more than a thousand roster days in one step', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, MONTH);
			const { payslip } = yield* storedQuery(t, {
				payslip: { fields: ['breakdown'], limit: 100 }
			});
			assert.equal(payslip.rows.length, PEOPLE);
			// a roster day it did not read is an absence, docked from the month
			const breakdown = Schema.decodeUnknownSync(PayslipBreakdown);
			for (const row of payslip.rows)
				assert.deepEqual(
					breakdown(row.breakdown)
						.lines.filter((line) => ['BASIC', 'PRORATED'].includes(line.code))
						.map((line) => [line.code, line.amount]),
					[['BASIC', 3120]]
				);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-04-05T02:00:00.000Z' })))
	);
});
