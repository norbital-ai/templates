// A run effect fires as its run closes, and reads what the payslips withheld: a run that withholds a scheme
// raises its remittance task, one that withholds nothing raises none. The fixture law's monthly contribution effect is
// varied to read the run's payslips; no figure of that law is under test.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { lawWith, pack, workspace, packTerms } from '../kit.ts';
import { closed, run } from '../pay_kit.ts';

const NOW = '2026-11-06T02:00:00.000Z';
const EFFECT = 'FUND_MONTHLY_CONTRIBUTION';
/** The remittance effect raises its task only when a payslip of the run withholds the scheme. */
const base = lawWith(pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(5000), {}, [], []), {
	registered_effect: {
		[EFFECT]: {
			name: EFFECT,
			description: 'One remittance per closed run with fund deductions.',
			source_collection: 'payroll_run',
			events: ['update'],
			target_collection: 'obligation',
			target_action: 'create',
			lookup: {},
			effects: `const r = ctx.entry;
				const key = 'ZZ:FUND_MONTHLY_CONTRIBUTION:' + r.id;
				if (ctx.reads.obligation.some(row => row.occurrence_key === key)) return [];
				return [{ entity_id: r.entity_id, title: 'Remit fund', due_on: r.pay_date, occurrence_key: key }];`,
			reads: {
				obligation: {
					where: {
						occurrence_key: { eq: { var: "'ZZ:FUND_MONTHLY_CONTRIBUTION:' + ctx.entry.id" } }
					},
					limit: 1
				},
				payslip: {
					where: { payroll_run_id: { eq: { var: 'ctx.entry.id' } } },
					fields: ['breakdown'],
					limit: 10000
				}
			},
			condition: `return ctx.entry.state === 'CLOSED' && ctx.reads.payslip.some((slip) => get(slip.breakdown, 'statutory', []).some((row) => row.code === 'FUND' && (row.employee > 0 || row.employer > 0)));`
		}
	}
});
const seedOf = (engagement: string) => ({
	...base,
	contract_terms: (base.contract_terms ?? []).map((row) => ({ ...row, engagement }))
});
const remittances = (engagement: string) =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		const raised = t.stored_query
			.obligation({ name: 'row', limit: 1000 })
			.pipe(
				Effect.map((obligation) =>
					obligation.rows.filter((row) => row.occurrence_key.includes(`:${EFFECT}:`))
				)
			);
		const draft = yield* run(t, '2026-11');
		assert.deepEqual(yield* raised, [], 'a draft raises nothing');
		yield* closed(t, draft);
		return yield* raised;
	}).pipe(Effect.provide(workspace({ seed: seedOf(engagement), now: NOW })));

describe('a run effect', () => {
	it.live('reads what the run withheld from its payslips and raises its task', () =>
		Effect.gen(function* () {
			assert.equal((yield* remittances('EMPLOYEE')).length, 1);
		})
	);
	it.live('raises nothing for a run that withheld nothing', () =>
		Effect.gen(function* () {
			assert.deepEqual(yield* remittances('PAYEE'), []);
		})
	);
});
