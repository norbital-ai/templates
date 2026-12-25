import assert from 'node:assert/strict';
import { it } from 'vitest';
import type { JsonObject } from '../../src/lib/foundation.ts';
import { checkLaw } from '../../src/data/model/jurisdiction/service/configuration.ts';
import { lawsOf } from '../../src/data/model/jurisdiction/service/law.ts';
import { LAW, real, world } from '../lives/world.ts';
import { law } from './kit.ts';

// The law was one open document. A basis nobody knows fell to another basis and changed pay in silence, and
// a top-level key of a change landed in the settings, over the jurisdiction's own code, currency, zone and tax year:
// past the lock that keeps those once a run is closed. Saving a law folds it on each day it touches and checks it
// against the law's one shape: that check refuses.
const saved = (patch: JsonObject, from?: string) => {
	const life = world(real);
	law(life, patch, from);
	const folded = lawsOf({
		jurisdiction: life.rows.jurisdiction ?? [],
		jurisdiction_change: life.rows.jurisdiction_change ?? []
	})(LAW, '2026-06-01');
	assert.ok(folded !== undefined);
	checkLaw(folded);
};

it('the fixture law passes the check a save makes', () => {
	saved({ conversions: { proration: 'WORKING_DAYS' } });
});

const MISTYPED: readonly (readonly [string, JsonObject])[] = [
	['day', { day: { basis: 'YAER' } }],
	['hour', { hour: { basis: 'CONTRACT_WEEKLEY' } }],
	['proration', { proration: 'CALENDER_DAYS' }]
];
for (const [basis, conversions] of MISTYPED)
	it(`a law whose ${basis} basis is mistyped is refused`, () => {
		assert.throws(() => saved({ conversions }));
	});

const TOP_LEVEL: readonly (readonly [string, JsonObject])[] = [
	['its jurisdiction’s own', { code: 'XX', currency: 'USD', timezone: 'America/New_York' }],
	['unknown', { convertions: { proration: 'WORKING_DAYS' } }]
];
for (const [whose, patch] of TOP_LEVEL)
	it(`a law change with a top-level key that is ${whose} is refused`, () => {
		assert.throws(() => saved(patch, '2026-03-01'));
	});

const DIVISORS: readonly (readonly [string, string, RegExp])[] = [
	['no formula', 'return (', /conversions: hour\.hours/],
	[
		'reads what a rate is not given',
		'return ctx.subtotals.BASIC;',
		/ctx\.subtotals is not available here/
	],
	[
		'reads a parameter the law does not declare',
		'return ctx.subject.employment.statutory_parameters.agreed_hours;',
		/hour\.hours: reads statutory_parameters\.agreed_hours, which the law does not declare/
	]
];
for (const [why, hours, message] of DIVISORS)
	it(`an hour divisor that is ${why} is refused`, () => {
		assert.throws(() => saved({ conversions: { hour: { basis: 'FIXED', hours } } }), { message });
	});

// A row has one shape too. A field no row has was kept and read by nothing; a leave window nobody counts by meant the
// calendar year; a share written as a number paid a whole day; a leave row could ask for a marital status nobody can be
// told as; a formula could read a statutory parameter no form offers; and a declaration could hold a keyword no write
// checks. Each is refused, by the row and the key.
const MISSHAPEN: readonly (readonly [string, JsonObject, RegExp])[] = [
	[
		'a field no row of its family has',
		{ leave_catalog: { NPL: { payed_share: '0' } } },
		/leave_catalog: NPL\.payed_share is no part of a law/
	],
	[
		'a leave window nothing counts by',
		{ leave_catalog: { NPL: { lookup: { window: 'CALENDER_YEAR' } } } },
		/leave_catalog: NPL\.lookup\.window must be "SERVICE_YEAR" \| "LIFETIME" \| "EVENT"/
	],
	[
		'a leave share that is no text',
		{ leave_catalog: { NPL: { paid_share: 0 } } },
		/leave_catalog: NPL\.paid_share must be string/
	],
	[
		'a leave row for a marital status it does not declare',
		{ leave_catalog: { NPL: { lookup: { eligibility: { marital_status: 'UNMARRIED' } } } } },
		/leave_catalog: NPL\.lookup\.eligibility\.marital_status must be one of SINGLE, MARRIED/
	],
	[
		'a formula that reads a statutory parameter it does not declare of a person',
		{
			allowance_catalog: {
				SUA: {
					eligibility:
						"const told = get(ctx.subject.employment, 'statutory_parameters', {});\nreturn get(told, 'shoe_size', 0) > 40;"
				}
			}
		},
		/allowance_catalog: SUA\.eligibility: reads statutory_parameters\.shoe_size, which the law does not declare of a person/
	],
	[
		'a formula that reads a statutory parameter it does not declare of a company',
		{
			allowance_catalog: {
				SUA: { eligibility: 'return ctx.subject.employer.statutory_parameters.remote === true;' }
			}
		},
		/allowance_catalog: SUA\.eligibility: reads statutory_parameters\.remote, which the law does not declare of a company/
	],
	[
		'a declaration in a keyword no write checks',
		{
			employee_statutory_parameters: { properties: { nickname: { type: 'string', maxWords: 2 } } }
		},
		/employee_statutory_parameters\.properties\.nickname\.maxWords is no part of a law/
	]
];
for (const [what, patch, why] of MISSHAPEN)
	it(`B24: a law with ${what} is refused`, () => {
		assert.throws(() => saved(patch, '2026-03-01'), why);
	});

// A formula a run could not work out saved, and failed when payroll was closed; one that read what its row never
// declared failed only on the day its rule first applied. The save holds a formula to the one list its run knows.
const eligibility = (source: string): JsonObject => ({
	allowance_catalog: { SUA: { eligibility: source } }
});
const rule = (stated: JsonObject): JsonObject => ({
	registered_rule: {
		ONE_TASK: {
			description: 'A synthetic rule.',
			target_collection: 'claim_catalog_entry',
			events: ['create'],
			...stated
		}
	}
});
const OF_THE_COMPANY = {
	obligation: { where: { entity_id: { eq: { var: 'ctx.entry.entity_id' } } } }
};

it('a formula that reads what its row is given passes', () => {
	saved(eligibility('return ctx.subtotals.BASIC >= 0;'), '2026-03-01');
	saved(
		rule({ reads: OF_THE_COMPANY, validate: 'return ctx.reads.obligation.length === 0;' }),
		'2026-03-01'
	);
});

const UNWORKABLE: readonly (readonly [string, JsonObject, RegExp])[] = [
	[
		'a method no formula has',
		eligibility("return 'A'.toLowerCase() === 'a';"),
		/SUA\.eligibility: Method toLowerCase is unavailable/
	],
	[
		'a function no formula has',
		eligibility('return Math.pow(2, 2) === 4;'),
		/SUA\.eligibility: Math\.pow is not available here/
	],
	[
		'an operator no formula has',
		eligibility('return 2 ** 2 === 4;'),
		/SUA\.eligibility: Operator \*\* is unavailable/
	],
	[
		'what its family is not given',
		eligibility('return ctx.entry.amount > 0;'),
		/SUA\.eligibility: ctx\.entry is not available here/
	],
	[
		'an unknown subtotal',
		eligibility('return ctx.subtotals.NOPE > 0;'),
		/SUA\.eligibility: ctx\.subtotals\.NOPE is a forward or unknown subtotal/
	],
	[
		'a constant that is not there',
		eligibility('return ctx.lookup.nope > 0;'),
		/SUA\.eligibility: reads ctx\.lookup\.nope, which is missing/
	],
	[
		'a read its row does not declare',
		rule({ reads: OF_THE_COMPANY, validate: 'return ctx.reads.obligations.length === 0;' }),
		/ONE_TASK\.validate: ctx\.reads\.obligations is no read the row declares/
	],
	[
		'a read that names what no read is given',
		rule({
			reads: { obligation: { where: { entity_id: { eq: { var: 'ctx.lookup.company' } } } } },
			validate: 'return ctx.reads.obligation.length === 0;'
		}),
		/ONE_TASK\.reads: ctx\.lookup is not available here/
	],
	[
		'a read without a key',
		rule({
			reads: { obligation: { where: { title: { eq: 'A task' } } } },
			validate: 'return ctx.reads.obligation.length === 0;'
		}),
		/ONE_TASK: obligation: a registered read needs a key/
	],
	['a rule without its formula', rule({}), /ONE_TASK\.validate is missing/]
];
for (const [what, patch, why] of UNWORKABLE)
	it(`a law that names ${what} is refused`, () => {
		assert.throws(() => saved(patch, '2026-03-01'), why);
	});
