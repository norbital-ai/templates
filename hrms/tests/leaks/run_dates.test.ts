// The day a run is worked out or closed on: a day that has not come yet in a month still open, and the day an off-cycle
// run pays.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { books } from '../books.ts';
import {
	ENTITY,
	WORK,
	lawWith,
	pack,
	packTerms,
	storedQuery,
	uuid,
	workspace,
	Company
} from '../kit.ts';
import { closed, dates, ownLines, run, settled } from '../pay_kit.ts';

const ZONE = 'Asia/Kuala_Lumpur';
// May on the roster, every weekday: clocked on the 1st and the 5th, missed on the 4th, and not yet come after that
const may = pack(
	'ZX',
	ZONE,
	packTerms(3000),
	{},
	dates('2026-05')
		.filter((date) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()))
		.map((date) => ({
			date,
			shift: WORK,
			hours: ['2026-05-01', '2026-05-05'].includes(date) ? 8 : 0
		})),
	[]
);
// a levy on pay beyond the ordinary wages, doubled from 2027
const levied = lawWith(pack('ZX', ZONE, packTerms(3000), {}, [], []), {
	statutory_contribution_catalog: {
		LEVY: {
			kind: 'CONTRIBUTION',
			depends_on: [],
			subtotal: 'NET',
			employer_cost_subtotal: 'NET',
			lookup: { rate: 0.1 },
			employee_amount:
				'return (ctx.subtotals.ADDITIONAL_WAGES - ctx.subtotals.ORDINARY_WAGES) * ctx.lookup.rate;',
			employer_amount: 'return 0;',
			balance_window: 'MONTH',
			description: 'A share of what is paid beyond the ordinary wages.'
		}
	}
});
const doubled = {
	...levied,
	jurisdiction_change: [
		...(levied.jurisdiction_change ?? []),
		{
			id: uuid(9801),
			jurisdiction_code: 'ZX',
			effective_from: '2027-01-01',
			law: { statutory_contribution_catalog: { LEVY: { lookup: { rate: 0.2 } } } }
		}
	]
};

it.live(
	'B7: a draft of a month still open docks the day that was missed, and none that has not come yet',
	() =>
		Effect.gen(function* () {
			const t = yield* Company;
			const docked = ownLines(t, '2026-05').pipe(Effect.map((lines) => lines['PRORATED/EMPLOYEE']));
			yield* run(t, '2026-05');
			assert.equal(yield* docked, -96.77);
			// two nights on nobody has written anything: the 6th was missed too, and the 7th is not over
			t.clock.set('2026-05-07T02:00:00.000Z');
			yield* t.run_due();
			yield* settled(t);
			assert.equal(yield* docked, -193.54);
		}).pipe(Effect.provide(books({ seed: may, now: '2026-05-05T12:00:00.000Z' })))
);

it.live('a day that turns while the run is being written goes through it all the same', () =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		yield* run(t, '2026-05');
		// the run is written again and again until the day has read it and asked for it once
		const written = t.db
			.write({ text: `UPDATE payroll_run SET revision = revision + 1`, params: [] })
			.pipe(
				Effect.andThen(
					t.db.value(Schema.Int, {
						text: `SELECT count(*)::int FROM sys_run WHERE automation = 'payroll_day' AND state <> 'running'`,
						params: []
					})
				),
				Effect.repeat({ until: (asked) => asked > 0 })
			);
		t.clock.set('2026-05-07T02:00:00.000Z');
		yield* Effect.all([t.run_due(), written], { concurrency: 'unbounded' });
		// the most a try waits: half as long again as its ten seconds
		t.clock.advance('15s');
		yield* settled(t);
		assert.equal((yield* ownLines(t, '2026-05'))['PRORATED/EMPLOYEE'], -193.54);
	}).pipe(Effect.provide(workspace({ seed: may, now: '2026-05-05T12:00:00.000Z' })))
);

it.live(
	'L16: an off-cycle run made in December and closed in January is charged under January’s law',
	() =>
		Effect.gen(function* () {
			const t = yield* Company;
			const admin = yield* t.as(t.admin);
			yield* admin.act({
				'adhoc_catalog_entry.create': [
					{
						entity_id: ENTITY,
						employment_id: idOf('employment', uuid(6)),
						catalog_code: 'BONUS',
						description: 'Bonus',
						quantity: '1000',
						incurred_on: PlainDate.make('2026-12-30')
					}
				]
			});
			const { adhoc_catalog_entry } = yield* storedQuery(t, {
				adhoc_catalog_entry: { limit: 1 }
			});
			const made = yield* admin.act({
				'payroll_run.create': [
					{
						entity_id: ENTITY,
						period: '2026-12',
						kind: 'OFF_CYCLE',
						adhoc: adhoc_catalog_entry.rows
					}
				]
			});
			yield* settled(t);
			const [early] = made.records;
			assert.ok(early !== undefined);
			t.clock.set('2027-01-05T02:00:00.000Z');
			yield* closed(t, { id: idOf('payroll_run', early.id) });
			assert.equal((yield* ownLines(t, '2026-12'))['LEVY/EMPLOYEE'], -200);
		}).pipe(Effect.provide(books({ seed: doubled, now: '2026-12-30T02:00:00.000Z' })))
);
