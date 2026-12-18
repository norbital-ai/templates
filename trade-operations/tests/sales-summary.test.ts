import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import { salesSummary, salesSummaryRead } from '../src/lib/sales-summary.js';
import { Trade, committed, draft, shared } from './kit.js';
import { fixtureId } from './test-runtime.js';

const day = { from: PlainDate.unsafe('2026-10-06'), until: PlainDate.unsafe('2026-10-07') };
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

				const summary = (range: typeof day | null) =>
					as
						.query(salesSummaryRead(range))
						.pipe(Effect.map((answer) => salesSummary(answer, 'en')));
				const figures = ({
					orders,
					quantity,
					revenue,
					models
				}: ReturnType<typeof salesSummary>) => ({
					orders,
					quantity: quantity.map((total) => [total.quantity, total.unit]),
					revenue: revenue.map((total) => [total.revenue, total.currency]),
					models: models.map((row) => [row.model, row.quantity, row.revenue])
				});
				// kilograms read as tonnes, as every quantity on the pages does
				expect(figures(yield* summary(day))).toEqual({
					orders: 2,
					quantity: [['0.02', 'MT']],
					revenue: [['43.6', 'SGD']],
					models: [['Resin A', '0.02', '43.6']]
				});
				expect(figures(yield* summary(null))).toMatchObject({
					orders: 3,
					quantity: [['0.03', 'MT']]
				});
			})
	);

	test.effect('a salesperson is told of their own orders only', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const sales = t.member(['sales']);
			const on = { from: PlainDate.unsafe('2026-10-08'), until: PlainDate.unsafe('2026-10-09') };
			yield* draft(t, 'sales', fixtureId('sys_user', sales.id), '2026-10-08');
			yield* draft(t, 'sales', undefined, '2026-10-08');
			const told = (as: Effect.Success<ReturnType<typeof t.as>>) =>
				as
					.query(salesSummaryRead(on))
					.pipe(Effect.map((answer) => salesSummary(answer, 'en').orders));
			expect(yield* told(yield* t.as(sales))).toBe(1);
			expect(yield* told(yield* t.as(t.admin))).toBe(2);
		})
	);
});
