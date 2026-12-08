// Roster reads a run makes past one page. A company's first run over two years of rosters, every person with an ad hoc
// entry dated long before it that no run has paid: the run reads its own period, pays the old entries as its own, and
// pays what the same company with only the period's roster pays. A large workforce's month, and the periods a run
// works out again for many people, are more than one page: the run reads every page.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { DateTime, Effect } from 'effect';
import { amendedRun } from '../../src/data/model/payroll_run/service/amended.ts';
import { loadSpan } from '../../src/data/model/payroll_run/service/history_slice.ts';
import { loadRun } from '../../src/data/model/payroll_run/service/run_calculation.ts';
import { isJsonObject, jsonObject, type JsonObject } from '../../src/lib/foundation.ts';
import { objectValue } from '../../src/lib/reads.ts';
import {
	ENTITY,
	PAY_GROUP,
	REST,
	WORK,
	pack,
	packTerms,
	storedQuery,
	storedReader,
	uuid,
	workspace
} from '../kit.ts';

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
				entity_id: ENTITY,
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

/** Every `work_date` test in a read's `where`. */
const dayTests = (value: unknown): JsonObject[] =>
	Array.isArray(value)
		? value.flatMap(dayTests)
		: isJsonObject(value)
			? Object.entries(value).flatMap(([key, test]) =>
					key === 'work_date' && isJsonObject(test) ? [test] : dayTests(test)
				)
			: [];

/** The period's payslips of 16 people rostered on `days`, and how many of the old bonuses the run sealed. */
const paid = (days: readonly string[]) =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		yield* (yield* t.as(t.admin)).act({
			'payroll_run.create': [{ entity_id: ENTITY, period: PERIOD, kind: 'ON_CYCLE' }]
		});
		const { payslip, adhoc_catalog_entry } = yield* storedQuery(t, {
			payslip: {
				fields: [
					'employee_id',
					'basic_earnings',
					'gross_earnings',
					'net_pay',
					'total_deductions',
					'employer_cost',
					'breakdown'
				],
				limit: 100
			},
			adhoc_catalog_entry: {
				where: { payroll_run_id: { is_null: false } },
				fields: ['id'],
				limit: 100
			}
		});
		return {
			payslips: payslip.rows
				.map(({ id: _, ...row }) => row)
				.toSorted((a, b) => a.employee_id.localeCompare(b.employee_id)),
			bonuses: adhoc_catalog_entry.rows.length
		};
	}).pipe(Effect.provide(workspace({ seed: company(16, days).seed, now: NOW })));

describe('a first run over years of roster history', () => {
	// 16 people × 700 days before the period: past one read's 10,000 rows
	it.live('reads its own period and pays what the period-only roster pays', () =>
		Effect.gen(function* () {
			const whole = yield* paid(HISTORY);
			assert.equal(whole.payslips.length, 16);
			assert.equal(whole.bonuses, 16, 'every old bonus is paid by this run');
			assert.deepEqual(whole, yield* paid(MONTH));
		})
	);

	it.live('an old entry no paid period holds reads no roster day before the period', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const stored = storedReader(t);
			const known = yield* storedQuery(t, {
				pay_group: { where: { entity_id: { eq: ENTITY } }, limit: 10 },
				entity: { where: { id: { eq: ENTITY } }, limit: 10 }
			});
			const row: JsonObject = {
				entity_id: ENTITY,
				pay_group_id: PAY_GROUP,
				period: PERIOD,
				kind: 'ON_CYCLE',
				pay_date: '2026-12-25',
				salary_coverage: { from: '2026-12-01', to: '2026-12-31' }
			};
			const frame = { attendance: { from: '2026-12-01', to: '2026-12-31' } };
			const data = yield* loadRun(stored, row, frame, 'ZZ');
			const rosterReads: JsonObject[] = [];
			yield* amendedRun(
				(request) => {
					const read = jsonObject(request);
					if ('roster_entry' in read) rosterReads.push(objectValue(read.roster_entry));
					return stored(request);
				},
				{ id: uuid(777), row, frame, data },
				{
					runs: [],
					groups: known.pay_group.rows.map((group) => jsonObject(group)),
					amendments: [],
					entities: known.entity.rows.map((entity) => jsonObject(entity)),
					recovered: new Set()
				}
			);
			const days = rosterReads.flatMap(dayTests);
			assert.ok(days.length > 0, 'the old entries make their people candidates');
			for (const test of days) assert.ok(String(test.gte) >= '2026-12-01', JSON.stringify(test));
		}).pipe(Effect.provide(workspace({ seed: company(16, HISTORY).seed, now: NOW })))
	);
});

describe('roster reads past one page', () => {
	it.live("a run reads every roster day of a large workforce's month", () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const data = yield* loadRun(
				storedReader(t),
				{
					entity_id: ENTITY,
					pay_group_id: PAY_GROUP,
					salary_coverage: { from: '2026-12-01', to: '2026-12-31' },
					pay_date: '2026-12-25'
				},
				{ attendance: { from: '2026-12-01', to: '2026-12-31' } },
				'ZZ'
			);
			assert.equal(data.roster_entry?.length, 350 * MONTH.length);
		}).pipe(Effect.provide(workspace({ seed: company(350, MONTH).seed, now: NOW })))
	);

	it.live('the periods worked out again read every roster day of them', () => {
		const { people, seed } = company(16, HISTORY);
		const window = { from: '2025-01-01', to: '2026-12-01' };
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const span = yield* loadSpan(
				storedReader(t),
				people,
				[{ people, window, runs: [] }],
				[{ people, from: window.to, since: '2026-12-25' }],
				{}
			);
			assert.equal(span.roster_entry?.length, 16 * dates(window.from, window.to).length);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});
});
