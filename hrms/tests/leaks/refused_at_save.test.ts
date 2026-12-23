// What a save lets through today and a run then answers for in silence.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { JsonObject } from '../../src/lib/contracts.ts';
import { idOf } from '../../src/lib/reads.ts';
import { ENTITY, lawWith, pack, packTerms, refusal, storedQuery, uuid, workspace } from '../kit.ts';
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
		}
	}
});

it.live.fails(
	'L10: renaming a subtotal is refused once a company under the law has a closed run',
	() =>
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

it.live.fails(
	'L11: an ad hoc entry on a row that does not apply to the person is refused at save',
	() =>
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
