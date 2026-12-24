// What a save lets through today and a run then answers for in silence.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { JsonObject } from '../../src/lib/contracts.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { books } from '../books.ts';
import {
	ENTITY,
	lawWith,
	pack,
	packTerms,
	refusal,
	storedQuery,
	uuid,
	workspace,
	Company
} from '../kit.ts';
import { pay } from '../pay_kit.ts';

const NOW = '2026-02-20T02:00:00.000Z';
const seed = lawWith(pack('ZX', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [], []), {
	adhoc_catalog: {
		PIECE_BONUS: {
			lookup: {},
			subtotal: 'ADDITIONAL_WAGES',
			direction: 'ADD',
			party: 'EMPLOYEE',
			eligibility:
				"return get(ctx.subject.employment, 'terms.statutory_work_category', '') === 'MANUAL_LABOUR';",
			conversion: 'return ctx.entry.quantity;',
			description: 'A bonus for manual work only.'
		},
		LOW_WAGE_AWARD: {
			lookup: {},
			subtotal: 'ADDITIONAL_WAGES',
			direction: 'ADD',
			party: 'EMPLOYEE',
			eligibility: 'return ctx.month_wage <= 5000;',
			conversion: 'return ctx.entry.quantity;',
			description: 'An award for those paid 5,000 a month or less.'
		}
	}
});

it.live('L10: renaming a subtotal is refused once a company under the law has a closed run', () =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		yield* pay(t, '2026-02');
		const { jurisdiction_change } = yield* storedQuery(t, {
			jurisdiction_change: { where: { jurisdiction_code: { eq: 'ZX' } }, limit: 1 }
		});
		const [target] = jurisdiction_change.rows;
		assert.ok(target !== undefined);
		// the subtotal the allowances stand under, under another code wherever the law names it
		const law = Schema.decodeUnknownSync(Schema.fromJsonString(JsonObject))(
			JSON.stringify(target.law).replaceAll('"REGULAR_PAY"', '"USUAL_PAY"')
		);
		yield* refusal(
			(yield* t.as(t.admin)).act({ 'jurisdiction_change.update': [{ target, set: { law } }] })
		);
	}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live(
	'L10: with a run closed, a subtotal only formulas read is renamed and a new one put in; none moves past one pay stands under',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			const { jurisdiction_change } = yield* storedQuery(t, {
				jurisdiction_change: { where: { jurisdiction_code: { eq: 'ZX' } }, limit: 1 }
			});
			const [target] = jurisdiction_change.rows;
			assert.ok(target !== undefined);
			const law = objectValue(target.law);
			const { CHILDCARE: childcare, ...subtotal } = objectValue(law.subtotal);
			const after = (code: string, previous: string) => ({
				[code]: { ...objectValue(subtotal[code]), previous }
			});
			const admin = yield* t.as(t.admin);
			// no row posts to the childcare subtotal, but leave posts to the one after it: neither passes the other
			const moved = yield* refusal(
				admin.act({
					'jurisdiction_change.update': [
						{
							target,
							set: {
								law: {
									...law,
									subtotal: {
										...subtotal,
										...after('WAGE_ARREARS', 'EXEMPT_ALLOWANCES'),
										CHILDCARE: { ...objectValue(childcare), previous: 'WAGE_ARREARS' },
										...after('COMMISSION', 'CHILDCARE')
									}
								}
							}
						}
					]
				})
			);
			assert.match(moved.message, /^WAGE_ARREARS: companies under this law have closed runs/);
			// it takes another code where it stands, and a new subtotal goes in after the one allowances stand under
			yield* admin.act({
				'jurisdiction_change.update': [
					{
						target,
						set: {
							law: {
								...law,
								subtotal: {
									...subtotal,
									CHILD_CARE: childcare ?? null,
									...after('WAGE_ARREARS', 'CHILD_CARE'),
									PUT_IN: { name: 'Put in later', previous: 'REGULAR_PAY' },
									...after('EXEMPT_ALLOWANCES', 'PUT_IN')
								}
							}
						}
					}
				]
			});
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live('L11: an ad hoc entry on a row that does not apply to the person is refused at save', () =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		yield* refusal(
			(yield* t.as(t.admin)).act({
				'adhoc_catalog_entry.create': [
					{
						entity_id: ENTITY,
						employment_id: idOf('employment', uuid(6)),
						catalog_code: 'PIECE_BONUS',
						description: 'Bonus',
						quantity: '200',
						incurred_on: PlainDate.make('2026-02-10')
					}
				]
			})
		);
	}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

// A save holds the entry, its person and the lookups; the month's wage is worked out by a run, so a rule that reads it
// is the run's to judge and the save lets the entry through.
it.live(
	'L11: an ad hoc entry on a row whose rule reads what only a run holds is saved for a person it applies to',
	() =>
		Effect.gen(function* () {
			const t = yield* Company;
			yield* (yield* t.as(t.admin)).act({
				'adhoc_catalog_entry.create': [
					{
						entity_id: ENTITY,
						employment_id: idOf('employment', uuid(6)),
						catalog_code: 'LOW_WAGE_AWARD',
						description: 'Award',
						quantity: '200',
						incurred_on: PlainDate.make('2026-02-10')
					}
				]
			});
		}).pipe(Effect.provide(books({ seed, now: NOW })))
);
