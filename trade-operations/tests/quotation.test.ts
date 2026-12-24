import { PlainDate } from '@norbital-ai/fuselage';
import { sameDecimal } from './test-runtime.js';
import { Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import { confirm, draft, PRODUCT, SETTINGS, shared, Trade, NET60 } from './kit.js';
import { documentOf } from './reads.js';
import { businessRows } from './business-source.js';
import { committed } from '@norbital-ai/fuselage-cli/test';
// the floor test turns the refuse rule on for the whole workspace, so it runs last
layer(shared(), { excludeTestServices: true })('quotations and floors', (test) => {
	test.effect('a quotation syncs as the same order and line records', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			const own = yield* draft(t);
			const before = (yield* as.query({ orders: { where: { id: { eq: own.order } }, limit: 1 } }))
				.orders.rows[0];
			expect(before?.linked).toBe(false);
			committed(
				yield* as.act({
					'orders.update': [
						{
							target: yield* t.target('orders', own.order),
							set: { payment_terms: NET60, ordered_on: PlainDate.make('2026-08-31') }
						}
					]
				})
			).of('orders');
			committed(
				yield* as.act({
					'order_lines.update': [
						{ target: yield* t.target('order_lines', own.line), set: { unit_price: '3' } }
					]
				})
			).of('order_lines');
			committed(
				yield* as.act({
					'commercial_settings.update': [
						{
							target: yield* t.target('commercial_settings', SETTINGS),
							set: { validity_months: 6 }
						}
					]
				})
			).of('commercial_settings');
			// quotation preview prints the saved terms regardless of link state
			const quoted = yield* documentOf(as, { order: own.order, mode: 'quotation' });
			expect(quoted.reference).toBe(before?.number);
			expect(quoted.filename).toMatch(/-(quotation|draft)\.pdf$/);
			expect(quoted.html).toContain('Net 60');
			// six months from the order date, at the end of a shorter month
			expect(quoted.html).toContain('2027-02-28');
			yield* confirm(t, own.order);
			const after = (yield* as.query({ orders: { where: { id: { eq: own.order } }, limit: 1 } }))
				.orders.rows[0];
			expect(after).toMatchObject({
				id: before?.id,
				number: before?.number,
				linked: true,
				payment_terms: NET60
			});
			expect(
				(yield* as.query({ order_lines: { where: { order: { eq: own.order } } } })).order_lines.rows
			).toMatchObject([{ id: own.line }]);
		})
	);

	test.effect(
		'a line keeps the floor in force on its order date; the refuse rule holds the sync',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const warehouse = (yield* as.query({
					warehouses: { where: { external_code: { eq: 'WEST' } }, limit: 1 }
				})).warehouses.rows[0];
				const group = warehouse?.group_code;
				if (!warehouse || !group) throw new Error('Fixture warehouse group missing');
				const { order, line } = yield* draft(t, 'sales', undefined, '2026-08-01', warehouse.id);
				const other = (yield* as.query({ products: { where: { id: { ne: PRODUCT } }, limit: 1 } }))
					.products.rows[0];
				if (!other) throw new Error('Second fixture product missing');
				yield* businessRows(
					t,
					'stock_snapshots',
					[
						{ product_code: 'RESIN-A', external_code: 'own-lot' },
						{ product_code: other.external_code, external_code: 'other-lot' }
					].map((row) => ({
						...row,
						warehouse_code: 'WEST',
						lot_number: row.external_code,
						currency: 'SGD',
						unit: 'kg',
						on_hand: '10',
						as_of: '2026-08-01T00:00:00Z'
					}))
				);
				committed(
					yield* as.act({
						'pricing_floors.create': ['2026-07-01', '2026-08-02'].map((day, index) => ({
							product: PRODUCT,
							currency: 'SGD' as const,
							unit: 'kg',
							group_code: group,
							effective_on: PlainDate.unsafe(day),
							floor_price: index === 0 ? '3.27' : '5.45',
							tax_inclusive: true,
							tax_rate: '9'
						}))
					})
				).of('pricing_floors');
				committed(
					yield* as.act({
						'commercial_settings.update': [
							{
								target: yield* t.target('commercial_settings', SETTINGS),
								set: { floor_rule: 'refuse' }
							}
						]
					})
				).of('commercial_settings');
				// the line was priced before the floor existed; the sync checks the floor in force now
				expect(
					yield* Effect.flip(
						as.act({
							'orders.update': [{ target: yield* t.target('orders', order), set: { linked: true } }]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.floor_below' });
				committed(
					yield* as.act({
						'order_lines.update': [
							{ target: yield* t.target('order_lines', line), set: { unit_price: '4' } }
						]
					})
				).of('order_lines');
				yield* confirm(t, order);
				const priced = (yield* as.query({ order_lines: { where: { id: { eq: line } }, limit: 1 } }))
					.order_lines.rows[0];
				// the 2026-07-01 floor, net of its 9% tax: the 2026-08-02 one is after the order date
				expect(sameDecimal(priced?.floor_net, '3')).toBe(true);
				expect(priced?.floor_on).toBe('2026-07-01');
			})
	);
});
