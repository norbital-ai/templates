import { expect, it } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import type { DatabaseRequest, DatabaseResult } from '@norbital-ai/fuselage/engine';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { checkKingdee, reads } from '../src/integration/kingdee/check.js';
import { workspace } from './kit.js';
import { kingdeeFixture } from './kingdee-fixture.js';

const ACCOUNT = '11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222';
const everything = {
	creditPolicy: 'kis-org-credit-v1',
	...Object.fromEntries(
		[
			'creditAccount',
			'invoiceAnalysisAccount',
			'payablesAccount',
			'purchaseListingAccount',
			'receivablesAccount',
			'stockAvailabilityAccount',
			'stockLotCostAccount'
		].map((pin) => [pin, ACCOUNT])
	)
};
type Ctx = Parameters<typeof checkKingdee>[0];
/** A Kingdee whose tables stand as `moved` says, each at its first stamp otherwise. */
const kingdee = (moved: Readonly<Record<string, number>> = {}, over: object = {}) => {
	const asked: string[] = [];
	const ctx = Schema.decodeUnknownSync(
		Schema.declare<Ctx>((input): input is Ctx => typeof input === 'object' && input !== null)
	)({
		configuration: everything,
		today: '2026-12-22',
		request: (op: DatabaseRequest) => {
			const statement = op.op === 'call' ? String(op.arguments.stmt) : '';
			asked.push(statement);
			const tables = [...statement.matchAll(/SELECT '(\w+)' AS name/g)].map(([, name = '']) => ({
				name,
				stamp: `${moved[name] ?? 0}`
			}));
			return Effect.succeed({
				rows: [{ account: ACCOUNT, settled: 1, tables: JSON.stringify(tables), ...over }]
			});
		},
		...('today' in over || 'configuration' in over ? over : {})
	});
	return { ask: checkKingdee(ctx), asked };
};
const changed = (
	before: Readonly<Record<string, string>>,
	after: Readonly<Record<string, string>>
) =>
	Object.keys(after)
		.filter((feed) => before[feed] !== after[feed])
		.sort();

it.effect('one question tells which feeds have news: those that read a table that moved', () =>
	Effect.gen(function* () {
		const { ask, asked } = kingdee();
		const before = yield* ask;
		expect(asked).toHaveLength(1);
		expect(Object.keys(before).sort()).toEqual(Object.keys(reads).sort());
		expect(changed(before, yield* kingdee().ask)).toEqual([]);
		// a settlement method is read by itself, and joined to what names it
		expect(changed(before, yield* kingdee({ ICOrderAlter: 1 }).ask)).toEqual([
			'order_amendments.kingdee'
		]);
		expect(changed(before, yield* kingdee({ ICInventory: 1 }).ask)).toEqual([
			'source_lot_costs.kingdee',
			'stock_balance_history.days',
			'stock_snapshots.kingdee'
		]);
		// the day is news to every feed, and so is another database behind the same login
		expect(changed(before, yield* kingdee({}, { today: '2026-12-23' }).ask)).toEqual(
			Object.keys(reads).sort()
		);
		expect(changed(before, yield* kingdee({}, { account: 'restored' }).ask)).toEqual(
			Object.keys(reads).sort()
		);
	})
);

it.effect('while a Kingdee write is open nothing is vouched for, so every feed is read', () =>
	Effect.gen(function* () {
		expect(yield* kingdee({}, { settled: 0 }).ask).toEqual({});
	})
);

it.effect('a feed that is not set up is neither answered for nor its tables asked for', () =>
	Effect.gen(function* () {
		const { ask, asked } = kingdee({}, { configuration: {} });
		expect(Object.keys(yield* ask)).not.toContain('source_purchase_orders.kingdee');
		expect(asked[0]).not.toMatch(/ICExpenses|t_Balance|ICCreditObject/);
		expect(asked[0]).toMatch(/dbo\.SEOrder\b/);
	})
);

it.live('a quiet Kingdee is asked one question a round, and nothing more', () =>
	Effect.gen(function* () {
		const link = kingdeeFixture();
		let stamp = 1;
		const statements: string[] = [];
		const t = yield* workspace({
			source: (op): Effect.Effect<DatabaseResult, FacilityFailure> => {
				const statement = op.op === 'call' ? String(op.arguments.stmt) : '';
				statements.push(statement);
				// this Kingdee has never amended an order
				if (statement.includes('kingdee-order-amendments-checkpoint'))
					return Effect.succeed({
						rows: [
							{
								__key: 'alter',
								database_guid: ACCOUNT.slice(0, 36),
								recovery_fork_guid: ACCOUNT.slice(37),
								max_fid: '0',
								total_rows: '0',
								observed_at: '2026-10-10T00:00:00.000Z'
							}
						]
					});
				if (!statement.includes('kingdee-check')) return link.request(op);
				const tables = [...statement.matchAll(/SELECT '(\w+)' AS name/g)].map(([, name = '']) => ({
					name,
					stamp: name === 't_Item' ? `${stamp}` : '0'
				}));
				return Effect.succeed({
					rows: [{ account: ACCOUNT, settled: 1, tables: JSON.stringify(tables) }]
				});
			}
		});
		const round = Effect.gen(function* () {
			statements.length = 0;
			minute += 5;
			t.clock.set(new Date(Date.UTC(2026, 9, 10, 0, minute, 30)).toISOString());
			yield* t.run_due();
			return statements.map((statement) => /kingdee-[\w-]+/.exec(statement)?.[0] ?? statement);
		});
		let minute = 0;
		expect((yield* round).length).toBeGreaterThan(1);
		// until what the first rounds wrote here has been read through
		yield* round;
		yield* round;
		expect(yield* round).toEqual(['kingdee-check']);
		stamp = 2;
		expect((yield* round).length).toBeGreaterThan(1);
	})
);
