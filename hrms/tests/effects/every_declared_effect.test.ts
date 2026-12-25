// Every pack: each effect a pack declares on a person's employment, a company or a run fires without failing
// its own expression, including both regular and off-cycle runs. Task deduplication is tested in run_effects.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { ENTITY, PAY_GROUP, agreedTerms, current, lawAt, uuid, workspace } from '../kit.ts';
import { closed, pay, settled } from '../pay_kit.ts';
import { EXAMPLES, EMPLOYMENT, NOW, ON, attempt, seedOf } from './every_declared_effect_kit.ts';

const HIRE = idOf('employee_profile', uuid(300));

describe('a person’s employment raises what its effects declare', () => {
	for (const [code, zone] of EXAMPLES)
		it.live(code, () => {
			const base = seedOf(code, zone);
			const seed = {
				...base,
				employee_profile: [
					...(base.employee_profile ?? []),
					{ id: HIRE, name: 'Hire', date_of_birth: '1990-01-01', gender: 'MALE' }
				]
			};
			const declared = lawAt(code, ON).rows.registered_effect.some(
				(row) =>
					row.source_collection === 'employment' &&
					row.target_collection === 'obligation' &&
					row.condition == null &&
					Array.isArray(row.events) &&
					row.events.includes('create')
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const failed: string[] = [];
				// a hire arrives whole: the stint with its first terms and what the law is told of the person
				yield* attempt(
					t,
					'hire',
					admin.create.employment([
						{
							employee_id: HIRE,
							entity_id: ENTITY,
							effective_range: { from: PlainDate.make(ON), to: null },
							terms: [
								{
									effective_from: PlainDate.make(ON),
									engagement: 'EMPLOYEE',
									pay_group_id: idOf('pay_group', PAY_GROUP),
									...agreedTerms(5000)
								}
							],
							parameters: [
								{
									effective_from: PlainDate.make(ON),
									parameters: {
										residency_status: 'CITIZEN',
										marital_status: 'SINGLE'
									}
								}
							]
						}
					]),
					failed
				);
				// what was agreed, and what the law is told, change from the first of a month
				yield* attempt(
					t,
					'contract_terms',
					admin.create.contract_terms([
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-11-01'),
							rate: { amount: 6000, unit: 'MONTHLY' }
						}
					]),
					failed
				);
				yield* attempt(
					t,
					'statutory_parameters',
					admin.create.statutory_parameters([
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-11-01'),
							parameters: { marital_status: 'MARRIED' }
						}
					]),
					failed
				);
				const employment = yield* t.stored_query.employment({ name: 'row', limit: 10 });
				const hired = employment.rows.find((row) => row.employee_id === HIRE);
				// the stint ends: an exit
				yield* attempt(
					t,
					'exit',
					admin.update.employment([
						{
							target: yield* current(t.stored_query.employment, EMPLOYMENT),
							set: {
								effective_range: {
									from: PlainDate.make('2025-01-01'),
									to: PlainDate.make('2026-11-30')
								},
								ending: {
									kind: 'exit',
									ground: 'RESIGNATION',
									encash_leave: true,
									reason: 'Resignation'
								}
							}
						}
					]),
					failed
				);
				assert.deepEqual(failed, []);
				// a rule may refuse the bare hire; one that stands raised what its unconditional effects declare
				const raised = (yield* t.stored_query.obligation({ name: 'row', limit: 1000 })).rows;
				if (declared && hired !== undefined)
					assert.ok(
						raised.some((row) => row.employment_id === hired.id),
						'nothing raised'
					);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })));
		});
});

describe('a company raises what its effects declare', () => {
	for (const [code, zone] of EXAMPLES)
		it.live(code, () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const failed: string[] = [];
				// a dated change: its effects read the company it leaves on its day
				yield* attempt(
					t,
					'entity_change',
					admin.create.entity_change([
						{
							entity_id: ENTITY,
							effective_from: PlainDate.make(ON),
							statutory_parameters: {}
						}
					]),
					failed
				);
				// the company's particulars: their effects read the day of the write
				yield* attempt(
					t,
					'entity',
					admin.update.entity([
						{
							target: yield* current(t.stored_query.entity, ENTITY),
							set: {
								name: 'Renamed',
								representative_name: 'Representative',
								registered_address: 'Address'
							}
						}
					]),
					failed
				);
				assert.deepEqual(failed, []);
			}).pipe(Effect.provide(workspace({ seed: seedOf(code, zone), now: NOW })))
		);
});

describe('a month’s runs run every effect they declare', () => {
	for (const [code, zone] of EXAMPLES)
		it.live(code, () => {
			const seed = seedOf(code, zone);
			const bonus = lawAt(code, ON).rows.adhoc_catalog.find((row) => row.code === 'BONUS');
			assert.ok(bonus !== undefined);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* pay(t, '2026-11');
				yield* admin.create.adhoc_catalog_entry([
					{
						employment_id: EMPLOYMENT,
						catalog_code: String(bonus.code),
						description: 'Sweep',
						quantity: '100',
						incurred_on: PlainDate.make(ON)
					}
				]);
				const entry = (yield* t.stored_query.adhoc_catalog_entry({ name: 'row', limit: 1 }))
					.rows[0];
				assert.ok(entry !== undefined);
				const { records } = yield* admin.create.payroll_run([
					{
						entity_id: ENTITY,
						period: '2026-11',
						kind: 'OFF_CYCLE',
						adhoc: [{ id: entry.id, revision: entry.revision }]
					}
				]);
				yield* settled(t);
				const [made] = records;
				assert.ok(made !== undefined);
				yield* closed(t, { id: idOf('payroll_run', made.id) });
			}).pipe(Effect.provide(workspace({ seed, now: NOW })));
		});
});
