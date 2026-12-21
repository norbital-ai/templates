import { firstRow } from './test-runtime.js';
import { Effect } from 'effect';
import { direct } from './synced-kit.js';
import { businessRows } from './business-source.js';
import { expect, layer } from '@effect/vitest';
import { committed, confirm, shared, Trade, PRODUCT, NET30 } from './kit.js';

const now = '2026-10-10T00:00:00Z';

// Physical SQL mapping and account isolation are covered by the Kingdee adapter tests. The refresh test writes source
// masters of its own; the refusal reads the seeded product before any refresh.
layer(shared(), { excludeTestServices: true })('source-owned masters', (test) => {
	test.effect('a manager cannot edit source-owned product fields', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const manager = yield* t.as(t.member(['manager']));
			expect(
				yield* direct(t, manager.authority, {
					model: 'products',
					verb: 'update',
					input: [{ target: PRODUCT, set: { name: 'Overwrite source' } }]
				})
			).not.toMatchObject({ kind: 'committed' });
		})
	);

	test.effect(
		'source-owned master refreshes preserve the existing local identity and confirmed sales terms',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const customer = {
					external_code: 'ERP-C',
					name: 'ERP customer',
					kind: 'customer',
					currency: 'SGD',
					active: true,
					source_updated_at: now
				};
				yield* businessRows(t, 'parties', [customer]);
				const first = firstRow(
					(yield* as.query({
						parties: {
							where: { external_code: { eq: customer.external_code } }
						}
					})).parties.rows
				);
				yield* businessRows(t, 'parties', [customer]);
				expect(
					(yield* as.query({
						parties: {
							where: { external_code: { eq: customer.external_code } }
						}
					})).parties.rows.map((row) => row.id)
				).toEqual([first.id]);
				const sourceProduct = {
					external_code: 'ERP-P',
					name: 'ERP resin',
					unit: 'kg',
					currency: 'SGD',
					unit_price: '2',
					tax_rate: '9',
					active: true,
					source_updated_at: now
				};
				yield* businessRows(t, 'products', [sourceProduct]);
				const product = firstRow(
					(yield* as.query({
						products: {
							where: { external_code: { eq: sourceProduct.external_code } }
						}
					})).products.rows
				);
				const order = committed(
					'orders',
					yield* as.act({
						'orders.create': [
							{
								direction: 'sales',
								party: first.id,
								currency: 'SGD',
								payment_terms: NET30
							}
						]
					})
				);
				committed(
					'order_lines',
					yield* as.act({
						'order_lines.create': [
							{
								order,
								product: product.id,
								quantity: '10',
								unit_price: '2',
								tax_rate: '9',
								discount_pct: '0'
							}
						]
					})
				);
				yield* confirm(t, order);
				const confirmed = (yield* as.query({ orders: { where: { id: { eq: order } }, limit: 1 } }))
					.orders.rows[0];
				const lines = (yield* as.query({ order_lines: { where: { order: { eq: order } } } }))
					.order_lines.rows;
				yield* businessRows(t, 'products', [
					{
						...sourceProduct,
						name: 'Changed catalogue description',
						unit_price: '99',
						tax_rate: '20'
					}
				]);
				yield* businessRows(t, 'parties', [
					{ ...customer, name: 'Inactive source customer', active: false }
				]);
				expect(
					(yield* as.query({ orders: { where: { id: { eq: order } }, limit: 1 } })).orders.rows[0]
				).toEqual(confirmed);
				expect(
					(yield* as.query({ order_lines: { where: { order: { eq: order } } } })).order_lines.rows
				).toEqual(lines);
				expect(
					(yield* as.query({ parties: { where: { id: { eq: first.id } }, limit: 1 } })).parties
						.rows[0]
				).toMatchObject({ active: false });
				expect(
					yield* Effect.flip(
						as.act({
							'orders.create': [
								{
									direction: 'sales',
									party: first.id,
									currency: 'SGD',
									payment_terms: NET30
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });
				expect(
					yield* direct(t, as.authority, {
						model: 'products',
						verb: 'update',
						input: [{ target: product.id, set: { name: 'Local override' } }]
					})
				).not.toMatchObject({ kind: 'committed' });
			})
	);
});
