// What a write reads to check itself is bounded by what it touches, never by how large the workspace has grown, and a
// check's own words refuse it. The synthetic rule set is only the fixture; nothing here reads an amount.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { monthEndOf } from '../../src/lib/foundation.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	EMPLOYMENT,
	ENTITY,
	PAY_GROUP,
	current,
	keyOf,
	pack,
	packTerms,
	refusal,
	storedQuery,
	syncAll,
	uuid,
	workspace
} from '../kit.ts';

const NOW = '2026-03-20T02:00:00.000Z';
const base = pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [], []);
/** The `YYYY-MM` this many months after January 2015. */
const monthAfter = (months: number) => {
	const at = 2015 * 12 + months;
	return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, '0')}`;
};

describe('a write in a large workspace', () => {
	it.live('changes a stint’s terms beside more than fifty other companies', () => {
		// fifty more companies under the same law, none of them the stint's
		const seed = {
			...base,
			entity: [
				...(base.entity ?? []),
				...Array.from({ length: 50 }, (_, index) => ({
					id: uuid(600 + index),
					code: `E${index + 2}`,
					name: `Entity ${index + 2}`,
					settings_code: 'MY',
					time_zone: 'Asia/Kuala_Lumpur'
				}))
			]
		};
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* (yield* t.as(t.member(['hr_controller']))).act({
				'contract_terms.create': [
					{
						employment_id: idOf('employment', EMPLOYMENT),
						effective_from: PlainDate.unsafe('2026-04-01'),
						rate: { amount: 3200, unit: 'MONTHLY' }
					}
				]
			});
			const { contract_terms } = yield* storedQuery(t, { contract_terms: { limit: 10 } });
			assert.equal(contract_terms.rows.length, 2);
			// what follows the write (its exits and loans kept in step, the ledger) reads the same companies
			yield* t.run_due();
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});

	it.live(
		'a group with more than a page of closed runs keeps its frequency, and their law its currency alone',
		() => {
			const seed = {
				...base,
				payroll_run: Array.from({ length: 101 }, (_, index) => {
					const period = monthAfter(index);
					return {
						id: uuid(1000 + index),
						run_number: index + 1,
						entity_id: ENTITY,
						pay_group_id: PAY_GROUP,
						period,
						kind: 'ON_CYCLE',
						salary_coverage: { from: `${period}-01`, to: monthEndOf(period) },
						pay_date: `${period}-25`,
						state: 'CLOSED'
					};
				})
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const refused = yield* refusal(
					Effect.all([t.as(t.admin), current(t, 'pay_group', idOf('pay_group', PAY_GROUP))]).pipe(
						Effect.flatMap(([caller, target]) =>
							caller.act({
								'pay_group.update': [
									{
										target,
										set: {
											payment_schedule: {
												frequency: 'SEMI_MONTHLY',
												business_day: 'PREVIOUS',
												non_working_weekdays: [0, 6],
												short_month: 'LAST_DAY',
												pay_cutoff_day: 1,
												pay_days: [15, 31]
											}
										}
									}
								]
							})
						)
					)
				);
				assert.equal(keyOf(refused), 'errors.pay_group_paid_schedule');
				const admin = yield* t.as(t.admin);
				const { jurisdiction } = yield* storedQuery(t, { jurisdiction: { limit: 10 } });
				const law = jurisdiction.rows.find((row) => row.code === 'MY');
				assert.ok(law !== undefined);
				const dollars = admin.act({
					'jurisdiction.update': [{ target: law, set: { currency: 'SGD' } }]
				});
				assert.equal((yield* refusal(dollars)).key, 'errors.jurisdiction_paid_keeps');
				yield* admin.act({
					'jurisdiction.update': [
						{ target: law, set: { timezone: 'Asia/Singapore', tax_year_start_month: 4 } }
					]
				});
			}).pipe(Effect.provide(workspace({ seed, now: NOW })));
		}
	);
});

describe('a check’s own words', () => {
	const hr = (t: Kit) => t.as(t.member(['hr_controller']));
	it.live('refuse a manual adjustment of the wrong shape', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			// a quarter day is no manual adjustment: the refusal names the shape, as a refusal
			const refused = yield* refusal(
				Effect.flatMap(hr(t), (caller) =>
					caller.act({
						'ledger_entry.create': [
							{
								balance_id: idOf('employee_balance', uuid(5)),
								operation: 'ADD',
								account: 'leave',
								code: 'PUBLIC_HOLIDAY_IN_LIEU',
								measure: 'entitled',
								amount: '0.25',
								unit: 'DAY',
								effective_on: PlainDate.unsafe('2026-03-02'),
								note: 'worked through the release'
							}
						]
					})
				)
			);
			assert.equal(keyOf(refused), 'errors.payroll_refused');
			assert.match(String(refused.values?.message), /A manual adjustment adds to or takes from/);
		}).pipe(Effect.provide(workspace({ seed: base, now: NOW })))
	);
});
