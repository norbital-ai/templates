// HR finds a person's leave, claims, ad hoc items, loans, workplace cases and work events by typing their name: each
// entry's search follows its employment to the person.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { EMPLOYMENT, ENTITY, packTerms, pack, uuid, workspace } from '../kit.ts';

const owned = { employment_id: EMPLOYMENT };
const seed = {
	...pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [], []),
	leave_catalog_entry: [{ ...owned, id: uuid(500), catalog_code: 'ANNUAL_LEAVE' }],
	claim_catalog_entry: [
		{
			...owned,
			id: uuid(501),
			catalog_code: 'MEDICAL_CLAIM',
			quantity: 40,
			incurred_on: '2026-10-05'
		}
	],
	adhoc_catalog_entry: [
		{
			...owned,
			id: uuid(502),
			catalog_code: 'BONUS',
			description: 'Year-end',
			quantity: 100,
			incurred_on: '2026-10-05'
		}
	],
	loan_catalog_entry: [
		{
			...owned,
			id: uuid(503),
			catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
			quantity: 600,
			repayment_period: { from: '2026-11-01', to: '2027-04-30' }
		}
	],
	workplace_case_catalog_entry: [
		{
			...owned,
			id: uuid(504),
			catalog_code: 'FLEXIBLE_WORKING_REQUEST',
			opened_on: '2026-10-05'
		}
	],
	work_event: [
		{
			...owned,
			entity_id: ENTITY,
			id: uuid(505),
			catalog_code: 'EMPLOYER_SHUTDOWN',
			from: '2026-10-05'
		}
	]
};

it.live("finds every kind of entry by the person's name", () =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		const hr = yield* t.as(t.member(['hr_controller']));
		const found = (text: string) =>
			Effect.all(
				{
					leave_catalog_entry: hr.query.leave_catalog_entry({
						name: 'default',
						where: { $search: text }
					}),
					claim_catalog_entry: hr.query.claim_catalog_entry({
						name: 'default',
						where: { $search: text }
					}),
					adhoc_catalog_entry: hr.query.adhoc_catalog_entry({
						name: 'default',
						where: { $search: text }
					}),
					loan_catalog_entry: hr.query.loan_catalog_entry({
						name: 'default',
						where: { $search: text }
					}),
					workplace_case_catalog_entry: hr.query.workplace_case_catalog_entry({
						name: 'default',
						where: { $search: text }
					}),
					work_event: hr.query.work_event({ name: 'default', where: { $search: text } })
				},
				{ concurrency: 'unbounded' }
			).pipe(
				Effect.map((got) =>
					Object.fromEntries(Object.entries(got).map(([model, page]) => [model, page.rows.length]))
				)
			);
		const every = (count: number) => ({
			leave_catalog_entry: count,
			claim_catalog_entry: count,
			adhoc_catalog_entry: count,
			loan_catalog_entry: count,
			workplace_case_catalog_entry: count,
			work_event: count
		});
		assert.deepEqual(yield* found('Worker'), every(1));
		assert.deepEqual(yield* found('Nobody'), every(0));
	}).pipe(Effect.provide(workspace({ seed, now: '2026-10-28T02:00:00.000Z' })))
);
