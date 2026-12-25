// What an off-cycle run may pay and what it refuses: never a deduction alone, never across a company move, and only in a
// period of the person's pay group; and that it alone says whom and what it pays. The fund in this example also covers
// bonuses.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate, type WriteInput } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import { books } from '../books.ts';
import { closed, pay, reopened, settled, stateOf } from '../pay_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	current,
	pack,
	refusal,
	uuid,
	withSecond,
	workspace,
	packTerms,
	lawWith,
	stintOver,
	syncAll,
	Company,
	type Stage
} from '../kit.ts';

const STINT = idOf('employment', EMPLOYMENT);
const JUNE = '2026-06-20T02:00:00.000Z';
type Seed = ReturnType<typeof pack>;
/** One person on 4,800 a month from January, to `to` if named. */
const seedOf = (to: string | null = null): Seed =>
	stintOver(
		lawWith(pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(4800), {}, [], []), {
			statutory_contribution_catalog: {
				FUND: { employee_amount: 'return ctx.subtotals.ADDITIONAL_WAGES * ctx.lookup.rate;' }
			},
			adhoc_catalog: {
				NOTICE_INDEMNITY: {
					lookup: {},
					subtotal: 'NET',
					direction: 'DEDUCT',
					party: 'EMPLOYEE',
					description: 'A one-time deduction.',
					conversion: 'return ctx.entry.quantity;',
					off_cycle_eligible: true
				}
			}
		}),
		'2026-01-01',
		to
	);
const enter = (t: Stage, item: string, quantity: number, on: string, employment_id = STINT) =>
	Effect.flatMap(t.as(t.admin), (caller) =>
		caller.create.adhoc_catalog_entry([
			{
				employment_id,
				catalog_code: item,
				description: 'Correction',
				quantity: String(quantity),
				incurred_on: PlainDate.unsafe(on)
			}
		])
	);
/** The open entry goes out in its own run, a draft worked out; answers its id. */
const offCycle = (t: Stage, period: string) =>
	Effect.gen(function* () {
		const open = (yield* t.stored_query.adhoc_catalog_entry({
			name: 'row',
			where: { payroll_run_id: { is_null: true } },
			limit: 1
		})).rows[0];
		assert.ok(open !== undefined);
		const { records } = yield* (yield* t.as(t.admin)).create.payroll_run([
			{
				entity_id: ENTITY,
				period,
				kind: 'OFF_CYCLE',
				adhoc: [{ id: idOf('adhoc_catalog_entry', open.id), revision: open.revision }]
			}
		]);
		yield* settled(t);
		const [made] = records;
		assert.ok(made !== undefined);
		return { id: idOf('payroll_run', made.id) };
	});

describe('an off-cycle run', () => {
	it.live(
		'of a deduction alone cannot be closed: it takes nothing back from someone still paid',
		() => {
			const seed = seedOf();
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* enter(t, 'NOTICE_INDEMNITY', 400, '2026-06-15');
				const refused = yield* refusal(closed(t, yield* offCycle(t, '2026-06')));
				assert.equal(refused.key, 'errors.payroll_run_carry_takes_back');
			}).pipe(Effect.provide(workspace({ seed, now: JUNE })));
		}
	);

	it.live('in a transfer month is refused: on-cycle, each company stands alone', () => {
		const base = seedOf();
		const stint = base.employment?.[0] ?? {};
		const [terms = {}] = base.contract_terms ?? [];
		const [parameters = {}] = base.statutory_parameters ?? [];
		const [company = {}] = base.entity ?? [];
		const [change = {}] = base.entity_change ?? [];
		const OTHER = idOf('entity', uuid(900));
		const seed: Seed = {
			...base,
			entity: [...(base.entity ?? []), { ...company, id: OTHER, code: 'E2', name: 'Sister' }],
			entity_change: [
				...(base.entity_change ?? []),
				{ ...change, id: uuid(902), entity_id: OTHER }
			],
			// the stint with the first company ends mid-June, and a new one with its sister starts the next day
			employment: [
				{
					...stint,
					effective_range: { from: '2026-01-01', to: '2026-06-15' },
					ending: { kind: 'transfer', to: uuid(907) }
				},
				{
					...stint,
					id: uuid(907),
					entity_id: OTHER,
					effective_range: { from: '2026-06-16', to: null }
				}
			],
			contract_terms: [
				...(base.contract_terms ?? []),
				{ ...terms, id: uuid(914), employment_id: uuid(907), effective_from: '2026-06-16' }
			],
			statutory_parameters: [
				...(base.statutory_parameters ?? []),
				{ ...parameters, id: uuid(915), employment_id: uuid(907), effective_from: '2026-06-16' }
			]
		};
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* enter(t, 'BONUS', 2000, '2026-06-10');
			const refused = yield* refusal(offCycle(t, '2026-06'));
			assert.equal(refused.key, 'errors.payroll_run_moved_company');
		}).pipe(Effect.provide(workspace({ seed, now: JUNE })));
	});
});

describe('an off-cycle run alone names whom and what it pays', () => {
	const seed = withSecond(seedOf());
	const [FIRST, SECOND] = [uuid(4), uuid(904)].map((one) => idOf('employee_profile', one));
	assert.ok(FIRST !== undefined && SECOND !== undefined);
	type Id = typeof FIRST;
	/** A bonus of each person, and an off-cycle run of June that names the first one themselves and both bonuses. */
	const named = (t: Kit) =>
		Effect.gen(function* () {
			yield* syncAll(t);
			yield* pay(t, '2026-05');
			const bonus = (quantity: number, employment = STINT) =>
				enter(t, 'BONUS', quantity, '2026-06-10', employment).pipe(
					Effect.map(({ records }) => idOf('adhoc_catalog_entry', records[0]?.id))
				);
			const [first, second] = [
				yield* bonus(1000),
				yield* bonus(2000, idOf('employment', uuid(906)))
			];
			const { records } = yield* (yield* t.as(t.admin)).create.payroll_run([
				{
					entity_id: ENTITY,
					kind: 'OFF_CYCLE',
					people: [FIRST],
					adhoc: yield* targets(t, first, second)
				}
			]);
			yield* settled(t);
			return { id: idOf('payroll_run', records[0]?.id), first, second };
		});
	const targets = (t: Stage, ...ids: readonly ReturnType<typeof idOf<'adhoc_catalog_entry'>>[]) =>
		Effect.forEach(ids, (id) => current(t.stored_query.adhoc_catalog_entry, id));
	const change = (
		t: Stage,
		id: ReturnType<typeof idOf<'payroll_run'>>,
		set: WriteInput<'payroll_run.update'>[number]['set']
	) =>
		Effect.gen(function* () {
			yield* (yield* t.as(t.admin)).update.payroll_run([
				{ target: yield* current(t.stored_query.payroll_run, id), set }
			]);
			// what it came to is no draft's any more: nobody closes it on what it named before
			assert.equal(yield* stateOf(t, { id }), 'PREPARING');
			yield* settled(t);
		});
	/** What each person of the run is paid of the bonus. */
	const paid = (t: Stage, id: ReturnType<typeof idOf<'payroll_run'>>) =>
		t.stored_query.payslip({ name: 'row', where: { payroll_run_id: { eq: id } }, limit: 10 }).pipe(
			Effect.map((payslip) =>
				Object.fromEntries(
					payslip.rows.map((slip): [Id, number] => [
						slip.employee_id,
						Schema.decodeUnknownSync(PayslipBreakdown)(slip.breakdown)
							.lines.filter((line) => line.code === 'BONUS')
							.reduce((sum, line) => sum + line.amount, 0)
					])
				)
			)
		);

	it.live('by person, by entry and by both: whom nothing names any more leaves it', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const { id, first, second } = yield* named(t);
			assert.deepEqual(yield* paid(t, id), { [FIRST]: 1000, [SECOND]: 2000 });
			// the first person is named themselves, the second only by their bonus
			yield* change(t, id, { adhoc: { unlink: yield* targets(t, first, second) } });
			assert.deepEqual(yield* paid(t, id), { [FIRST]: 0 });
			yield* change(t, id, { people: [FIRST, SECOND] });
			assert.deepEqual(yield* paid(t, id), { [FIRST]: 0, [SECOND]: 0 });
			yield* change(t, id, { people: [], adhoc: { link: yield* targets(t, second) } });
			assert.deepEqual(yield* paid(t, id), { [SECOND]: 2000 });
			const emptied = change(t, id, { adhoc: { unlink: yield* targets(t, second) } });
			assert.equal((yield* refusal(emptied)).key, 'errors.payroll_run_choose_pays');
		}).pipe(Effect.provide(workspace({ seed, now: JUNE })))
	);

	it.live('and closed, it names what it paid until it is reopened, and still does then', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const { id, first, second } = yield* named(t);
			const once = yield* paid(t, id);
			// in one save, HR would close it on figures nobody has seen
			const unseen = change(t, id, { state: 'CLOSED', people: [FIRST, SECOND] });
			assert.equal((yield* refusal(unseen)).key, 'errors.payroll_run_names');
			yield* closed(t, { id });
			for (const set of [
				{ adhoc: { unlink: yield* targets(t, first) } },
				{ people: [SECOND] },
				{ state: 'PREPARING' as const, people: [SECOND] }
			])
				assert.equal((yield* refusal(change(t, id, set))).key, 'errors.payroll_run_names');
			yield* reopened(t, { id });
			assert.deepEqual(yield* paid(t, id), once);
			const got = yield* Effect.all(
				{
					payroll_run: t.stored_query.payroll_run({
						name: 'row',
						where: { id: { eq: id } },
						limit: 1
					}),
					adhoc_catalog_entry: t.stored_query.adhoc_catalog_entry({
						name: 'row',
						where: { payroll_run_id: { eq: id } },
						limit: 10
					})
				},
				{ concurrency: 'unbounded' }
			);
			assert.equal(got.payroll_run.rows[0]?.state, 'DRAFT');
			assert.deepEqual(got.payroll_run.rows[0].people, [FIRST]);
			assert.equal(got.adhoc_catalog_entry.rows.length, 2);
			// open again, an entry is taken off it like off any draft, and is free for the next
			yield* change(t, id, { adhoc: { unlink: yield* targets(t, second) } });
			assert.deepEqual(yield* paid(t, id), { [FIRST]: 1000 });
			yield* closed(t, { id });
			assert.deepEqual(yield* paid(t, id), { [FIRST]: 1000 });
			const free = yield* t.stored_query.adhoc_catalog_entry({
				name: 'row',
				where: { payroll_run_id: { is_null: true } },
				limit: 10
			});
			assert.deepEqual(
				free.rows.map((entry) => entry.id),
				[second]
			);
		}).pipe(Effect.provide(workspace({ seed, now: JUNE })))
	);
});

describe('a leaver with no further on-cycle run', () => {
	const seed = seedOf('2026-05-31');
	it.live(
		'is paid an adjustment off-cycle on their last period, and the fund is charged on it',
		() =>
			Effect.gen(function* () {
				const t = yield* Company;
				// the leave they leave with is on the ledger before May pays it

				yield* pay(t, '2026-05');
				yield* enter(t, 'BONUS', 1000, '2026-05-25');
				const { id } = yield* offCycle(t, '2026-05');
				const payslip = yield* t.stored_query.payslip({
					name: 'row',
					where: { payroll_run_id: { eq: id } },
					limit: 10
				});
				const { lines } = Schema.decodeUnknownSync(PayslipBreakdown)(payslip.rows[0]?.breakdown);
				const line = (code: string) =>
					lines
						.filter((one) => one.code === code && one.party === 'EMPLOYEE')
						.map((one) => [one.period, one.direction, one.amount]);
				// May is closed: the bonus and 5% of it are May's, paid now
				assert.deepEqual(line('BONUS'), [['2026-05', 'ADD', 1000]]);
				assert.deepEqual(line('FUND'), [['2026-05', 'DEDUCT', 50]]);
			}).pipe(Effect.provide(books({ seed, now: JUNE })))
	);
	it.live('cannot be paid on a later period, so the entry is never lost', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-05');
			yield* enter(t, 'BONUS', 1000, '2026-05-25');
			const refused = yield* refusal(offCycle(t, '2026-06'));
			assert.equal(refused.key, 'errors.payroll_run_not_in_group');
		}).pipe(Effect.provide(workspace({ seed, now: JUNE })))
	);
});
