// What closing a run sets off beside the close itself: the law's own effects, and the mechanics every close needs.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { ENTITY, current, lawWith, pack, packTerms, storedQuery, uuid, workspace } from '../kit.ts';
import { carriedFor, pay, run, settled } from '../pay_kit.ts';

const NOW = '2026-02-20T02:00:00.000Z';
const effect = {
	source_collection: 'payroll_run',
	events: ['update'],
	target_collection: 'obligation',
	target_action: 'create',
	condition: "return ctx.entry.state === 'CLOSED';"
};
const seed = lawWith(pack('ZX', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [], []), {
	registered_effect: {
		OFF_CYCLE_RETURN: {
			...effect,
			name: 'Off-cycle return',
			description: 'One return per run closed off cycle.',
			lookup: {},
			// passes the law's check and fails on the data: it answers no list for a run closed off cycle
			effects: "return ctx.entry.kind === 'OFF_CYCLE' ? 'none' : [];"
		},
		// the year's pay read where the two seeded year-end reviews read it: in the balance, which holds no pay
		YEAR_FLOOR: {
			...effect,
			name: 'Review the year’s extra pay',
			description:
				'One review per person whose bonuses of the year come to under a twelfth of their basic pay.',
			lookup: {},
			reads: {
				payslip: {
					where: { payroll_run_id: { eq: { var: 'ctx.entry.id' } } },
					fields: ['employee_id', 'employment_id'],
					limit: 1000
				},
				employee_balance: {
					where: {
						employee_id: {
							is: { employment: { some: { entity_id: { eq: { var: 'ctx.entry.entity_id' } } } } }
						}
					},
					fields: ['employee_id', 'account'],
					limit: 1000
				}
			},
			effects: `const year = 'ZX.Y.' + String(ctx.entry.pay_date).slice(0, 4) + '-01-01';
return ctx.reads.payslip.flatMap((slip) => {
	const account = get(ctx.reads.employee_balance.find((row) => row.employee_id === slip.employee_id), 'account', {});
	const yearly = (code) => {
		const periods = get(account, 'pay.' + code, {});
		return Object.hasOwn(periods, year) ? Number(periods[year].total) : 0;
	};
	const floor = yearly('BASIC') / 12;
	if (floor <= 0 || yearly('ADDITIONAL_WAGES') - yearly('ORDINARY_WAGES') >= floor) return [];
	return [{ entity_id: ctx.entry.entity_id, employee_id: slip.employee_id, employment_id: slip.employment_id,
		title: 'Review the year’s extra pay', occurrence_key: 'ZX:YEAR_FLOOR:' + slip.employment_id }];
});`
		}
	}
});

it.live.fails(
	'F2: a close whose law effect fails still has the drafts of the people it paid worked out again',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* pay(t, '2026-02');
			// a bonus keyed late: the next draft carries it, until a run off cycle pays it first
			yield* admin.act({
				'adhoc_catalog_entry.create': [
					{
						entity_id: ENTITY,
						employment_id: idOf('employment', uuid(6)),
						catalog_code: 'BONUS',
						description: 'Bonus',
						quantity: '200',
						incurred_on: PlainDate.make('2026-02-10')
					}
				]
			});
			const { adhoc_catalog_entry } = yield* storedQuery(t, {
				adhoc_catalog_entry: { limit: 1 }
			});
			yield* run(t, '2026-03');
			const carried = carriedFor(t, '2026-03', '2026-02').pipe(
				Effect.map((lines) => lines['BONUS/EMPLOYEE'])
			);
			assert.equal(yield* carried, 200);
			const made = yield* admin.act({
				'payroll_run.create': [
					{
						entity_id: ENTITY,
						period: '2026-02',
						kind: 'OFF_CYCLE',
						adhoc: adhoc_catalog_entry.rows
					}
				]
			});
			yield* settled(t);
			const [early] = made.records;
			assert.ok(early !== undefined);
			yield* admin.act({
				'payroll_run.update': [
					{
						target: yield* current(t, 'payroll_run', idOf('payroll_run', early.id)),
						set: { state: 'CLOSED' }
					}
				]
			});
			// the law's effect fails here, so nothing is asked of what failed
			for (let step = 0; step < 6; step++) {
				yield* t.run_due();
				t.clock.advance('10s');
			}
			assert.equal(yield* carried, undefined);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live.fails(
	'L17: a year-end review is raised for anyone whose pay of the year is under the law’s floor',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			const { obligation } = yield* storedQuery(t, { obligation: { limit: 100 } });
			assert.equal(
				obligation.rows.filter((row) => row.occurrence_key.includes(':YEAR_FLOOR:')).length,
				1
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);
