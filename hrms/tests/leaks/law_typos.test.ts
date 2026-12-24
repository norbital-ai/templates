import assert from 'node:assert/strict';
import { it } from 'vitest';
import type { JsonObject } from '../../src/lib/foundation.ts';
import { checkLaw } from '../../src/data/model/jurisdiction/service/configuration.ts';
import { lawsOf } from '../../src/data/model/jurisdiction/service/law.ts';
import { LAW, real, world } from '../lives/world.ts';
import { law } from './kit.ts';

// L12 (B24). The law was one open document. A basis nobody knows fell to another basis and changed pay in silence, and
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
	it(`L12: a law whose ${basis} basis is mistyped is refused`, () => {
		assert.throws(() => saved({ conversions }));
	});

const TOP_LEVEL: readonly (readonly [string, JsonObject])[] = [
	['its jurisdiction’s own', { code: 'XX', currency: 'USD', timezone: 'America/New_York' }],
	['unknown', { convertions: { proration: 'WORKING_DAYS' } }]
];
for (const [whose, patch] of TOP_LEVEL)
	it(`L12: a law change with a top-level key that is ${whose} is refused`, () => {
		assert.throws(() => saved(patch, '2026-03-01'));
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
