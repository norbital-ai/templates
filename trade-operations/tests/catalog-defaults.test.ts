import type { Row } from '@norbital-ai/fuselage';
import { decimalText } from './test-runtime.js';
import { Effect } from 'effect';
import { expect, it as test } from '@effect/vitest';
import { CUSTOMER, SUPPLIER, PRODUCT, workspace, NET30 } from './kit.js';
import { committed } from '@norbital-ai/fuselage-cli/test';
test.live(
	'a line takes the product tax rate, keeps an explicit zero, and always needs a price',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const as = yield* t.as(t.admin);
			const make = (
				direction: 'sales' | 'purchasing',
				currency: Row<'orders'>['currency'] = 'SGD'
			) =>
				as.act({
					'orders.create': [
						{
							direction,
							party: direction === 'sales' ? CUSTOMER : SUPPLIER,
							currency,
							payment_terms: NET30
						}
					]
				});
			const order = committed(yield* make('sales')).of('orders').id;
			const line = committed(
				yield* as.act({
					'order_lines.create': [{ order, product: PRODUCT, quantity: '10', unit_price: '2' }]
				})
			).of('order_lines').id;
			expect(
				(yield* as.query({ order_lines: { where: { id: { eq: line } }, limit: 1 } })).order_lines
					.rows[0]
			).toMatchObject({
				tax_rate: decimalText('9'),
				total: decimalText('21.80')
			});
			const zero = committed(
				yield* as.act({
					'order_lines.create': [
						{
							order,
							product: PRODUCT,
							quantity: '1',
							unit_price: '2',
							tax_rate: '0'
						}
					]
				})
			).of('order_lines').id;
			expect(
				(yield* as.query({ order_lines: { where: { id: { eq: zero } }, limit: 1 } })).order_lines
					.rows[0]
			).toMatchObject({
				tax_rate: decimalText('0'),
				total: decimalText('2.00')
			});
			const purchase = committed(yield* make('purchasing')).of('orders').id;
			expect(
				yield* Effect.flip(
					as.act({
						'order_lines.create': [
							{
								order: purchase,
								product: PRODUCT,
								quantity: '1'
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.price_required' });
			const cost = committed(
				yield* as.act({
					'order_lines.create': [
						{
							order: purchase,
							product: PRODUCT,
							quantity: '1',
							unit_price: '1.25'
						}
					]
				})
			).of('order_lines').id;
			expect(
				(yield* as.query({ order_lines: { where: { id: { eq: cost } }, limit: 1 } })).order_lines
					.rows[0]
			).toMatchObject({
				unit_price: decimalText('1.25'),
				tax_rate: decimalText('9')
			});
			const usd = committed(yield* make('sales', 'USD')).of('orders').id;
			expect(
				yield* Effect.flip(
					as.act({
						'order_lines.create': [{ order: usd, product: PRODUCT, quantity: '1' }]
					})
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.price_required' });
		})
);
