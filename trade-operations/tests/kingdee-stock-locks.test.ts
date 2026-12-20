import { expect, it as test } from '@effect/vitest';
import { BigDecimal, Effect, Schema } from 'effect';
import { PlainDate } from '@norbital-ai/fuselage';
import { DatabaseRequest } from '@norbital-ai/fuselage/engine';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import type { DatabaseContext } from '../src/integration/kingdee/polling.js';
import {
	planLocks,
	stockLocksReadSql,
	stockLocksWriteSql,
	syncStockLocks,
	type StockLock
} from '../src/integration/kingdee/stock-locks.js';
import { formatQty } from '../src/lib/quantities.js';
import { businessRows } from './business-source.js';
import { workspace } from './kit.js';
import { kingdeeFixture, kingdeeSale } from './kingdee-fixture.js';
import { WEST } from './stock-kit.js';
import { fixtureId } from './test-runtime.js';

const quantity = (text: string) => BigDecimal.fromStringUnsafe(text);
const lot = (name: string, held: string, warehouse = '10') => ({
	item: '7',
	warehouse,
	place: '0',
	lot: name,
	quantity: quantity(held)
});
const entry = (order: string, ratio = '1') => ({
	order,
	entry: '1',
	item: '7',
	ratio: quantity(ratio)
});
const want = (order: string, held: string, warehouses = ['10']) => ({
	order,
	entry: '1',
	quantity: held,
	warehouses
});
const rows = (locks: readonly StockLock[]) =>
	locks.map((lock) => `${lock.order} ${lock.warehouse}/${lock.lot} ${formatQty(lock.quantity)}`);

test('each reservation is locked on the free part of its region`s lots, the same way every time', () => {
	const held = {
		entries: [entry('1'), entry('2')],
		lots: [lot('B', '50'), lot('A', '30')],
		locks: []
	};
	const plan = planLocks([want('2', '40'), want('1', '60')], held);
	// 30 of lot A and 30 of lot B for the first, and what is left of lot B for the second
	expect(rows(plan.put)).toEqual(['1 10/A 30', '1 10/B 30', '2 10/B 20']);
	expect(plan.unlocked).toEqual([{ order: '2', entry: '1' }]);

	// what Kingdee already holds as asked is left alone, and what differs is put right
	const settled = planLocks([want('1', '60')], {
		...held,
		locks: [
			{ ...lot('A', '30'), order: '1', entry: '1' },
			{ ...lot('B', '20'), order: '1', entry: '1' },
			{ ...lot('B', '5'), order: '9', entry: '1' }
		]
	});
	expect(rows(settled.put)).toEqual(['1 10/B 30']);
	// a lock on a row that reserves nothing here is taken off: a release, a date that passed, or one made by hand
	expect(rows(settled.remove)).toEqual(['9 10/B 5']);
});

test('a lock stays inside the region, counts in the product`s base unit, and ends with its reservation', () => {
	// only the lot in the order's own region is locked
	expect(
		rows(
			planLocks([want('1', '60')], {
				entries: [entry('1')],
				lots: [lot('A', '500', '99'), lot('B', '60')],
				locks: []
			}).put
		)
	).toEqual(['1 10/B 60']);
	// an SO row in tonnes locks kilograms
	expect(
		rows(
			planLocks([want('1', '0.06')], {
				entries: [entry('1', '1000')],
				lots: [lot('A', '100')],
				locks: []
			}).put
		)
	).toEqual(['1 10/A 60']);
	// an SO row Kingdee no longer holds keeps no lock
	const gone = planLocks([want('1', '60')], {
		entries: [],
		lots: [lot('A', '100')],
		locks: [{ ...lot('A', '60'), order: '1', entry: '1' }]
	});
	expect([rows(gone.put), rows(gone.remove)]).toEqual([[], ['1 10/A 60']]);
});

test.effect('one read of what Kingdee holds, and one write of what differs', () =>
	Effect.gen(function* () {
		const asked: { readonly stmt: unknown; readonly document: unknown }[] = [];
		const row = (kind: string, values: Record<string, string | null>) => ({
			kind,
			order_id: null,
			entry_id: null,
			item_id: null,
			warehouse_id: null,
			place_id: null,
			lot: null,
			quantity: null,
			...values
		});
		const kingdee = (locked: string | null): DatabaseContext => ({
			request: (op) =>
				Effect.sync(() => {
					// the host admits a request by its own rules: what it would refuse fails here
					Schema.decodeUnknownSync(DatabaseRequest)(op);
					const sent = op.op === 'call' ? (op.arguments ?? {}) : {};
					asked.push({ stmt: sent['stmt'], document: sent['document'] });
					return {
						rows:
							sent['stmt'] === stockLocksReadSql
								? [
										row('setting', { quantity: '1' }),
										row('entry', { order_id: '1', entry_id: '1', item_id: '7', quantity: '1' }),
										row('lot', {
											item_id: '7',
											warehouse_id: '10',
											place_id: '0',
											lot: 'A',
											quantity: '100'
										}),
										...(locked === null
											? []
											: [
													row('lock', {
														order_id: '1',
														entry_id: '1',
														item_id: '7',
														warehouse_id: '10',
														place_id: '0',
														lot: 'A',
														quantity: locked
													})
												])
									]
								: [{ refused: 0 }]
					};
				})
		});
		const target = { account: 'account', branch: '0' };
		expect(yield* syncStockLocks(kingdee(null), target, [want('1', '60')])).toEqual({
			switched_on: true,
			unlocked: 0,
			refused: 0
		});
		expect(asked.map(({ stmt }) => stmt)).toEqual([stockLocksReadSql, stockLocksWriteSql]);
		expect(asked[1]?.document).toBe(
			'<locks><lock remove="0" order="1" entry="1" item="7" warehouse="10" place="0" lot="A" quantity="60"/></locks>'
		);
		// Kingdee holds it as asked: nothing is written
		asked.length = 0;
		yield* syncStockLocks(kingdee('60'), target, [want('1', '60')]);
		expect(asked.map(({ stmt }) => stmt)).toEqual([stockLocksReadSql]);
		// the reservation is released: its lock comes off
		asked.length = 0;
		yield* syncStockLocks(kingdee('60'), target, []);
		expect(asked[1]?.document).toBe(
			'<locks><lock remove="1" order="1" entry="1" item="7" warehouse="10" place="0" lot="A" quantity="60"/></locks>'
		);
	})
);

test.live(
	'a reservation reaches Kingdee as it is made, and each read puts right what moved there',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const asked: string[] = [];
			/** The lock Kingdee holds on the one lot. */
			let locked = '0';
			let holder = '';
			const locks = (op: Parameters<typeof fixture.request>[0]) => {
				const sent = op.op === 'call' ? (op.arguments ?? {}) : {};
				const document = String(sent['document']);
				if (sent['stmt'] === stockLocksWriteSql) {
					asked.push(document);
					[, holder = '', locked = '0'] =
						/remove="0" order="(\d+)".* quantity="([0-9.]+)"/.exec(document) ?? [];
					return { rows: [{ refused: 0 }] };
				}
				if (sent['stmt'] !== stockLocksReadSql) return null;
				const none = { order_id: null, entry_id: null, item_id: null, warehouse_id: null };
				const at = { item_id: '301', warehouse_id: 'WEST', place_id: '0', lot: 'A' };
				const nowhere = { ...none, place_id: null, lot: null };
				const order = /order="(\d+)" entry="1"/.exec(document)?.[1];
				const entry = { ...nowhere, order_id: order ?? null, entry_id: '1', item_id: '301' };
				return {
					rows: [
						{ kind: 'setting', ...nowhere, quantity: '1' },
						...(order ? [{ kind: 'entry', ...entry, quantity: '1' }] : []),
						{ kind: 'lot', ...none, ...at, quantity: '50' },
						...(locked === '0'
							? []
							: [{ kind: 'lock', ...at, order_id: holder, entry_id: '1', quantity: locked }])
					]
				};
			};
			const t = yield* workspace({
				source: (op) => {
					const answer = locks(op);
					return answer ? Effect.succeed(answer) : fixture.request(op);
				}
			});
			const as = yield* t.as(t.admin);
			const sale = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			yield* t.pull('orders');
			yield* t.pull('order_lines');
			yield* businessRows(t, 'stock_snapshots', [
				{
					external_code: 'lot-a',
					product_code: '301',
					warehouse_code: 'WEST',
					lot_number: 'A',
					unit: 'kg',
					on_hand: '50',
					as_of: t.clock.now()
				}
			]);
			yield* t.db.write({
				text: "UPDATE sys_integration SET status = status || jsonb_build_object('observed',$1::jsonb) WHERE integration = 'kingdee'",
				params: [
					JSON.stringify({ [feeds.stock]: t.clock.now(), [feeds.commitments]: t.clock.now() })
				]
			});
			yield* as.act({
				'orders.update': [
					{
						target: yield* t.at('orders', sale.order),
						set: { warehouse: WEST, estimated_delivery_date: PlainDate.make('2026-10-20') }
					}
				]
			});
			yield* t.deliver();
			const reserve = (reserved: string) =>
				Effect.gen(function* () {
					yield* as.act({
						'order_lines.update': [
							{ target: yield* t.at('order_lines', sale.line), set: { reserved } }
						]
					});
					yield* t.deliver();
				});
			// switched off: Kingdee is never asked
			yield* reserve('4');
			expect(asked).toEqual([]);

			yield* as.act({
				'sys_integration.update': [
					{
						target: { id: fixtureId('sys_integration', 'kingdee') },
						set: { configuration: { ...fixture.configuration(), stockLocks: true } }
					}
				]
			});
			yield* reserve('6');
			expect(locked).toBe('6');
			// someone took it off in Kingdee: the next read puts it back, and the one after finds nothing to do
			locked = '0';
			yield* t.pull('order_lines');
			expect(locked).toBe('6');
			const written = asked.length;
			yield* t.pull('order_lines');
			expect(asked).toHaveLength(written);
			// its day has passed: the reservation counts for nothing, so the lock comes off
			t.clock.set('2026-10-21T00:00:30Z');
			yield* t.pull('order_lines');
			expect(locked).toBe('0');
		})
);
