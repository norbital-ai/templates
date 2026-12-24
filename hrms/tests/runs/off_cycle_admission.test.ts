// What an off-cycle run may pay and what it refuses: never a deduction alone, never across a company move, and only in a
// period of the person's pay group. The fund in this example also covers bonuses.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import { closed, pay, settled } from '../pay_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	pack,
	refusal,
	storedQuery,
	uuid,
	workspace,
	packTerms,
	lawWith,
	stintOver,
	syncAll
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
const enter = (t: Kit, item: string, quantity: number, on: string) =>
	Effect.flatMap(t.as(t.admin), (caller) =>
		caller.act({
			'adhoc_catalog_entry.create': [
				{
					entity_id: ENTITY,
					employment_id: STINT,
					catalog_code: item,
					description: 'Correction',
					quantity: String(quantity),
					incurred_on: PlainDate.unsafe(on)
				}
			]
		})
	);
/** The open entry goes out in its own run, a draft worked out; answers its id. */
const offCycle = (t: Kit, period: string) =>
	Effect.gen(function* () {
		const open = (yield* storedQuery(t, {
			adhoc_catalog_entry: { where: { payroll_run_id: { is_null: true } }, limit: 1 }
		})).adhoc_catalog_entry.rows[0];
		assert.ok(open !== undefined);
		const { records } = yield* (yield* t.as(t.admin)).act({
			'payroll_run.create': [
				{
					entity_id: ENTITY,
					period,
					kind: 'OFF_CYCLE',
					adhoc: [{ id: idOf('adhoc_catalog_entry', open.id), revision: open.revision }]
				}
			]
		});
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

describe('a leaver with no further on-cycle run', () => {
	const seed = seedOf('2026-05-31');
	it.live(
		'is paid an adjustment off-cycle on their last period, and the fund is charged on it',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// the leave they leave with is on the ledger before May pays it
				yield* syncAll(t);
				yield* pay(t, '2026-05');
				yield* enter(t, 'BONUS', 1000, '2026-05-25');
				const { id } = yield* offCycle(t, '2026-05');
				const { payslip } = yield* storedQuery(t, {
					payslip: { where: { payroll_run_id: { eq: id } }, limit: 10 }
				});
				const { lines } = Schema.decodeUnknownSync(PayslipBreakdown)(payslip.rows[0]?.breakdown);
				const line = (code: string) =>
					lines
						.filter((one) => one.code === code && one.party === 'EMPLOYEE')
						.map((one) => [one.period, one.direction, one.amount]);
				// May is closed: the bonus and 5% of it are May's, paid now
				assert.deepEqual(line('BONUS'), [['2026-05', 'ADD', 1000]]);
				assert.deepEqual(line('FUND'), [['2026-05', 'DEDUCT', 50]]);
			}).pipe(Effect.provide(workspace({ seed, now: JUNE })))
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
