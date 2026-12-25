// A company's first run over two years of rosters, every person with an ad hoc entry dated long before it that no run has
// paid: the run goes through its own month alone, pays the old entries as its own, and pays what the same company with only
// the month's roster pays. The months a run goes through for its people are more than one page of roster days: it reads
// every page.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { DateTime, Effect, Schema } from 'effect';
import { monthsOf } from '../../src/data/model/payroll_run/service/months.ts';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { loadCompanies, loadPeople } from '../../src/data/model/payroll_run/service/run_loader.ts';
import {
	ENTITY,
	PAY_GROUP,
	REST,
	WORK,
	pack,
	packTerms,
	uuid,
	workspace,
	storedReader
} from '../kit.ts';
import { run } from '../pay_kit.ts';

const PERIOD = '2026-12';
const NOW = '2027-01-05T02:00:00.000Z';
const dates = (from: string, to: string) => {
	const out: string[] = [];
	for (let at = DateTime.makeUnsafe(from); DateTime.formatIsoDate(at) <= to;)
		(out.push(DateTime.formatIsoDate(at)), (at = DateTime.add(at, { days: 1 })));
	return out;
};
const HISTORY = dates('2025-01-01', '2027-01-31');
const MONTH = dates('2026-12-01', '2026-12-31');
// weekdays worked, weekends rest
const day = (date: string) =>
	[0, 6].includes(new Date(`${date}T00:00:00.000Z`).getUTCDay())
		? { date, shift: REST, hours: 0 }
		: { date, shift: WORK, hours: 8 };

/** `count` people alike in one company, rostered on `days`, each with a bonus dated 2025-01-15 no run has paid. */
const company = (count: number, days: readonly string[]) => {
	const base = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(3120), {}, days.map(day), []);
	const [user] = base.sys_user ?? [];
	const [profile] = base.employee_profile ?? [];
	const [stint] = base.employment ?? [];
	const [terms] = base.contract_terms ?? [];
	const [parameters] = base.statutory_parameters ?? [];
	const people = Array.from({ length: count }, (_, at) => 10_000 + at * 10);
	const many = <R>(row: (n: number) => R) => people.map(row);
	return {
		people: many((n) => uuid(n + 1)),
		seed: {
			...base,
			sys_user: many((n) => ({ ...user, id: uuid(n), email: `p${n}@example.test` })),
			employee_profile: many((n) => ({ ...profile, id: uuid(n + 1), user_id: uuid(n) })),
			employee_balance: many((n) => ({ id: uuid(n + 2), employee_id: uuid(n + 1), account: {} })),
			employment: many((n) => ({
				...stint,
				id: uuid(n + 3),
				employee_id: uuid(n + 1),
				employee_number: `W${n}`
			})),
			contract_terms: many((n) => ({ ...terms, id: uuid(n + 4), employment_id: uuid(n + 3) })),
			statutory_parameters: many((n) => ({
				...parameters,
				id: uuid(n + 5),
				employment_id: uuid(n + 3)
			})),
			adhoc_catalog_entry: many((n) => ({
				id: uuid(n + 6),
				employment_id: uuid(n + 3),
				catalog_code: 'BONUS',
				description: 'Bonus',
				quantity: 100,
				incurred_on: '2025-01-15'
			})),
			roster_entry: people.flatMap((n, person) =>
				(base.roster_entry ?? []).map((row, at) => ({
					...row,
					id: uuid(1_000_000 + person * 1_000 + at),
					employment_id: uuid(n + 3)
				}))
			)
		}
	};
};

/** The period's payslips of 16 people rostered on `days`. */
const paid = (days: readonly string[]) =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		yield* run(t, PERIOD);
		const payslip = yield* t.stored_query.payslip({ name: 'row', limit: 100 });
		return payslip.rows
			.map((row) => ({
				employee_id: row.employee_id,
				basic_earnings: row.basic_earnings,
				gross_earnings: row.gross_earnings,
				net_pay: row.net_pay,
				total_deductions: row.total_deductions,
				employer_cost: row.employer_cost,
				breakdown: row.breakdown
			}))
			.toSorted((a, b) => a.employee_id.localeCompare(b.employee_id));
	}).pipe(Effect.provide(workspace({ seed: company(16, days).seed, now: NOW })));

describe('a first run over years of roster history', () => {
	// 16 people × 700 days before the period: past one read's 10,000 rows
	it.live('reads its own period and pays what the period-only roster pays', () =>
		Effect.gen(function* () {
			const whole = yield* paid(HISTORY);
			assert.equal(whole.length, 16);
			assert.ok(
				whole.every(({ breakdown }) =>
					Schema.decodeUnknownSync(PayslipBreakdown)(breakdown).lines.some(
						(line) => line.code === 'BONUS' && line.period === undefined && line.amount === 100
					)
				),
				'every old bonus is paid by this run'
			);
			assert.deepEqual(whole, yield* paid(MONTH));
		})
	);

	it.live('goes through its own month alone, whatever old entries wait', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const companies = yield* loadCompanies(storedReader(t), 'ZZ');
			const { months } = yield* Effect.fromResult(
				monthsOf(companies, {
					entity_id: ENTITY,
					pay_group_id: PAY_GROUP,
					period: PERIOD,
					kind: 'ON_CYCLE',
					pay_date: '2026-12-25',
					salary_coverage: { from: '2026-12-01', to: '2026-12-31' }
				})
			);
			// the roster days a run reads start with its first month's attendance
			assert.deepEqual(
				months.map((month) => month.attendance),
				[{ from: '2026-12-01', to: '2026-12-31' }]
			);
		}).pipe(Effect.provide(workspace({ seed: company(1, []).seed, now: NOW })))
	);
});

describe('roster reads past one page', () => {
	it.live('the months a run goes through read every roster day of them', () => {
		const { people, seed } = company(16, HISTORY);
		const window = { from: '2025-01-01', to: '2026-12-31' };
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const data = yield* loadPeople(storedReader(t), people, window);
			assert.equal(data.roster_entry?.length, 16 * dates(window.from, window.to).length);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});
});
