// What a closed month still owes, whatever its payslip holds: the next run carries, line by line, what takes the lines
// paid to the lines the month comes to now, tagged with the month, once. The payslips closed here hold any lines at all,
// so nothing hangs on how they came to be paid.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Arbitrary, Schema } from 'effect';
import { lawsOf } from '../../src/data/model/jurisdiction/service/law.ts';
import { RECOVERY } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { ALWAYS } from '../../src/lib/dated.ts';
import { jsonObject, monthEndOf, type JsonObject } from '../../src/lib/foundation.ts';
import { EMPLOYMENT, ENTITY, PAY_GROUP, pack, packTerms, uuid } from '../kit.ts';
import { real } from '../lives/world.ts';

const RUNS = { arbitrary: { runs: 100 } };
const between = (minimum: number, maximum: number) =>
	Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
const MONTH = '2026-01';
const LATER = ['2026-02', '2026-03', '2026-04', '2026-05'];
const SALARY = 3000;
type Lines = readonly JsonObject[];
/** A payslip's lines: a code, its party, an earlier period's back pay or none, and an amount in cents either way. */
const lines = Arbitrary.array(
	Arbitrary.map(
		Arbitrary.all({
			code: Arbitrary.schema(Schema.Literals(['BASIC', 'NPL', 'SUA', 'FUND', 'BONUS'])),
			party: Arbitrary.schema(Schema.Literals(['EMPLOYEE', 'EMPLOYER'])),
			back_pay_period: Arbitrary.schema(Schema.Literals(['', '2025-11', '2025-12'])),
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
const owed = (rows: Lines) => {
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

const SEED = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(SALARY), {}, [], []);
const laws = lawsOf(SEED);
const runOf = (period: string, state: 'DRAFT' | 'CLOSED'): JsonObject => ({
	id: period,
	entity_id: ENTITY,
	pay_group_id: PAY_GROUP,
	period,
	kind: 'ON_CYCLE',
	salary_coverage: { from: `${period}-01`, to: monthEndOf(period) },
	pay_date: `${period}-25`,
	state,
	run_number: Number(period.slice(5))
});
/** Rows as stored where nobody gave them a first day. */
const always = (rows: readonly JsonObject[] = []) =>
	rows.map((row) => ({ ...row, true_as_of: ALWAYS }));
/** The lines the person's payslip holds in a draft, on this salary, with these months closed on these lines. */
const drafted = (period: string, closed: ReadonlyMap<string, Lines>, salary = SALARY): Lines => {
	const draft = runOf(period, 'DRAFT');
	const people = {
		...SEED,
		employee_profile: (SEED.employee_profile ?? []).map((row) => ({
			...row,
			employment: (SEED.employment ?? []).map((stint) => ({
				...stint,
				entity_id: { id: ENTITY, settings_code: 'ZZ' }
			}))
		})),
		contract_terms: (SEED.contract_terms ?? []).map((row) => ({
			...row,
			rate: { amount: salary, unit: 'MONTHLY' }
		})),
		payslip: [...closed].map(([month, paid]) => ({
			id: `${month}/slip`,
			payroll_run_id: month,
			employee_id: uuid(4),
			employment_id: EMPLOYMENT,
			entity_id: ENTITY,
			breakdown: { checkpoints: [], lines: paid, statutory: [] }
		}))
	};
	const companies = {
		law: (day: string) => laws('ZZ', day),
		data: {
			...SEED,
			entity: always(SEED.entity),
			pay_group: always(SEED.pay_group),
			payroll_run: [...[...closed.keys()].map((month) => runOf(month, 'CLOSED')), draft]
		}
	};
	const [slip] = real(companies, people, draft);
	assert.ok(slip !== undefined, `the ${period} payslip`);
	return slip.breakdown.lines.map((line) => jsonObject(line));
};
const forMonth = (rows: Lines, month: string) => rows.filter((row) => row.period === month);
/** What the month comes to on the salary the records hold. */
const due = drafted(MONTH, new Map());

describe('a closed month worked out again, whatever was paid for it', () => {
	it.prop(
		'carries what takes the paid lines to the due ones, each line tagged with the month and never negative',
		{ paid: lines },
		({ paid }) => {
			const carried = forMonth(drafted('2026-02', new Map([[MONTH, paid]])), MONTH);
			assert.deepEqual(owed([...paid, ...carried]), owed(due));
			for (const line of carried)
				assert.ok(Number(line.amount) > 0, `${String(line.code)} ${String(line.amount)}`);
		},
		RUNS
	);
	it.prop(
		'carries nothing more once the run that carried it is closed',
		{ paid: lines },
		({ paid }) => {
			const next = drafted('2026-02', new Map([[MONTH, paid]]));
			const after = drafted(
				'2026-03',
				new Map<string, Lines>([
					[MONTH, paid],
					['2026-02', next]
				])
			);
			assert.deepEqual(forMonth(after, MONTH), []);
		},
		RUNS
	);
	it('carries nothing at all where nothing changed', () => {
		assert.deepEqual(forMonth(drafted('2026-02', new Map([[MONTH, due]])), MONTH), []);
	});
	it.prop(
		'pays in the end what the records say now, whatever salary HR keyed run after run',
		{
			first: lines,
			salaries: Arbitrary.array(between(2000, 6000), { minLength: 1, maxLength: LATER.length })
		},
		({ first, salaries }) => {
			const closed = new Map<string, Lines>([[MONTH, first]]);
			for (const [index, salary] of salaries.entries()) {
				const month = LATER[index] ?? '';
				closed.set(month, drafted(month, closed, salary));
			}
			// what a run could not take back is carried until it is, and pays for no month
			const paid = [...closed].flatMap(([month, rows]) =>
				rows
					.filter((row) => row.code !== RECOVERY)
					.map((row) => ({ ...row, period: row.period ?? month }))
			);
			for (const month of closed.keys())
				assert.deepEqual(
					owed(forMonth(paid, month)),
					owed(drafted(month, new Map(), salaries.at(-1))),
					month
				);
		},
		RUNS
	);
});
