import assert from 'node:assert/strict';
import { it } from 'vitest';
import type { JsonObject } from '../../src/lib/foundation.ts';
import { checkLaw } from '../../src/data/model/jurisdiction/service/configuration.ts';
import { lawsOf } from '../../src/data/model/jurisdiction/service/law.ts';
import { LAW, real, world } from '../lives/world.ts';
import { law } from './kit.ts';

// L12 (B24). The law is one open document. A basis nobody knows falls to another basis and changes pay in silence, and
// a top-level key of a change lands in the settings, over the jurisdiction's own code, currency, zone and tax year:
// past the lock that keeps those once a run is closed. Saving a law folds it on each day it touches and checks it: that
// check refuses.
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
	it.fails(`L12: a law whose ${basis} basis is mistyped is refused`, () => {
		assert.throws(() => saved({ conversions }));
	});

const TOP_LEVEL: readonly (readonly [string, JsonObject])[] = [
	['its jurisdiction’s own', { code: 'XX', currency: 'USD', timezone: 'America/New_York' }],
	['unknown', { convertions: { proration: 'WORKING_DAYS' } }]
];
for (const [whose, patch] of TOP_LEVEL)
	it.fails(`L12: a law change with a top-level key that is ${whose} is refused`, () => {
		assert.throws(() => saved(patch, '2026-03-01'));
	});
