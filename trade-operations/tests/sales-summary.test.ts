import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import {
	salesBy,
	salesLinesRead,
	salesTotals,
	salesTotalsRead,
	type SalesGroup
} from '../src/lib/sales-summary.js';
import { CUSTOMER, PRODUCT, Trade, committed, draft, shared } from './kit.js';
import { fixtureId } from './test-runtime.js';

const range = (from: string, until: string) => ({
	from: PlainDate.unsafe(from),
	until: PlainDate.unsafe(until)
});
// each `draft` is 10 kg of the test resin at 2.00 with 9% tax: 0.01 tonnes for 21.80

layer(shared(), { excludeTestServices: true })('sales summary', (test) => {
	test.effect(
		'a period counts every sales order written in it, a closed one too, and never a voided one',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const kingdee = (order: string, status: 'issued' | 'void', closed: boolean) =>
					t.db.write({
						text: 'UPDATE orders SET kingdee = $1::jsonb WHERE id = $2',
						params: [
							JSON.stringify({
								fid: order,
								reference: order,
								status,
								closed,
								version: '1',
								exchange_rate: '1'
							}),
							order
						]
					});
				yield* draft(t, 'sales', undefined, '2026-10-05');
				yield* draft(t, 'sales', undefined, '2026-10-06');
				yield* kingdee((yield* draft(t, 'sales', undefined, '2026-10-06')).order, 'issued', true);
				yield* kingdee((yield* draft(t, 'sales', undefined, '2026-10-06')).order, 'void', false);
				const archived = yield* draft(t, 'sales', undefined, '2026-10-06');
				committed(
					'orders',
					yield* as.act({
						'orders.update': [
							{ target: yield* t.at('orders', archived.order), set: { archived: true } }
						]
					})
				);
				yield* draft(t, 'purchasing', undefined, '2026-10-06');

				const totals = (within: Parameters<typeof salesTotalsRead>[0]) =>
					as.query(salesTotalsRead(within)).pipe(Effect.map((answer) => salesTotals(answer, 'en')));
				// kilograms read as tonnes, as every quantity on the pages does
				expect(yield* totals(range('2026-10-06', '2026-10-07'))).toEqual({
					orders: 2,
					quantity: [{ unit: 'MT', quantity: '0.02' }],
					revenue: [{ currency: 'SGD', revenue: '43.6' }]
				});
				// with neither side given, every sale
				expect(yield* totals({ from: null, until: null })).toMatchObject({
					orders: 3,
					quantity: [{ unit: 'MT', quantity: '0.03' }]
				});
			})
	);

	test.effect('the same sales count by product, customer, salesperson or day', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			const seller = fixtureId('sys_user', t.member(['sales']).id);
			const other = fixtureId('sys_user', t.member(['sales']).id);
			yield* draft(t, 'sales', other, '2026-10-12');
			yield* draft(t, 'sales', seller, '2026-10-12');
			yield* draft(t, 'sales', seller, '2026-10-13');
			const week = range('2026-10-12', '2026-10-19');
			const lines = yield* as.query(salesLinesRead(week));
			const by = (group: SalesGroup) =>
				salesBy(lines, group, 'en').rows.map((row) => [row.key, row.orders, row.quantity]);

			expect(by('model')).toEqual([[PRODUCT, 3, '0.03']]);
			expect(by('customer')).toEqual([[CUSTOMER, 3, '0.03']]);
			// the most sold first
			expect(by('salesperson')).toEqual([
				[seller, 2, '0.02'],
				[other, 1, '0.01']
			]);
			// days in their order
			expect(by('date')).toEqual([
				['2026-10-12', 2, '0.02'],
				['2026-10-13', 1, '0.01']
			]);
			// however it is counted, it adds up to what the list's totals say
			expect(salesBy(lines, 'date', 'en').totals).toEqual(
				salesTotals(yield* as.query(salesTotalsRead(week)), 'en')
			);
			expect(salesBy(lines, 'model', 'en').rows[0]).toMatchObject({
				name: 'Resin A',
				unit: 'MT',
				currency: 'SGD',
				revenue: '65.4'
			});
		})
	);

	test.effect('a salesperson is told of their own orders only', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const sales = t.member(['sales']);
			const on = range('2026-10-08', '2026-10-09');
			yield* draft(t, 'sales', fixtureId('sys_user', sales.id), '2026-10-08');
			yield* draft(t, 'sales', undefined, '2026-10-08');
			const told = (as: Effect.Success<ReturnType<typeof t.as>>) =>
				Effect.all([as.query(salesTotalsRead(on)), as.query(salesLinesRead(on))]).pipe(
					Effect.map(([totals, lines]) => [
						salesTotals(totals, 'en').orders,
						salesBy(lines, 'customer', 'en').rows.map((row) => row.orders)
					])
				);
			expect(yield* told(yield* t.as(sales))).toEqual([1, [1]]);
			expect(yield* told(yield* t.as(t.admin))).toEqual([2, [2]]);
		})
	);
});
