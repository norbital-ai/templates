// A loan's schedule rebuilt around what runs sealed, for any principal, period and sealed instalments: the sealed rows
// stand as they were, every open row is replaced, the schedule repays the principal to the cent at most one instalment a
// month inside the period, the instalments differ by a cent at most, and building it again changes nothing. The fast
// breadth the loan chaos through the engine (`tests/runs/round3_adversarial_intersections_fuzz.test.ts`) leaves to it.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Arbitrary, DateTime, Schema } from 'effect';
import {
	buildLoanSchedule,
	loanScheduleProblems,
	type LoanScheduleRepayment
} from '../../src/data/model/entry/loan_catalog_entry/service/loan_schedule.ts';

const RUNS = { arbitrary: { runs: 500 } };
const between = (minimum: number, maximum: number) =>
	Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
const monthAfter = (first: string, months: number) =>
	DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(first), { months }));
const cents = (rows: readonly LoanScheduleRepayment[]) =>
	rows.reduce((total, row) => total + Math.round(row.amount * 100), 0);
/**
 * A loan and its rows: the months a run sealed, each at most a seventh of the principal, and open rows standing
 * anywhere. The principal, in cents, may hold fewer cents than the months no run sealed.
 */
const loan = Arbitrary.flatMap(between(1, 24), (months) =>
	Arbitrary.all({
		principal: between(1, 5_000_000),
		start: between(0, 36),
		months: Arbitrary.Constant(months),
		// the last month stays open: principal left over a period a run sealed whole is refused
		sealed: Arbitrary.array(
			Arbitrary.all({ month: between(0, Math.max(0, months - 2)), share: between(1, 100) }),
			{ maxLength: months > 1 ? 6 : 0 }
		),
		open: Arbitrary.array(between(0, 30), { maxLength: 6 })
	})
);
const terms = ({
	principal,
	start,
	months,
	sealed,
	open
}: {
	readonly principal: number;
	readonly start: number;
	readonly months: number;
	readonly sealed: readonly { readonly month: number; readonly share: number }[];
	readonly open: readonly number[];
}) => {
	const from = monthAfter('2026-01-01', start);
	const runs = [
		...new Map(
			sealed.map(({ month, share }) => [
				month,
				{
					id: `sealed-${month}`,
					// a seventh of the share each, so even six sealed months stay inside the principal
					amount: Math.floor((principal * share) / 100 / 7) / 100,
					paid_on: monthAfter(from, month),
					payroll_run_id: `run-${month}`
				}
			])
		).values()
	].filter((row) => row.amount > 0);
	return {
		principal: principal / 100,
		from,
		to: monthAfter(from, months - 1),
		repayments: [
			...runs,
			...open.map((month, index) => ({
				id: `open-${index}`,
				amount: 1,
				paid_on: monthAfter(from, month),
				payroll_run_id: null
			}))
		]
	};
};

describe('a loan’s schedule rebuilt around what runs sealed', () => {
	it.prop(
		'keeps every sealed row, replaces every open one, and repays the principal to the cent once a month',
		{ loan },
		({ loan }) => {
			const input = terms(loan);
			const plan = buildLoanSchedule(input);
			const sealed = input.repayments.filter((row) => row.payroll_run_id !== null);
			assert.deepEqual(
				plan.remove.toSorted(),
				input.repayments
					.filter((row) => row.payroll_run_id === null)
					.map((row) => row.id)
					.toSorted()
			);
			const schedule = [...sealed, ...plan.create];
			assert.equal(cents(schedule), Math.round(input.principal * 100));
			assert.deepEqual(loanScheduleProblems({ ...input, repayments: schedule }), []);
			const amounts = plan.create.map((row) => Math.round(row.amount * 100));
			if (amounts.length > 0)
				assert.ok(Math.max(...amounts) - Math.min(...amounts) <= 1, `${amounts}`);
		},
		RUNS
	);
	it('with fewer cents left than open months, puts a cent on each of the last months and nothing on the rest', () => {
		const input = {
			principal: 1000,
			from: '2026-01-01',
			to: '2026-05-01',
			repayments: [
				{ id: 'sealed', amount: 999.99, paid_on: '2026-01-01', payroll_run_id: 'run-1' },
				{ id: 'open', amount: 250, paid_on: '2026-02-01', payroll_run_id: null }
			]
		};
		const plan = buildLoanSchedule(input);
		assert.deepEqual(plan, {
			create: [{ amount: 0.01, paid_on: '2026-05-01', payroll_run_id: null }],
			remove: ['open']
		});
		assert.deepEqual(
			loanScheduleProblems({
				...input,
				repayments: [...input.repayments.slice(0, 1), ...plan.create]
			}),
			[]
		);
	});
	it.prop(
		'built again on what it made, makes the same instalments',
		{ loan },
		({ loan }) => {
			const input = terms(loan);
			const first = buildLoanSchedule(input);
			const sealed = input.repayments.filter((row) => row.payroll_run_id !== null);
			const again = buildLoanSchedule({
				...input,
				repayments: [
					...sealed,
					...first.create.map((row, index) => ({ ...row, id: `made-${index}` }))
				]
			});
			assert.deepEqual(again.create, first.create);
		},
		RUNS
	);
});
