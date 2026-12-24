// A workspace made before the law had one shape holds what was saved under the loose one: a key no law has, a formula
// that reads a statutory parameter nothing declares, a parameter no law names. None of it may strand anyone. A law is
// refused for its strays in one refusal that names them all, so one edit clears them, and never for another law's; it
// is held for the undeclared parameters an edit brings, never for those it already read. A parameter row is held for
// what is written to it, never for what it already held; and what is written is held to the law's own declaration
// (B25), which the write did not look at before.
// Synthetic: the fixture's own law is only what the strays are written against.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import type { JsonObject } from '../../src/lib/contracts.ts';
import { isJsonObject } from '../../src/lib/foundation.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	EMPLOYMENT,
	ENTITY,
	PARAMETERS,
	current,
	lawWith,
	pack,
	packTerms,
	ruleFixture,
	storedQuery,
	uuid,
	workspace
} from '../kit.ts';

const NOW = '2026-08-20T02:00:00.000Z';
/** What the stored law declares beside the fixture's own, and the one formula saved before a read had to be declared. */
const DECLARED = {
	employee_statutory_parameters: {
		properties: {
			permit: {
				type: 'object',
				additionalProperties: false,
				required: ['number'],
				properties: {
					number: { type: 'string', pattern: '^[A-Z]{2}[0-9]{4}$' },
					renewals: { type: 'integer', minimum: 0, maximum: 3 },
					granted_on: { type: ['string', 'null'], format: 'date' }
				}
			}
		}
	},
	entity_statutory_parameters: {
		type: 'object',
		additionalProperties: false,
		properties: { region: { type: 'string', enum: ['NORTH', 'SOUTH'] } }
	},
	allowance_catalog: {
		SUA: {
			eligibility: "return get(ctx.subject.employment, 'statutory_parameters.shoe_size', 0) > 40;"
		}
	}
} satisfies JsonObject;
/** The person and the company as stored: each with a parameter no law declares, one of them inside a declared one. */
const HELD = {
	residency_status: 'CITIZEN',
	marital_status: 'SINGLE',
	shoe_size: 42,
	permit: { number: 'AB1234', issuer: 'X' }
};
const base = pack(
	'ZZ',
	'Asia/Kuala_Lumpur',
	packTerms(3000),
	{ shoe_size: HELD.shoe_size, permit: HELD.permit },
	[],
	[]
);
const clean = lawWith(base, DECLARED);
/** The same law as someone saved it by hand: a block and a field no law has, from its first day. */
const loose = lawWith(base, {
	...DECLARED,
	notes: { by: 'someone' },
	leave_catalog: { NPL: { payed_share: '0' } }
});
/** A later change of it: a claim limit, beside a leave window nothing counts by. */
const LATER = { claim_catalog: { MEDICAL_CLAIM: { lookup: { annual_limit: 1100 } } } };
/** Another law of the workspace, with a stray of its own. */
const other = lawWith(ruleFixture('ZY'), {
	leave_catalog: { MEDICAL_LEAVE: { no_such_field: 1 } }
});
const seed = {
	...loose,
	jurisdiction: [
		...(loose.jurisdiction ?? []),
		...other.jurisdiction.map((row, index) => ({ ...row, id: uuid(8200 + index) }))
	],
	jurisdiction_change: [
		...(loose.jurisdiction_change ?? []),
		{
			id: uuid(8210),
			jurisdiction_code: 'ZZ',
			effective_from: '2026-06-01',
			law: { ...LATER, leave_catalog: { NPL: { lookup: { window: 'CALENDER_YEAR' } } } }
		},
		...other.jurisdiction_change.map((row, index) => ({ ...row, id: uuid(8220 + index) }))
	],
	entity_change: (base.entity_change ?? []).map((row) => ({
		...row,
		statutory_parameters: { headcount: 9 }
	}))
};

const refused = <A, E>(write: Effect.Effect<A, E>) => Effect.flip(write).pipe(Effect.map(String));
/** A change of a law from a day: an ordinary edit. */
const edit = (t: Kit, code: string, on: string, law: JsonObject) =>
	Effect.flatMap(t.as(t.admin), (admin) =>
		admin.act({
			'jurisdiction_change.create': [
				{ jurisdiction_code: code, effective_from: PlainDate.unsafe(on), law }
			]
		})
	);
const LIMIT = (limit: number) => ({
	claim_catalog: { MEDICAL_CLAIM: { lookup: { annual_limit: limit } } }
});
const reading = (row: string, parameter: string) => ({
	[row]: {
		eligibility: `return get(ctx.subject.employment, 'statutory_parameters.${parameter}', 0) > 0;`
	}
});

it.live(
	'a law stored with keys no law has: one refusal names them all, one edit clears them, and it is held for the parameters an edit reads, not those it already read',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			// one refusal, every stray of every day the edit reaches, each by its row and key
			const why = yield* refused(edit(t, 'ZZ', '2026-05-01', LIMIT(1200)));
			for (const stray of [
				/ZZ: notes is no part of a law\./,
				/leave_catalog: NPL\.payed_share is no part of a law\./,
				/leave_catalog: NPL\.lookup\.window must be "SERVICE_YEAR" \| "LIFETIME" \| "EVENT"\./
			])
				assert.match(why, stray);
			// and none of another law's: that law is refused for its own alone
			assert.doesNotMatch(why, /no_such_field/);
			const theirs = yield* refused(edit(t, 'ZY', '2026-05-01', LIMIT(1200)));
			assert.match(theirs, /leave_catalog: MEDICAL_LEAVE\.no_such_field is no part of a law\./);
			assert.doesNotMatch(theirs, /NPL|notes/);
			// one edit corrects them where they were written
			const { jurisdiction_change } = yield* storedQuery(t, {
				jurisdiction_change: { where: { jurisdiction_code: { eq: 'ZZ' } }, limit: 100 }
			});
			const [first, later] = jurisdiction_change.rows.toSorted((a, b) =>
				a.effective_from.localeCompare(b.effective_from)
			);
			const law = clean.jurisdiction_change?.[0]?.law;
			assert.ok(first !== undefined && later !== undefined && isJsonObject(law));
			yield* admin.act({
				'jurisdiction_change.update': [
					{ target: first, set: { law } },
					{ target: later, set: { law: LATER } }
				]
			});
			// and a stray is taken away from a day on by a change that names it as gone
			yield* edit(t, 'ZY', '2026-05-01', {
				leave_catalog: { MEDICAL_LEAVE: { no_such_field: null } }
			});
			// then an ordinary edit is taken, though the allowance still reads a parameter nothing declares
			yield* edit(t, 'ZZ', '2026-05-01', LIMIT(1200));
			// an edit is held for the undeclared parameter it brings: in another row, or in the same formula written again
			assert.match(
				yield* refused(
					edit(t, 'ZZ', '2026-09-01', { overtime_catalog: reading('OVERTIME', 'hat_size') })
				),
				/overtime_catalog: OVERTIME\.eligibility: reads statutory_parameters\.hat_size, which the law does not declare of a person/
			);
			assert.match(
				yield* refused(
					edit(t, 'ZZ', '2026-09-01', { allowance_catalog: reading('SUA', 'shoe_size') })
				),
				/allowance_catalog: SUA\.eligibility: reads statutory_parameters\.shoe_size/
			);
			// and for a declaration it takes away from under a formula it leaves as it was
			assert.match(
				yield* refused(
					edit(t, 'ZZ', '2026-09-01', {
						employee_statutory_parameters: { properties: { overtime_by_contract: null } }
					})
				),
				/overtime_catalog: OVERTIME\.eligibility: reads statutory_parameters\.overtime_by_contract/
			);
			// declared, the parameter may be read by whatever is written next
			yield* edit(t, 'ZZ', '2026-09-01', {
				employee_statutory_parameters: { properties: { shoe_size: { type: 'number' } } },
				allowance_catalog: reading('SUA', 'shoe_size')
			});
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live(
	'a parameter row stored with a key no law declares: an update is held for what it writes, and what the row already held stands',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const told = Effect.fnUntraced(function* (parameters: JsonObject) {
				const target = yield* current(
					t,
					'statutory_parameters',
					idOf('statutory_parameters', PARAMETERS)
				);
				return yield* admin.act({
					'statutory_parameters.update': [{ target, set: { parameters } }]
				});
			});
			// B25: what a write tells the law is what the law declares, a value written past the form included
			const dated = (parameters: JsonObject) =>
				admin.act({
					'statutory_parameters.create': [
						{
							employment_id: idOf('employment', EMPLOYMENT),
							effective_from: PlainDate.make('2026-09-01'),
							parameters
						}
					]
				});
			for (const [parameters, why] of [
				[{ marital_status: 'UNMARRIED' }, /marital_status must be one of SINGLE, MARRIED/],
				[{ hat_size: 7 }, /hat_size is not declared by the law/],
				[{ passport_number: 7 }, /passport_number must be string/],
				[{ work_authorisation_expires_on: 'soon' }, /work_authorisation_expires_on must be a date/],
				[{ permit: { renewals: 1 } }, /permit\.number is required/],
				[{ permit: { number: 'ab1' } }, /permit\.number must match/],
				[{ permit: { number: 'AB1234', renewals: 4 } }, /permit\.renewals must be at most 3/],
				[{ permit: { number: 'AB1234', renewals: 1.5 } }, /permit\.renewals must be integer/],
				[{ permit: { number: 'AB1234', office: 'X' } }, /permit\.office is not declared by the law/]
			] as const)
				assert.match(yield* refused(dated(parameters)), why);
			// another parameter is written, and two inside the declared one: the two the law does not name stand
			yield* told({ ...HELD, marital_status: 'MARRIED' });
			const married = {
				...HELD,
				marital_status: 'MARRIED',
				permit: { ...HELD.permit, renewals: 1, granted_on: null }
			};
			yield* told(married);
			// what the update writes is held to the declaration
			for (const [parameters, why] of [
				[{ ...married, shoe_size: 43 }, /shoe_size is not declared by the law/],
				[
					{ ...married, permit: { ...married.permit, issuer: 'Y' } },
					/permit\.issuer is not declared by the law/
				],
				[
					{ ...married, marital_status: 'UNMARRIED' },
					/marital_status must be one of SINGLE, MARRIED/
				],
				[
					{ ...married, permit: { ...married.permit, renewals: -1 } },
					/permit\.renewals must be at least 0/
				]
			] as const)
				assert.match(yield* refused(told(parameters)), why);
			// a new row that carries what stood, as a transfer's first row does, is held for what it changes alone
			assert.match(
				yield* refused(dated({ ...married, shoe_size: 44 })),
				/shoe_size is not declared by the law/
			);
			yield* dated({ ...married, marital_status: 'DIVORCED' });
			// and they are taken away by leaving them out
			yield* told({ residency_status: 'CITIZEN', marital_status: 'MARRIED' });

			const filed = Effect.fnUntraced(function* (set: JsonObject) {
				const { entity_change } = yield* storedQuery(t, {
					entity_change: { where: { entity_id: { eq: ENTITY } }, limit: 10 }
				});
				const [target] = entity_change.rows;
				assert.ok(target !== undefined);
				return yield* admin.act({ 'entity_change.update': [{ target, set }] });
			});
			// the company's own: a method and a declared parameter are written beside the one the law does not name
			yield* filed({ pay_methods: { overtime_hour_basis: 'CONTRACT_WEEKLY' } });
			yield* filed({ statutory_parameters: { headcount: 9, region: 'NORTH' } });
			assert.match(
				yield* refused(filed({ statutory_parameters: { headcount: 10, region: 'NORTH' } })),
				/headcount is not declared by the law/
			);
			assert.match(
				yield* refused(filed({ statutory_parameters: { headcount: 9, region: 'EAST' } })),
				/region must be one of NORTH, SOUTH/
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);
