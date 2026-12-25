// What closing marks with a run is what the run's payslips paid, no more and no less, wherever an entry is dated: before
// its person started, between two stints, after they left, in a month closed long ago. The payslip is the oracle: the
// amounts of a person's entries on one catalogue row are powers of two, so what a payslip pays on the row says which.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { ActRefused } from '@norbital-ai/fuselage/errors';
import { JobResult, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import { current, syncAll, workspace } from '../kit.ts';
import { A, B, SISTER_GROUP, WORKER, entry, hire, id, law, put, stint } from '../leaks/kit.ts';
import { dice } from '../lives/life.ts';
import {
	COMPANY,
	addDays,
	companyOf,
	people,
	rangeOf,
	real,
	text,
	world,
	type World
} from '../lives/world.ts';
import { closed, pay, run, settled } from '../pay_kit.ts';

const LOAN = 'LOAN_RECOVERY_FESTIVE_ADVANCE';
/** The lives' world, with an ad hoc row and a claim row that ask nothing of the person or the day. */
const company = () => {
	const life = world(real);
	const pays = { lookup: {}, conversion: 'return ctx.entry.quantity;', description: 'As entered.' };
	law(life, {
		adhoc_catalog: {
			INCENTIVE: {
				...pays,
				subtotal: 'ADDITIONAL_WAGES',
				direction: 'ADD',
				party: 'EMPLOYEE',
				off_cycle_eligible: true
			}
		},
		claim_catalog: { TRAVEL: { ...pays, subtotal: 'NET' } }
	});
	return life;
};
/** A loan of a stint with an instalment on each of these days. */
const lent = (life: World, employment: string, on: readonly (readonly [string, number])[]) => {
	const loan = id();
	const of = { employment_id: employment };
	const days = on.map(([day]) => day).toSorted();
	put(life, 'loan_catalog_entry', {
		id: loan,
		...of,
		catalog_code: LOAN,
		quantity: on.reduce((sum, [, amount]) => sum + amount, 0),
		repayment_period: { from: days[0] ?? '', to: days.at(-1) ?? '' }
	});
	for (const [paid_on, amount] of on)
		put(life, 'loan_catalog_entry_repayment', { id: id(), ...of, loan_id: loan, paid_on, amount });
};
const groupOf = (life: World, employment: string) =>
	text(life.rows.contract_terms?.find((row) => row.employment_id === employment)?.pay_group_id);
/** A no-pay day of a stint. */
const unpaid = (life: World, employment: string, day: string) => {
	const own = id();
	put(life, 'leave_catalog_entry', {
		id: own,
		employment_id: employment,
		catalog_code: 'NPL',
		encashment: false
	});
	for (const part of ['AM', 'PM'])
		put(life, 'leave_catalog_entry_day', {
			id: id(),
			leave_entry_id: own,
			incurred_on: day,
			part
		});
};
const opened = (life: World, now: string) =>
	workspace({
		seed: Object.fromEntries(
			Object.entries(life.rows).map(([model, rows]) => [
				model,
				rows.map((row) =>
					Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null))
				)
			])
		),
		now
	});

const all = { name: 'row', limit: 10_000 } as const;
/** Every entry with the run it names, and the run whose payslip paid it, as the payslip's own lines say. */
const read = (t: Kit) =>
	Effect.gen(function* () {
		const got = yield* Effect.all(
			{
				payroll_run: t.stored_query.payroll_run(all),
				payslip: t.stored_query.payslip(all),
				employment: t.stored_query.employment(all),
				adhoc_catalog_entry: t.stored_query.adhoc_catalog_entry(all),
				claim_catalog_entry: t.stored_query.claim_catalog_entry(all),
				leave_catalog_entry: t.stored_query.leave_catalog_entry(all),
				loan_catalog_entry_repayment: t.stored_query.loan_catalog_entry_repayment(all)
			},
			{ concurrency: 'unbounded' }
		);
		const personOf = new Map(got.employment.rows.map((row) => [row.id, row.employee_id]));
		const entries = [
			...got.adhoc_catalog_entry.rows.map((row) => ({
				...row,
				amount: Number(row.quantity),
				on: row.incurred_on
			})),
			...got.claim_catalog_entry.rows.map((row) => ({
				...row,
				amount: Number(row.quantity),
				on: row.incurred_on
			})),
			...got.loan_catalog_entry_repayment.rows.map((row) => ({
				...row,
				catalog_code: LOAN,
				amount: Number(row.amount),
				on: String(row.paid_on)
			})),
			// a person has one no-pay day at most: a payslip that takes one off took that one
			...got.leave_catalog_entry.rows.map((row) => ({ ...row, amount: 0, on: 'no-pay day' }))
		];
		const closedRuns = new Set(
			got.payroll_run.rows.filter((row) => row.state === 'CLOSED').map((row) => row.id)
		);
		const slips = got.payslip.rows.filter((slip) => closedRuns.has(slip.payroll_run_id));
		return entries.map(({ id: own, employment_id, catalog_code, amount, on, payroll_run_id }) => {
			const paid = slips
				.filter((slip) => slip.employee_id === personOf.get(employment_id))
				.filter((slip) => {
					const lines = Schema.decodeUnknownSync(PayslipBreakdown)(slip.breakdown).lines.filter(
						(line) => line.code === catalog_code
					);
					const total = lines.reduce((sum, line) => sum + line.amount, 0);
					return amount === 0 ? total > 0 : Math.floor(total / amount) % 2 === 1;
				})
				.map((slip) => slip.payroll_run_id);
			return { id: own, what: `${catalog_code} ${amount} of ${on}`, shown: payroll_run_id, paid };
		});
	});
type Read = Effect.Success<ReturnType<typeof read>>;
/** Each entry names the run that paid it, once, and one that none paid names none. */
const asPaid = (entries: Read, note = '') => {
	assert.deepEqual(
		entries.filter(({ paid }) => paid.length > 1),
		[],
		`${note} paid twice`
	);
	assert.deepEqual(
		entries.map(({ what, shown }) => [what, shown ?? null]),
		entries.map(({ what, paid }) => [what, paid[0] ?? null]),
		note
	);
};
const paidOf = (entries: Read) =>
	entries.flatMap(({ what, paid }) => (paid.length === 0 ? [] : [what])).toSorted();

describe('an entry its run paid is shown as paid by it', () => {
	it.live('dated before its stint starts', () => {
		const life = company();
		const own = hire(life, WORKER, { from: '2026-07-07' });
		entry(life, 'adhoc_catalog_entry', own, 'INCENTIVE', 64, '2026-07-01');
		entry(life, 'claim_catalog_entry', own, 'TRAVEL', 32, '2026-06-15');
		lent(life, own, [['2026-07-01', 8]]);
		lent(life, own, [['2026-07-01', 16]]);
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-07', A);
			const entries = yield* read(t);
			assert.equal(paidOf(entries).length, 4);
			asPaid(entries);
		}).pipe(Effect.provide(opened(life, '2026-07-28T02:00:00.000Z')));
	});

	it.live('dated in a gap between two stints', () => {
		const life = company();
		const first = hire(life, WORKER, { to: '2026-07-08' });
		const second = stint(life, WORKER, { from: '2026-07-20' });
		entry(life, 'adhoc_catalog_entry', first, 'INCENTIVE', 1, '2026-07-14');
		entry(life, 'claim_catalog_entry', second, 'TRAVEL', 2, '2026-07-15');
		lent(life, second, [['2026-07-16', 4]]);
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-07', A);
			const entries = yield* read(t);
			assert.equal(paidOf(entries).length, 3);
			asPaid(entries);
		}).pipe(Effect.provide(opened(life, '2026-07-28T02:00:00.000Z')));
	});

	it.live('dated after the last day of someone who left', () => {
		const life = company();
		const own = hire(life, WORKER, { to: '2026-07-08' });
		entry(life, 'adhoc_catalog_entry', own, 'INCENTIVE', 1, '2026-07-14');
		// a bonus is for those employed on its day: neither paid nor shown as paid
		entry(life, 'adhoc_catalog_entry', own, 'BONUS', 2, '2026-07-14');
		// nobody is paid in August
		entry(life, 'adhoc_catalog_entry', own, 'INCENTIVE', 4, '2026-08-03');
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-07', A);
			yield* pay(t, '2026-08', A);
			const entries = yield* read(t);
			assert.deepEqual(paidOf(entries), ['INCENTIVE 1 of 2026-07-14']);
			asPaid(entries);
		}).pipe(Effect.provide(opened(life, '2026-07-28T02:00:00.000Z')));
	});

	it.live('though HR had named it for an off-cycle run that is still a draft', () => {
		const life = company();
		const own = hire(life);
		const named = idOf(
			'adhoc_catalog_entry',
			entry(life, 'adhoc_catalog_entry', own, 'INCENTIVE', 1, '2026-07-14')
		);
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* syncAll(t);
			yield* admin.create.payroll_run([
				{
					entity_id: idOf('entity', COMPANY),
					pay_group_id: idOf('pay_group', A),
					period: '2026-07',
					kind: 'OFF_CYCLE',
					adhoc: [yield* current(t.stored_query.adhoc_catalog_entry, named)]
				}
			]);
			yield* settled(t);
			yield* pay(t, '2026-07', A);
			const entries = yield* read(t);
			assert.equal(paidOf(entries).length, 1);
			asPaid(entries);
		}).pipe(Effect.provide(opened(life, '2026-07-28T02:00:00.000Z')));
	});
	it.live('not closed as worked out before payslips named what they pay', () => {
		const life = company();
		entry(life, 'adhoc_catalog_entry', hire(life), 'INCENTIVE', 1, '2026-07-14');
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const draft = yield* run(t, '2026-07', A);
			yield* t.db.write({
				text: `UPDATE payslip SET breakdown = breakdown - 'entries'`,
				params: []
			});
			const error = yield* Effect.flip(closed(t, draft));
			assert.ok(error instanceof ActRefused);
			assert.equal(error.key, 'errors.payroll_run_worked_out_again');
			yield* (yield* t.as(t.admin)).run('payroll_calculation', { again: draft.id }, JobResult);
			yield* closed(t, draft);
			const entries = yield* read(t);
			assert.equal(paidOf(entries).length, 1);
			asPaid(entries);
		}).pipe(Effect.provide(opened(life, '2026-07-28T02:00:00.000Z')));
	});
});

/** Eight people who come and go between three pay groups of two companies, their entries dated on any day. */
const generated = (seed: number) => {
	const die = dice(seed);
	const life = company();
	const GROUPS = [A, B, SISTER_GROUP];
	const PERIODS = ['2026-01', '2026-02'];
	const who = people(8);
	const next = new Map<string, number>();
	/** The next power of two of a person on a catalogue row. */
	const amount = (person: string, code: string) => {
		const at = `${person}/${code}`;
		const value = next.get(at) ?? 1;
		next.set(at, value * 2);
		return value;
	};
	const day = () => addDays('2025-12-10', die.int(0, 90));
	const stintsOf = (person: string) =>
		(life.rows.employment ?? []).filter((row) => row.employee_id === person);
	for (const person of who) {
		let from = die.chance(0.4) ? '2025-01-01' : addDays('2025-12-05', die.int(0, 80));
		const leaves = () => (die.chance(0.6) ? addDays(from, die.int(3, 60)) : null);
		const late = (to: string | null) => (to !== null && to < '2026-01-03' ? '2026-01-20' : to);
		let to = late(leaves());
		hire(life, person, { from, to, group: die.pick(GROUPS) ?? A });
		while (to !== null && die.chance(0.7)) {
			from = addDays(to, die.pick([1, 4, 12, 40]) ?? 1);
			to = leaves();
			stint(life, person, { from, to, group: die.pick(GROUPS) ?? A });
		}
		const one = () => text(die.pick(stintsOf(person))?.id);
		for (let n = 0; n < 5; n++) {
			for (const [model, code] of [
				['adhoc_catalog_entry', 'INCENTIVE'],
				['claim_catalog_entry', 'TRAVEL']
			] as const)
				entry(life, model, one(), code, amount(person, code), day());
			if (n % 2 === 0)
				lent(life, one(), [
					[day(), amount(person, LOAN)],
					[day(), amount(person, LOAN)]
				]);
		}
		const own = die.pick(stintsOf(person));
		if (own !== undefined) {
			const range = rangeOf(own);
			const held = addDays(range.from < '2026-01-01' ? '2026-01-01' : range.from, 1);
			const on = [0, 1, 2]
				.map((after) => addDays(held, after))
				.find((one) => ![0, 6].includes(new Date(`${one}T00:00:00Z`).getUTCDay()));
			if (on !== undefined && (range.to === null || on <= range.to)) unpaid(life, text(own.id), on);
		}
	}
	return Effect.gen(function* () {
		const t = yield* TestWorkspace;
		const admin = yield* t.as(t.admin);
		yield* syncAll(t);
		for (const period of PERIODS)
			for (const group of GROUPS) {
				yield* pay(t, period, group, companyOf(group));
				asPaid(yield* read(t), `HR_SEED=${seed}, after ${period} of ${GROUPS.indexOf(group)}`);
				// keyed late, a closed month's too: the workspace takes one only on a day of its stint
				const person = die.pick(who) ?? WORKER;
				const own = die.pick(stintsOf(person));
				assert.ok(own !== undefined);
				const range = rangeOf(own);
				const on = [day(), range.from].toSorted().at(-1) ?? '';
				const set = {
					employment_id: idOf('employment', text(own.id)),
					incurred_on: PlainDate.unsafe(range.to !== null && range.to < on ? range.to : on)
				};
				yield* admin.transaction([
					admin.create.adhoc_catalog_entry([
						{
							...set,
							catalog_code: 'INCENTIVE',
							description: 'Late',
							quantity: String(amount(person, 'INCENTIVE'))
						}
					]),
					admin.create.claim_catalog_entry([
						{ ...set, catalog_code: 'TRAVEL', quantity: String(amount(person, 'TRAVEL')) }
					])
				]);
			}
		assert.ok(paidOf(yield* read(t)).length > who.length);
	}).pipe(Effect.provide(opened(life, '2026-01-28T02:00:00.000Z')), Effect.scoped);
};
const from = Number(process.env.HR_SEED ?? Math.floor(Math.random() * 1e9));
it.live(`after any close, every entry names the run that paid it and no other does (${from})`, () =>
	generated(from)
);
