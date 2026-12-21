// Random sequences of the real acts an HR user and an employee can take, on one small workspace a seed, with the acts
// that try to break it mixed in: the same act twice in a row, an exit raised, moved and cancelled, a run made and
// deleted, dated changes to the person's terms and parameters, the company and the law filed, edited and taken off,
// and direct writes to the ledger, the balance and a payslip by HR, the employee and an administrator. After
// every step: no queued work failed, a refused act wrote nothing, the integrity check has no
// hard finding, the balance is what an independent sum of the ledger says, and the payslips hold (a paid one never
// changes, each belongs to a run, each seal names a run, what a sealed entry pays is on payslips once) and so do the
// dated rows (one a day for a person or a company, none before its stint, each on a first of a month or the first day). A refusal is an
// expected answer; anything else an act fails with is not. The ledger and a payslip declare no update or delete, so
// those acts do not exist to try. Every act is taken once, in a seeded order, before the sequence draws freely.
// Replay one sequence with HR_SEED=<n>, soak with HR_STEPS=<n>.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, type Caller, type Kit } from '@norbital-ai/fuselage-cli/test';
import { DateTime, Effect, Schema } from 'effect';
import { verify } from '../integrity_oracle.ts';
import { stableJson } from '../../src/lib/foundation.ts';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	ENTITY,
	accountsIn,
	flat,
	leaveCreate,
	ledgerRows,
	pack,
	projection,
	syncAll,
	uuid,
	wholeDays,
	workspace,
	query,
	storedQuery,
	current,
	storedReader,
	packTerms
} from '../kit.ts';

const SEEDS = process.env['HR_SEED'] === undefined ? [11] : [Number(process.env['HR_SEED'])];
const STEPS = Number(process.env['HR_STEPS'] ?? 44);
// between two changes of the law the template holds (8 July to 31 December 2026): the clock stays inside it
const START = '2026-08-05T02:00:00.000Z';
const LAST_MONTH = '2026-11';
const EMPLOYMENT = idOf('employment', uuid(6));
const BALANCE = idOf('employee_balance', uuid(5));
const base = pack('MY', 'Asia/Kuala_Lumpur', packTerms(3120, 'MANUAL_LABOUR'), {}, [], []);
const seed = {
	...base,
	sys_user: [
		...(base.sys_user ?? []),
		// an HR manager may decide any step of a held request
		{ id: uuid(42), name: 'Chief', email: 'chief@example.test', kind: 'staff', team: 'hr_manager' }
	]
};

/** mulberry32: a few lines, the same sequence for a seed everywhere. Its state can be put back, to draw the same again. */
const random = (seed: number) => {
	const dice = {
		state: seed,
		next: () => {
			dice.state = (dice.state + 0x6d2b79f5) | 0;
			let mixed = Math.imul(dice.state ^ (dice.state >>> 15), 1 | dice.state);
			mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
			return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
		}
	};
	return dice;
};
type World = {
	readonly t: Kit;
	readonly next: () => number;
	readonly admin: Caller;
	readonly hr: Caller;
	readonly me: Caller;
	readonly chief: Caller;
	readonly requests: string[];
	/** Each payslip of a paid run as it stood when first seen paid. */
	readonly paid: Map<string, string>;
	readonly log: string[];
};
const pick = <T>(w: World, items: readonly T[]) => items[Math.floor(w.next() * items.length)];
const today = (w: World) => w.t.clock.now().slice(0, 10);
/** A day of this month or the one before. */
const day = (w: World) => {
	const month = DateTime.formatIsoDate(
		DateTime.add(DateTime.makeUnsafe(today(w)), { months: w.next() < 0.5 ? 0 : -1 })
	).slice(0, 7);
	return `${month}-${String(1 + Math.floor(w.next() * 28)).padStart(2, '0')}`;
};
const note = (w: World, text: string) => Effect.sync(() => void w.log.push(text));
/** A held request is remembered, for a later step to decide. */
const asked = (w: World, done: { readonly kind: string; readonly request_id?: string }) => {
	if (done.kind === 'pending_approval' && done.request_id !== undefined)
		w.requests.push(done.request_id);
};
const stored = (w: World) =>
	storedQuery(w.t, {
		leave_catalog_entry: { limit: 1000 },
		leave_catalog_entry_day: { limit: 10000 },
		claim_catalog_entry: { limit: 1000 },
		adhoc_catalog_entry: { limit: 1000 },
		payroll_run: { limit: 1000 },
		payslip: { limit: 1000 }
	});
/** The dated rows: the person's, the company's and the law's. */
const dated = (w: World) =>
	storedQuery(w.t, {
		employment: { where: { id: { eq: EMPLOYMENT } }, limit: 1 },
		contract_terms: { where: { employment_id: { eq: EMPLOYMENT } }, limit: 1000 },
		statutory_parameters: { where: { employment_id: { eq: EMPLOYMENT } }, limit: 1000 },
		entity_change: { where: { entity_id: { eq: ENTITY } }, limit: 1000 },
		jurisdiction_change: { where: { jurisdiction_code: { eq: 'MY' } }, limit: 1000 }
	});
/** The first of last month, this one or the next. */
const firstOf = (w: World) =>
	`${DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(today(w)), { months: Math.floor(w.next() * 3) - 1 })).slice(0, 7)}-01`;
/** A raise or new hours from a first of a month; where terms stand there already, they are edited. */
const terms = (
	w: World,
	set: {
		readonly rate?: { readonly amount: number; readonly unit: 'MONTHLY' };
		readonly normal_hours_per_day?: number;
	}
) =>
	Effect.gen(function* () {
		const { by, name } = anyone(w);
		const from = firstOf(w);
		const held = (yield* dated(w)).contract_terms.rows.find((row) => row.effective_from === from);
		yield* note(w, `terms ${from} ${JSON.stringify(set)} by ${name}`);
		yield* held === undefined
			? by.act({
					'contract_terms.create': [
						{ employment_id: EMPLOYMENT, effective_from: PlainDate.unsafe(from), ...set }
					]
				})
			: by.act({ 'contract_terms.update': [{ target: held, set }] });
	});
/** A marital status from a first of a month, filed or edited the same way. */
const parameters = (w: World) =>
	Effect.gen(function* () {
		const { by, name } = anyone(w);
		const from = firstOf(w);
		const status = pick(w, ['SINGLE', 'MARRIED'] as const) ?? 'SINGLE';
		const set = { parameters: { marital_status: status } };
		const held = (yield* dated(w)).statutory_parameters.rows.find(
			(row) => row.effective_from === from
		);
		yield* note(w, `parameters ${from} ${status} by ${name}`);
		yield* held === undefined
			? by.act({
					'statutory_parameters.create': [
						{ employment_id: EMPLOYMENT, effective_from: PlainDate.unsafe(from), ...set }
					]
				})
			: by.act({ 'statutory_parameters.update': [{ target: held, set }] });
	});
/** The dated rows hold: one a day in a family, and a person's on a first of a month or the first day, never before it. */
const datedHold = (w: World) =>
	Effect.gen(function* () {
		const rows = yield* dated(w);
		const from = rows.employment.rows[0]?.effective_range.from;
		assert.ok(from !== undefined, 'the stint is gone');
		// the law may change twice on one day (they apply in the order filed); nothing else may
		for (const family of ['contract_terms', 'statutory_parameters', 'entity_change'] as const) {
			const days = rows[family].rows.map((row) => row.effective_from);
			assert.equal(new Set(days).size, days.length, `${family} holds two rows on one day`);
		}
		for (const family of ['contract_terms', 'statutory_parameters'] as const) {
			const days = rows[family].rows.map((row) => row.effective_from);
			for (const on of days)
				assert.ok(on === from || (on > from && on.endsWith('-01')), `${family} row on ${on}`);
		}
	});
const leaveOn = (w: World, by: Caller, code: string) =>
	Effect.gen(function* () {
		const date = day(w);
		yield* note(w, `leave ${code} ${date}`);
		asked(
			w,
			yield* by.act({
				'leave_catalog_entry.create': [
					leaveCreate({
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code: code,
						days: wholeDays(date)
					})
				]
			})
		);
	});
const entryOf = (w: World, quantity: number) => ({
	entity_id: ENTITY,
	employment_id: EMPLOYMENT,
	quantity: String(quantity),
	incurred_on: PlainDate.unsafe(day(w))
});
const amount = (w: World) => pick(w, [10, 50, 200, 600, 1500]) ?? 10;
const manual = (w: World, sign: 1 | -1) =>
	Effect.gen(function* () {
		const days = pick(w, [0.5, 1, 2, 5, 40]) ?? 1;
		yield* note(w, `manual ${sign * days}`);
		yield* w.hr.act({
			'ledger_entry.create': [
				{
					balance_id: BALANCE,
					operation: sign < 0 ? 'DEDUCT' : 'ADD',
					account: 'leave',
					code: 'ANNUAL_LEAVE',
					measure: 'entitled',
					amount: String(days),
					unit: 'DAY',
					effective_on: PlainDate.unsafe(today(w)),
					note: 'keyed by hand'
				}
			]
		});
	});

/** The last day goes on the stint, moves, or comes off. */
const exit = (w: World, to: string | null) =>
	Effect.gen(function* () {
		yield* note(w, to === null ? 'exit cancelled' : `exit ${to}`);
		yield* w.admin.act({
			'employment.update': [
				{
					target: yield* current(w.t, 'employment', EMPLOYMENT),
					set: {
						effective_range: {
							from: PlainDate.make('2025-01-01'),
							to: to === null ? null : PlainDate.unsafe(to)
						},
						reason: to === null ? 'Termination withdrawn' : 'Resignation'
					}
				}
			]
		});
	});
/** Whoever tries: an HR controller, the employee, an administrator. */
const anyone = (w: World) => {
	const who = Math.floor(w.next() * 3);
	return (
		[
			{ by: w.hr, name: 'hr' },
			{ by: w.me, name: 'employee' },
			{ by: w.admin, name: 'admin' }
		][who] ?? { by: w.hr, name: 'hr' }
	);
};
const failures = (w: World) => w.t.run_due().pipe(Effect.map(({ failed }) => failed));
/** What every key of the ledger holds and what every entry is sealed by: what a deleted run must give back exactly. */
const standing = (w: World) =>
	Effect.all([projection(w.t), stored(w)]).pipe(
		Effect.map(([ledger, rows]) => ({
			ledger,
			seals: [
				...rows.leave_catalog_entry.rows,
				...rows.leave_catalog_entry_day.rows,
				...rows.claim_catalog_entry.rows,
				...rows.adhoc_catalog_entry.rows
			]
				.map((row) => `${row.id} ${row.payroll_run_id ?? '-'}`)
				.toSorted()
		}))
	);
const signed = (direction: string, amount: number) => (direction === 'DEDUCT' ? -amount : amount);
/** The payslip invariants, read from outside the run. */
const payslipsHold = (w: World) =>
	Effect.gen(function* () {
		const rows = yield* stored(w);
		const runs = new Map(rows.payroll_run.rows.map((run) => [run.id, run]));
		const slips = new Map(rows.payslip.rows.map((slip) => [String(slip.id), slip]));
		let bonusPaid = 0;
		for (const slip of rows.payslip.rows) {
			const run = runs.get(slip.payroll_run_id);
			assert.ok(run !== undefined, `payslip ${slip.id} belongs to no run`);
			const lines = Schema.decodeUnknownSync(PayslipBreakdown)(slip.breakdown).lines;
			for (const line of lines)
				if (line.source === 'adhoc_catalog_entry' && line.code === 'BONUS')
					bonusPaid += signed(line.direction, line.amount);
			if (run.state !== 'PAID') continue;
			const print = `${Number(slip.net_pay)} ${stableJson(slip.breakdown)}`;
			const first = w.paid.get(String(slip.id));
			if (first === undefined) w.paid.set(String(slip.id), print);
			else assert.equal(print, first, `paid payslip ${slip.id} changed`);
		}
		for (const id of w.paid.keys()) assert.ok(slips.has(id), `paid payslip ${id} is gone`);
		for (const entry of [
			...rows.leave_catalog_entry.rows,
			...rows.leave_catalog_entry_day.rows,
			...rows.claim_catalog_entry.rows,
			...rows.adhoc_catalog_entry.rows
		])
			assert.ok(
				entry.payroll_run_id == null || runs.has(entry.payroll_run_id),
				`${entry.id} is sealed by a run that is gone`
			);
		// a bonus pays its quantity: what the sealed ones come to is on payslips exactly once, the difference a later
		// payslip carries for a paid period included. A paid period still waiting to be worked out again is not there yet
		const { pay_amendment } = yield* storedQuery(w.t, {
			pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 1 }
		});
		if (pay_amendment.rows.length > 0) return;
		const bonusSealed = rows.adhoc_catalog_entry.rows
			.filter((entry) => entry.payroll_run_id != null)
			.reduce((total, entry) => total + Number(entry.quantity), 0);
		assert.equal(Math.round(bonusPaid * 100), Math.round(bonusSealed * 100), 'bonus paid ≠ sealed');
	});

const ACTIONS: readonly ((w: World) => Effect.Effect<void, unknown>)[] = [
	(w) => leaveOn(w, w.admin, 'ANNUAL_LEAVE'),
	(w) => leaveOn(w, w.admin, 'MEDICAL_LEAVE'),
	(w) => leaveOn(w, w.me, 'ANNUAL_LEAVE'),
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* stored(w)).leave_catalog_entry.rows);
			yield* note(w, `delete leave ${row?.id}`);
			if (row !== undefined)
				yield* w.admin.act({ 'leave_catalog_entry.delete': [{ target: row }] });
		}),
	(w) =>
		Effect.gen(function* () {
			const by = w.next() < 0.5 ? w.admin : w.me;
			const quantity = amount(w);
			yield* note(w, `claim ${quantity}${by === w.me ? ' asked' : ''}`);
			asked(
				w,
				yield* by.act({
					'claim_catalog_entry.create': [{ ...entryOf(w, quantity), catalog_code: 'MEDICAL_CLAIM' }]
				})
			);
		}),
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* stored(w)).claim_catalog_entry.rows);
			const quantity = amount(w);
			yield* note(w, `edit claim ${row?.id} ${quantity}`);
			if (row !== undefined)
				asked(
					w,
					yield* w.admin.act({
						'claim_catalog_entry.update': [{ target: row, set: { quantity: String(quantity) } }]
					})
				);
		}),
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* stored(w)).claim_catalog_entry.rows);
			yield* note(w, `delete claim ${row?.id}`);
			if (row !== undefined)
				yield* w.admin.act({ 'claim_catalog_entry.delete': [{ target: row }] });
		}),
	(w) =>
		Effect.gen(function* () {
			const quantity = amount(w);
			yield* note(w, `adhoc ${quantity}`);
			yield* w.admin.act({
				'adhoc_catalog_entry.create': [
					{
						...entryOf(w, quantity),
						catalog_code: 'BONUS',
						description: 'BONUS'
					}
				]
			});
		}),
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* stored(w)).adhoc_catalog_entry.rows);
			const quantity = amount(w);
			yield* note(w, `edit adhoc ${row?.id} ${quantity}`);
			if (row !== undefined)
				yield* w.admin.act({
					'adhoc_catalog_entry.update': [{ target: row, set: { quantity: String(quantity) } }]
				});
		}),
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* stored(w)).adhoc_catalog_entry.rows);
			yield* note(w, `delete adhoc ${row?.id}`);
			if (row !== undefined)
				yield* w.admin.act({ 'adhoc_catalog_entry.delete': [{ target: row }] });
		}),
	(w) => manual(w, 1),
	(w) => manual(w, -1),
	(w) =>
		Effect.gen(function* () {
			const period = DateTime.formatIsoDate(
				DateTime.add(DateTime.makeUnsafe(today(w)), { months: -Math.floor(w.next() * 3) })
			).slice(0, 7);
			yield* note(w, `run ${period}`);
			yield* w.admin.act({
				'payroll_run.create': [{ entity_id: ENTITY, period, kind: 'ON_CYCLE' }]
			});
		}),
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* stored(w)).payroll_run.rows);
			yield* note(w, `delete run ${row?.period}`);
			if (row !== undefined) yield* w.admin.act({ 'payroll_run.delete': [{ target: row }] });
		}),
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* stored(w)).payroll_run.rows);
			yield* note(w, `pay run ${row?.period}`);
			if (row !== undefined)
				yield* w.admin.act({ 'payroll_run.update': [{ target: row, set: { state: 'PAID' } }] });
		}),
	(w) =>
		Effect.gen(function* () {
			// what the system raised waits beside what a person asked: an exit's cash-out
			const waiting = yield* query(w.t, w.chief, { leave_catalog_entry: { limit: 1000 } });
			for (const row of waiting.leave_catalog_entry.rows) {
				const id = row.$approval?.request_id;
				if (id !== undefined && !w.requests.includes(id)) w.requests.push(id);
			}
			const request = pick(w, w.requests);
			const approve = w.next() < 0.7;
			yield* note(w, `${approve ? 'approve' : 'reject'} ${request}`);
			if (request !== undefined)
				yield* w.chief.approvals.decide(
					request,
					approve ? { decision: 'approve' } : { decision: 'reject', reason: 'Not agreed' }
				);
		}),
	// a request taken back: by the employee who asked, or refused for one that is not theirs
	(w) =>
		Effect.gen(function* () {
			const request = pick(w, w.requests);
			yield* note(w, `withdraw ${request}`);
			if (request !== undefined) yield* w.me.approvals.decide(request, { decision: 'withdraw' });
		}),
	(w) =>
		Effect.gen(function* () {
			const next = `${DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(today(w)), { months: 1 }))}${START.slice(10)}`;
			yield* note(w, `clock ${next.slice(0, 10)}`);
			if (next.slice(0, 7) <= LAST_MONTH) w.t.clock.set(next);
		}),
	(w) =>
		Effect.gen(function* () {
			yield* note(w, 'ledger');
			yield* w.admin.run('ledger', {}, JobResult);
		}),
	// the exit: a last day this month or next, moved by drawing again, and taken off (twice as likely, so most
	// sequences go on past one)
	(w) =>
		exit(
			w,
			`${DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(today(w)), { months: w.next() < 0.5 ? 0 : 1 })).slice(0, 7)}-${String(1 + Math.floor(w.next() * 28)).padStart(2, '0')}`
		),
	(w) => exit(w, null),
	(w) => exit(w, null),
	(w) =>
		Effect.gen(function* () {
			// the exit's follow-up runs in the stint write's own effect: settle what is due
			yield* note(w, 'exit follow-up settles');
			yield* w.t.run_due();
		}),
	// a run made and deleted gives back exactly the ledger and the seals it took
	(w) =>
		Effect.gen(function* () {
			const period = DateTime.formatIsoDate(
				DateTime.add(DateTime.makeUnsafe(today(w)), { months: -Math.floor(w.next() * 3) })
			).slice(0, 7);
			yield* note(w, `run and delete ${period}`);
			assert.deepEqual(yield* failures(w), []);
			const before = yield* standing(w);
			const had = new Set((yield* stored(w)).payroll_run.rows.map((run) => run.id));
			yield* w.admin.act({
				'payroll_run.create': [{ entity_id: ENTITY, period, kind: 'ON_CYCLE' }]
			});
			assert.deepEqual(yield* failures(w), []);
			const made = (yield* stored(w)).payroll_run.rows.find((run) => !had.has(run.id));
			if (made === undefined) return;
			yield* w.admin.act({ 'payroll_run.delete': [{ target: made }] });
			assert.deepEqual(yield* standing(w), before, 'a deleted run did not give back what it took');
		}),
	// dated changes: a raise, a status, how the company pays and what the law allows, filed, edited and taken off
	(w) => terms(w, { rate: { amount: 3120 + amount(w), unit: 'MONTHLY' } }),
	(w) => terms(w, { normal_hours_per_day: pick(w, [7, 8, 9]) ?? 8 }),
	parameters,
	// taken off again: any of them, the first day's included (a period may not be left empty)
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* dated(w)).contract_terms.rows);
			yield* note(w, `delete terms ${row?.effective_from}`);
			if (row !== undefined) yield* w.admin.act({ 'contract_terms.delete': [{ target: row }] });
		}),
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* dated(w)).statutory_parameters.rows);
			yield* note(w, `delete parameters ${row?.effective_from}`);
			if (row !== undefined)
				yield* w.admin.act({ 'statutory_parameters.delete': [{ target: row }] });
		}),
	(w) =>
		Effect.gen(function* () {
			const from = firstOf(w);
			yield* note(w, `company change ${from}`);
			yield* w.admin.act({
				'entity_change.create': [
					{
						entity_id: ENTITY,
						effective_from: PlainDate.unsafe(from),
						pay_methods: { overtime_hour_basis: 'CONTRACT_WEEKLY' }
					}
				]
			});
		}),
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* dated(w)).entity_change.rows);
			yield* note(w, `delete company change ${row?.effective_from}`);
			if (row !== undefined) yield* w.admin.act({ 'entity_change.delete': [{ target: row }] });
		}),
	(w) =>
		Effect.gen(function* () {
			const from = firstOf(w);
			const limit = amount(w);
			yield* note(w, `law change ${from} claim limit ${limit}`);
			yield* w.admin.act({
				'jurisdiction_change.create': [
					{
						jurisdiction_code: 'MY',
						effective_from: PlainDate.unsafe(from),
						law: { claim_catalog: { MEDICAL_CLAIM: { lookup: { annual_limit: limit } } } }
					}
				]
			});
		}),
	(w) =>
		Effect.gen(function* () {
			const row = pick(w, (yield* dated(w)).jurisdiction_change.rows);
			yield* note(w, `delete law change ${row?.effective_from}`);
			if (row !== undefined)
				yield* w.admin.act({ 'jurisdiction_change.delete': [{ target: row }] });
		}),
	// direct writes: a ledger row forged as a run's, the balance set by hand, a payslip added to a run
	(w) =>
		Effect.gen(function* () {
			const { by, name } = anyone(w);
			yield* note(w, `forged ledger row by ${name}`);
			yield* by.act({
				'ledger_entry.create': [
					{
						balance_id: BALANCE,
						operation: 'DEDUCT',
						account: 'leave',
						code: 'ANNUAL_LEAVE',
						measure: 'used',
						period: 'MY.Y.2026-01-01',
						source: 'payroll_run:forged',
						amount: '3',
						unit: 'DAY',
						effective_on: PlainDate.unsafe(today(w)),
						note: 'forged'
					}
				]
			});
		}),
	(w) =>
		Effect.gen(function* () {
			const { by, name } = anyone(w);
			yield* note(w, `balance set by ${name}`);
			yield* by.act({
				'employee_balance.update': [
					{ target: yield* current(w.t, 'employee_balance', BALANCE), set: { account: {} } }
				]
			});
		}),
	(w) =>
		Effect.gen(function* () {
			const { by, name } = anyone(w);
			const slip = pick(w, (yield* stored(w)).payslip.rows);
			yield* note(w, `payslip added by ${name} to run ${slip?.payroll_run_id}`);
			if (slip !== undefined)
				yield* by.act({
					'payslip.create': [
						{
							payroll_run_id: slip.payroll_run_id,
							employee_id: slip.employee_id,
							employment_id: slip.employment_id,
							entity_id: slip.entity_id,
							net_pay: '1000000',
							total_deductions: '0'
						}
					]
				});
		})
];

/** How many rows the ledger and the records that post to it hold. */
const counts = (w: World) =>
	Effect.all([ledgerRows(w.t), stored(w), dated(w)]).pipe(
		Effect.map(([ledger, rows, changes]) => [
			ledger.length,
			rows.leave_catalog_entry.rows.length,
			rows.claim_catalog_entry.rows.length,
			rows.adhoc_catalog_entry.rows.length,
			rows.payroll_run.rows.length,
			rows.payslip.rows.length,
			changes.contract_terms.rows.length,
			changes.statutory_parameters.rows.length,
			changes.entity_change.rows.length,
			changes.jurisdiction_change.rows.length
		])
	);
const tagOf = (error: unknown) =>
	typeof error === 'object' && error !== null && '_tag' in error ? String(error._tag) : 'thrown';

describe('random sequences of real acts keep the ledger whole', () => {
	for (const from of SEEDS)
		it.live(
			`seed ${from}, ${STEPS} steps`,
			() => {
				const log: string[] = [];
				return Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const dice = random(from);
					// its own stream, so repeating an act does not replay the decision to repeat
					const again = random(from ^ 0x9e3779b9);
					const w: World = {
						t,
						next: dice.next,
						admin: yield* t.as(t.admin),
						hr: yield* t.as(t.member(['hr_controller'])),
						me: yield* t.as(
							t.member(['employee', 'requester'], { id: uuid(3), teams: ['employee'] })
						),
						chief: yield* t.as(yield* t.sign_in('chief@example.test')),
						requests: [],
						paid: new Map(),
						log
					};
					// every act once, in the seed's order, before the sequence draws freely
					const order = ACTIONS.map((action) => [dice.next(), action] as const)
						.toSorted(([left], [right]) => left - right)
						.map(([, action]) => action);
					yield* syncAll(t);
					let committed = 0;
					let last:
						{ readonly action: (typeof ACTIONS)[number]; readonly state: number } | undefined;
					for (let step = 0; step < STEPS; step++) {
						// one step in six is the last act again, drawn the same: saved twice, paid twice, decided twice
						const repeat = last !== undefined && again.next() < 1 / 6 ? last : undefined;
						if (repeat !== undefined) dice.state = repeat.state;
						const action = repeat?.action ?? order.shift() ?? pick(w, ACTIONS);
						assert.ok(action !== undefined);
						if (repeat === undefined) last = { action, state: dice.state };
						const before = yield* counts(w);
						const failure = yield* Effect.match(action(w), {
							onFailure: (error): unknown => error,
							onSuccess: () => undefined
						});
						if (failure === undefined) committed++;
						else {
							log[log.length - 1] += ` -> ${String(failure)}`;
							// a refusal is an answer; a conflict or an unknown failure is a fault
							assert.equal(tagOf(failure), 'ActRefused', String(failure));
							assert.deepEqual(yield* counts(w), before, 'a refused act wrote rows');
						}
						assert.deepEqual(yield* failures(w), []);
						const hard = (yield* verify(storedReader(t), today(w))).filter(
							(finding) => finding.invariant !== 'W1'
						);
						assert.deepEqual(hard, []);
						assert.deepEqual(flat(yield* accountsIn(t)), yield* projection(t));
						yield* payslipsHold(w);
						yield* datedHold(w);
					}
					// a sequence that was refused throughout proved nothing
					assert.ok(committed >= STEPS / 4, `only ${committed} of ${STEPS} steps went through`);
					assert.ok((yield* ledgerRows(t)).length > 0);
				}).pipe(
					Effect.onError(() =>
						Effect.sync(() =>
							console.error(
								`HR_SEED=${from} failed at step ${log.length - 1}:\n${log.map((line, index) => `${index} ${line}`).join('\n')}`
							)
						)
					),
					Effect.provide(workspace({ seed, now: START }))
				);
			},
			120_000
		);
});
