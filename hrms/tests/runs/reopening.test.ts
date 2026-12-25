// A closed run taken back: only the last, only while nothing stands on it, and then as if it had never been closed. What
// it posted, marked and raised is gone, it is worked out again like any draft, and closed again it leaves the workspace
// exactly as one closed once.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { isJsonObject, jsonObject, type JsonObject } from '../../src/lib/foundation.ts';
import { idOf } from '../../src/lib/reads.ts';
import { occurrenceKey } from '../../src/data/model/jurisdiction/service/expressions.ts';
import {
	ENTITY,
	EMPLOYMENT,
	RESIGNED,
	WORK,
	accountsIn,
	current,
	endStint,
	flat,
	keyOf,
	lawAt,
	lawWith,
	ledgerWhole,
	pack,
	packTerms,
	projection,
	refusal,
	syncAll,
	uuid,
	withSecond,
	workspace
} from '../kit.ts';
import {
	carriedFor,
	closed,
	corrected,
	dropped,
	pay,
	reopened,
	run,
	settled,
	slip,
	stateOf
} from '../pay_kit.ts';

const NOW = '2026-04-20T02:00:00.000Z';
const STINT = idOf('employment', EMPLOYMENT);
const LATER_FIRST = 'errors.payroll_run_reopen_later_first';
const TASK_DONE = 'errors.payroll_run_reopen_task_done';
const TASK_WAIVED = 'errors.payroll_run_reopen_task_waived';
const TIME_OFF = 'EMERGENCY_LEAVE';

const raised = {
	source_collection: 'payroll_run',
	events: ['update'],
	target_collection: 'obligation',
	target_action: 'create',
	condition: "return ctx.entry.state === 'CLOSED';",
	lookup: {}
};
const base = pack(
	'ZX',
	'Asia/Kuala_Lumpur',
	packTerms(3000),
	{},
	[{ date: '2026-03-03', shift: WORK, hours: 10, overtime: 2 }],
	[]
);
const held = lawAt('ZX', '2026-03-15').rows.leave_catalog.find((row) => row.code === TIME_OFF);
/**
 * One person; March has overtime taken as time off, a claim, a no-pay day, a bonus and a loan's instalment. A close
 * raises a task of the company for the month, one of the run alone and one of the run's payslips.
 */
const seed: ReturnType<typeof pack> = {
	...lawWith(base, {
		leave_catalog: {
			[TIME_OFF]: {
				lookup: {
					...(isJsonObject(held?.lookup) ? held.lookup : {}),
					unit: 'HOUR',
					grant_days: 0,
					window: 'SERVICE_YEAR',
					overtime_as_time_off: true
				}
			}
		},
		registered_effect: {
			REMIT: {
				...raised,
				name: 'Remit',
				description: 'One remittance a company and month, whichever run pays it.',
				effects: `const key = 'REMIT:' + ctx.entry.entity_id + ':' + ctx.entry.period;
return [{ entity_id: ctx.entry.entity_id, title: 'Remit ' + ctx.entry.period, occurrence_key: key }];`
			},
			CHECK: {
				...raised,
				name: 'Check',
				description: 'One check a run.',
				effects:
					"return [{ entity_id: ctx.entry.entity_id, title: 'Check', occurrence_key: 'CHECK:' + ctx.entry.id }];"
			},
			LEVY: {
				...raised,
				name: 'Levy',
				description: 'As Remit, its key a hash.',
				effects: `const key = occurrence_key(['ZX', 'LEVY', ctx.entry.entity_id, ctx.entry.period]);
return [{ entity_id: ctx.entry.entity_id, title: 'Levy ' + ctx.entry.period, occurrence_key: key }];`
			},
			FILE: {
				...raised,
				name: 'File',
				description: 'As Check, its key a hash.',
				effects: `const key = occurrence_key(['ZX', 'FILE', ctx.entry.entity_id, ctx.entry.id]);
return [{ entity_id: ctx.entry.entity_id, title: 'File', occurrence_key: key }];`
			},
			REVIEW: {
				...raised,
				source_collection: 'payslip',
				events: ['create'],
				condition: 'return true;',
				name: 'Review',
				description: 'One review a payslip.',
				effects: `return [{ entity_id: ctx.entry.entity_id, employee_id: ctx.entry.employee_id,
	employment_id: ctx.entry.employment_id, title: 'Review', occurrence_key: 'REVIEW:' + ctx.entry.id }];`
			}
		}
	}),
	roster_entry: (base.roster_entry ?? []).map((row) => ({ ...row, overtime_as_time_off: true })),
	leave_catalog_entry: [
		{
			id: uuid(701),
			employment_id: EMPLOYMENT,
			catalog_code: 'NPL',
			encashment: false
		}
	],
	leave_catalog_entry_day: ['AM', 'PM'].map((part, n) => ({
		id: uuid(702 + n),
		leave_entry_id: uuid(701),
		incurred_on: '2026-03-10',
		part
	})),
	claim_catalog_entry: [
		{
			id: uuid(705),
			employment_id: EMPLOYMENT,
			catalog_code: 'MEDICAL_CLAIM',
			quantity: 40,
			incurred_on: '2026-03-11'
		}
	],
	adhoc_catalog_entry: [
		{
			id: uuid(706),
			employment_id: EMPLOYMENT,
			catalog_code: 'BONUS',
			description: 'Bonus',
			quantity: 200,
			incurred_on: '2026-03-12'
		}
	],
	loan_catalog_entry: [
		{
			id: uuid(707),
			employment_id: EMPLOYMENT,
			catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
			quantity: 100,
			repayment_period: { from: '2026-03-01', to: '2026-04-30' }
		}
	],
	loan_catalog_entry_repayment: ['2026-03-20', '2026-04-20'].map((paid_on, n) => ({
		id: uuid(708 + n),
		employment_id: EMPLOYMENT,
		loan_id: uuid(707),
		paid_on,
		amount: 50
	}))
};
const hashed = (duty: 'LEVY' | 'FILE', of: string) => occurrenceKey(['ZX', duty, ENTITY, of]);
/** What a company still owes for a month whose run is gone: its tasks of the month, whichever run closes it next. */
const owed = (month: string) => [`LEVY:${month} OPEN`, `REMIT:${ENTITY}:${month} OPEN`];
const live = (rows: typeof seed = seed, now = NOW) => workspace({ seed: rows, now });

const all = { name: 'row', limit: 1000 } as const;
/** What a close leaves behind, without the ids and counters that no two databases share. */
const standing = (t: Kit) =>
	Effect.gen(function* () {
		const got = yield* Effect.all(
			{
				payroll_run: t.stored_query.payroll_run(all),
				payslip: t.stored_query.payslip(all),
				obligation: t.stored_query.obligation(all),
				leave_catalog_entry: t.stored_query.leave_catalog_entry(all),
				claim_catalog_entry: t.stored_query.claim_catalog_entry(all),
				adhoc_catalog_entry: t.stored_query.adhoc_catalog_entry(all),
				loan_catalog_entry_repayment: t.stored_query.loan_catalog_entry_repayment(all)
			},
			{ concurrency: 'unbounded' }
		);
		const periods = new Map<string, string>(
			got.payroll_run.rows.map(({ id, period, kind }) => [id, `${kind} ${period}`])
		);
		const hashes = new Map([
			...['2026-01', '2026-02', '2026-03', '2026-04'].map(
				(month) => [hashed('LEVY', month), `LEVY:${month}`] as const
			),
			...[...periods].map(([id, period]) => [hashed('FILE', id), `FILE:${period}`] as const)
		]);
		const named = (value: string) =>
			hashes.get(value) ??
			[...periods].reduce((text, [id, period]) => text.replaceAll(id, period), value);
		const marks = [
			...got.leave_catalog_entry.rows,
			...got.claim_catalog_entry.rows,
			...got.adhoc_catalog_entry.rows,
			...got.loan_catalog_entry_repayment.rows
		].map(({ id, payroll_run_id }) => `${id} ${named(String(payroll_run_id ?? 'open'))}`);
		assert.deepEqual(yield* projection(t), flat(yield* accountsIn(t)));
		return {
			runs: got.payroll_run.rows.map(({ id, state }) => `${periods.get(id)} ${state}`).toSorted(),
			paid: got.payslip.rows
				.map(({ payroll_run_id, employee_id, net_pay, breakdown }) => ({
					run: `${employee_id} ${named(payroll_run_id)}`,
					net_pay,
					breakdown: jsonObject(breakdown)
				}))
				.toSorted((a, b) => a.run.localeCompare(b.run)),
			marks: marks.toSorted(),
			ledger: yield* projection(t),
			tasks: got.obligation.rows
				.map(({ occurrence_key, state }) => `${named(occurrence_key)} ${state}`)
				.toSorted()
		};
	});
const tasks = (t: Kit, like: string) =>
	t.stored_query
		.obligation({ ...all, where: { occurrence_key: { like } } })
		.pipe(Effect.map((obligation) => obligation.rows));
const ticked = (t: Kit, like: string, set: JsonObject = { state: 'FULFILLED' }) =>
	Effect.gen(function* () {
		const [task] = yield* tasks(t, like);
		assert.ok(task !== undefined, like);
		yield* (yield* t.as(t.admin)).update.obligation([
			{ target: yield* current(t.stored_query.obligation, task.id), set }
		]);
		yield* settled(t);
	});
/** A bonus of 300 dated on a day, once the drafts have it; answers its id. */
const bonus = (t: Kit, on: string) =>
	Effect.gen(function* () {
		const { records } = yield* (yield* t.as(t.admin)).create.adhoc_catalog_entry([
			{
				employment_id: STINT,
				catalog_code: 'BONUS',
				description: 'Bonus',
				quantity: '300',
				incurred_on: PlainDate.unsafe(on)
			}
		]);
		yield* settled(t);
		return idOf('adhoc_catalog_entry', String(records[0]?.id));
	});
/** The person's closed months put right off cycle in March, closed. */
const offCycle = (t: Kit) =>
	corrected(t, '2026-03', uuid(4)).pipe(Effect.tap((draft) => closed(t, draft)));

describe('a closed run is reopened', () => {
	it.live('from the last one back, and each is then closed or deleted like any draft', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const [january, february, march] = [
				yield* pay(t, '2026-01'),
				yield* pay(t, '2026-02'),
				yield* pay(t, '2026-03')
			];
			const states = Effect.forEach([january, february, march], (one) => stateOf(t, one));
			const once = yield* standing(t);
			const early = yield* refusal(reopened(t, february));
			assert.equal(keyOf(early), LATER_FIRST);
			assert.match(early.message, /2026-03/);
			yield* reopened(t, march);
			assert.deepEqual(yield* states, ['CLOSED', 'CLOSED', 'DRAFT']);
			yield* reopened(t, february);
			assert.deepEqual(yield* states, ['CLOSED', 'DRAFT', 'DRAFT']);
			assert.equal(keyOf(yield* refusal(closed(t, march))), 'errors.payroll_run_pay_prior_first');
			// closed again in order, everything is as if each had been closed once
			yield* closed(t, february);
			yield* closed(t, march);
			assert.deepEqual(yield* standing(t), once);
			yield* reopened(t, march);
			yield* reopened(t, february);
			yield* dropped(t, march);
			yield* dropped(t, february);
			assert.deepEqual(yield* states, ['CLOSED', undefined, undefined]);
			yield* pay(t, '2026-02');
			yield* pay(t, '2026-03');
			assert.deepEqual(yield* standing(t), once);
			yield* ledgerWhole(t);
		}).pipe(Effect.provide(live()))
	);

	it.live('and leaves nothing of its closing: what it posted, marked and raised is gone', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			const march = yield* run(t, '2026-03');
			const before = yield* standing(t);
			yield* closed(t, march);
			const after = yield* standing(t);
			assert.notDeepEqual(after.ledger, before.ledger);
			assert.equal(after.marks.filter((mark) => mark.endsWith('2026-03')).length, 4);
			assert.equal(after.tasks.length, before.tasks.length + 5);
			yield* reopened(t, march);
			// the company's own tasks of the month wait for whichever run closes it next
			assert.deepEqual(yield* standing(t), {
				...before,
				tasks: [...before.tasks, ...owed('2026-03')].toSorted()
			});
			yield* ledgerWhole(t);
		}).pipe(Effect.provide(live()))
	);

	it.live('and deleted at once, its tasks go all the same, and no other run’s', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* pay(t, '2026-02');
			// paid the whole of February, and gone since the 10th
			yield* endStint(t, '2026-02-10', 'Resignation');
			yield* settled(t);
			const before = yield* standing(t);
			const march = yield* pay(t, '2026-03');
			assert.equal((yield* tasks(t, `recovery:${STINT}:2026-03`)).length, 1);
			const target = yield* current(t.stored_query.payroll_run, march.id);
			yield* admin.update.payroll_run([{ target, set: { state: 'PREPARING' } }]);
			yield* admin.delete.payroll_run([
				{ target: yield* current(t.stored_query.payroll_run, march.id) }
			]);
			yield* settled(t);
			assert.deepEqual(yield* standing(t), {
				...before,
				tasks: [...before.tasks, ...owed('2026-03')].toSorted()
			});
			yield* ledgerWhole(t);
		}).pipe(Effect.provide(live()))
	);

	it.live('and closed again it is shown on what it then pays, and on nothing else', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const march = yield* pay(t, '2026-03');
			yield* reopened(t, march);
			// an entry whose change waited while its run was reopened keeps the run's mark, whatever month it moved to
			const moved = yield* bonus(t, '2026-04-10');
			yield* t.db.write({
				text: 'UPDATE adhoc_catalog_entry SET payroll_run_id = $1 WHERE id = $2',
				params: [march.id, moved]
			});
			const shown = t.stored_query
				.adhoc_catalog_entry({ name: 'row', where: { id: { eq: moved } }, limit: 1 })
				.pipe(Effect.map((got) => got.rows[0]?.payroll_run_id));
			assert.equal(yield* shown, march.id);
			yield* closed(t, march);
			assert.equal(yield* shown, null);
			const april = yield* pay(t, '2026-04');
			assert.equal(yield* shown, april.id);
		}).pipe(Effect.provide(live()))
	);

	it.live('and an exit’s leave is owed again until it is closed again', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			yield* endStint(t, '2026-03-31', 'Resignation');
			yield* t.run_due();
			const march = yield* run(t, '2026-03');
			const before = yield* standing(t);
			yield* closed(t, march);
			const once = yield* standing(t);
			assert.ok(once.paid.some(({ breakdown }) => JSON.stringify(breakdown.cash_out) !== '[]'));
			yield* reopened(t, march);
			assert.deepEqual((yield* standing(t)).ledger, before.ledger);
			yield* closed(t, march);
			assert.deepEqual(yield* standing(t), once);
			yield* ledgerWhole(t);
		}).pipe(Effect.provide(live()))
	);

	it.live('and other drafts pay from then on what it had paid of earlier months', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			yield* bonus(t, '2026-02-10');
			const march = yield* pay(t, '2026-03');
			yield* run(t, '2026-04');
			const late = carriedFor(t, '2026-04', '2026-02').pipe(
				Effect.map((lines) => lines['BONUS/EMPLOYEE'])
			);
			assert.equal(yield* late, undefined);
			yield* reopened(t, march);
			assert.equal(yield* late, 300);
			yield* closed(t, march);
			assert.equal(yield* late, undefined);
		}).pipe(Effect.provide(live()))
	);

	it.live('off cycle it keeps the entries it names, until it is deleted', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			const entry = yield* bonus(t, '2026-02-10');
			const named = Effect.gen(function* () {
				const adhoc = [yield* current(t.stored_query.adhoc_catalog_entry, entry)];
				return yield* (yield* t.as(t.admin)).create.payroll_run([
					{ entity_id: ENTITY, period: '2026-02', kind: 'OFF_CYCLE', adhoc }
				]);
			});
			const off = { id: idOf('payroll_run', String((yield* named).records[0]?.id)) };
			const held = t.stored_query
				.adhoc_catalog_entry({ name: 'row', where: { id: { eq: entry } }, limit: 1 })
				.pipe(Effect.map((got) => got.rows[0]?.payroll_run_id));
			yield* closed(t, off);
			yield* reopened(t, off);
			assert.equal(yield* held, off.id);
			assert.equal(keyOf(yield* refusal(named)), 'errors.payroll_run_choose_pays');
			yield* dropped(t, off);
			assert.equal(yield* held, null);
		}).pipe(Effect.provide(live()))
	);
});

describe('a closed run stays closed', () => {
	it.live('while a run closed since pays the same people, whatever kind it is', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const march = yield* pay(t, '2026-03');
			yield* bonus(t, '2026-03-13');
			const off = yield* offCycle(t);
			assert.equal(keyOf(yield* refusal(reopened(t, march))), LATER_FIRST);
			yield* reopened(t, off);
			yield* reopened(t, march);
			assert.equal(yield* stateOf(t, march), 'DRAFT');
		}).pipe(Effect.provide(live()))
	);

	it.live('once a task its closing raised is done, and only then', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const march = yield* pay(t, '2026-03');
			yield* ticked(t, '%CHECK:%', { state: 'WAIVED', waiver_reason: 'Not needed' });
			assert.equal(keyOf(yield* refusal(reopened(t, march))), TASK_WAIVED);
			yield* ticked(t, '%CHECK:%', { state: 'OPEN' });
			yield* ticked(t, hashed('LEVY', '2026-03'));
			const done = yield* refusal(reopened(t, march));
			assert.equal(keyOf(done), TASK_DONE);
			assert.match(done.message, /Levy 2026-03/);
			// done before another run of the month was worked out, it says nothing of what that one paid
			yield* bonus(t, '2026-03-13');
			t.clock.advance('60s');
			const off = yield* offCycle(t);
			yield* reopened(t, off);
			yield* closed(t, off);
			yield* ticked(t, hashed('FILE', off.id));
			assert.equal(keyOf(yield* refusal(reopened(t, off))), TASK_DONE);
			assert.equal(yield* stateOf(t, off), 'CLOSED');
		}).pipe(Effect.provide(live()))
	);

	it.live('while its reopening waits: it still counts as paid, and nobody is paid twice', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const controller = yield* t.as(yield* t.sign_in('payroll@example.test'));
			const chief = yield* t.as(yield* t.sign_in('chief@example.test'));
			yield* pay(t, '2026-02');
			const march = yield* pay(t, '2026-03');
			const stood = yield* standing(t);
			const ask = Effect.fn(function* (state: 'PREPARING' | 'CLOSED') {
				const target = yield* current(t.stored_query.payroll_run, march.id);
				const asked = yield* controller.update.payroll_run([{ target, set: { state } }]);
				assert.ok(asked.kind === 'pending_approval');
				return asked.request_id;
			});
			const first = yield* ask('PREPARING');
			const april = yield* run(t, '2026-04');
			const next = yield* slip(t, '2026-04');
			const removed = chief.delete.payroll_run([
				{ target: yield* current(t.stored_query.payroll_run, march.id) }
			]);
			assert.equal(keyOf(yield* refusal(removed)), 'errors.payroll_run_waiting');
			const paid = yield* t.stored_query.adhoc_catalog_entry({
				...all,
				where: { payroll_run_id: { eq: march.id } }
			});
			const unmarked = chief.update.payroll_run([
				{
					target: yield* current(t.stored_query.payroll_run, march.id),
					set: { adhoc: { unlink: paid.rows } }
				}
			]);
			assert.equal(keyOf(yield* refusal(unmarked)), 'errors.payroll_run_names');
			// a change to a closed month has April worked out again, still on top of March as paid
			yield* bonus(t, '2026-02-10');
			assert.equal((yield* slip(t, '2026-04')).net, next.net + 300);
			assert.equal(keyOf(yield* refusal(closed(t, april))), 'errors.payroll_run_waiting');
			yield* chief.approvals.decide(first, { decision: 'reject', reason: 'Paid out' });
			yield* settled(t);
			assert.equal(yield* stateOf(t, march), 'CLOSED');
			const back = yield* standing(t);
			assert.deepEqual([back.ledger, back.tasks], [stood.ledger, stood.tasks]);
			// a draft made beside it closes as soon as it has looked again
			yield* closed(t, april);
			yield* reopened(t, april);
			yield* chief.approvals.decide(yield* ask('PREPARING'), { decision: 'approve' });
			yield* settled(t);
			assert.equal(yield* stateOf(t, march), 'DRAFT');
			assert.equal((yield* carriedFor(t, '2026-03', '2026-02'))['BONUS/EMPLOYEE'], 300);
			// closed by approval too, it pays its claim, leave, bonus and instalment as a close of HR's own does
			yield* chief.approvals.decide(yield* ask('CLOSED'), { decision: 'approve' });
			yield* settled(t);
			assert.equal(yield* stateOf(t, march), 'CLOSED');
			const { marks } = yield* standing(t);
			assert.deepEqual(
				stood.marks.filter((mark) => !marks.includes(mark)),
				[]
			);
			yield* closed(t, april);
			assert.equal((yield* carriedFor(t, '2026-04', '2026-02'))['BONUS/EMPLOYEE'], undefined);
			yield* ledgerWhole(t);
			// a task done while it waits keeps it closed, now and when it is asked for again
			yield* reopened(t, april);
			const last = yield* ask('PREPARING');
			yield* ticked(t, `REMIT:${ENTITY}:2026-03`);
			const agreed = chief.approvals.decide(last, { decision: 'approve' });
			assert.match((yield* refusal(agreed)).message, /Remit 2026-03.+already marked as done/);
			yield* chief.approvals.decide(last, { decision: 'reject', reason: 'Remitted' });
			yield* settled(t);
			assert.equal(keyOf(yield* refusal(ask('PREPARING'))), TASK_DONE);
		}).pipe(
			Effect.provide(
				live({
					...seed,
					sys_user: [
						...(seed.sys_user ?? []),
						...(['payroll:hr_controller', 'chief:hr_manager'] as const).map((who, n) => ({
							id: uuid(41 + n),
							name: who,
							email: `${who.split(':')[0]}@example.test`,
							kind: 'staff',
							team: who.split(':')[1] ?? ''
						}))
					]
				})
			)
		)
	);

	it.live('one task for everyone a run leaves owing is done only while it holds of each', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// both paid the whole of February, and gone since the 10th
			yield* pay(t, '2026-02');
			yield* endStint(t, '2026-02-10', 'Resignation');
			yield* endStint(t, '2026-02-10', 'Resignation', idOf('employment', uuid(906)));
			yield* settled(t);
			const march = yield* pay(t, '2026-03');
			const key = `recovery:RUN:${march.id}`;
			const [task] = yield* tasks(t, key);
			assert.equal(task?.kind, 'RECOVERY');
			assert.deepEqual((task?.cases ?? []).map((one) => one.employee_id).toSorted(), [
				uuid(4),
				uuid(904)
			]);
			const owes = (amount: string) =>
				t.db.write({
					text: `UPDATE obligation SET cases = jsonb_set(cases, '{1,amount}', $1::jsonb) WHERE occurrence_key = $2`,
					params: [amount, key]
				});
			// one of the two is not what their payslip was left with
			const second = task?.cases?.[1]?.amount ?? 0;
			assert.ok(second > 0);
			yield* owes(String(second + 1));
			assert.equal(keyOf(yield* refusal(ticked(t, key))), 'errors.obligation_recovery_run_missing');
			yield* owes(String(second));
			yield* ticked(t, key);
			assert.equal((yield* tasks(t, key))[0]?.state, 'FULFILLED');
		}).pipe(Effect.provide(live(withSecond(seed))))
	);

	it.live('in one write with a run that is closed: the two are asked for apart', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const march = yield* pay(t, '2026-03');
			const april = yield* run(t, '2026-04');
			const [last, next] = [
				yield* current(t.stored_query.payroll_run, march.id),
				yield* current(t.stored_query.payroll_run, april.id)
			];
			const both = (yield* t.as(t.admin)).update.payroll_run([
				{ target: last, set: { state: 'PREPARING' } },
				{ target: next, set: { state: 'CLOSED' } }
			]);
			assert.equal(keyOf(yield* refusal(both)), 'errors.payroll_run_close_or_reopen');
		}).pipe(Effect.provide(live()))
	);
});
