import { Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import { Trade, shared, draft, confirm } from './kit.js';
import { sourceOrder, sourcePayment, sourceTransaction } from './synced-kit.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

layer(shared(), { excludeTestServices: true })('order archive', (test) => {
	test.effect(
		'archiving retains the confirmed terms, issued transactions and active payments',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const own = yield* draft(t);
				yield* confirm(t, own.order);
				const before = (yield* as.query({ orders: { where: { id: { eq: own.order } }, limit: 1 } }))
					.orders.rows[0];
				if (!before) throw new Error('Confirmed order required');
				const parent = yield* sourceOrder(t, own.order);
				const delivery = yield* sourceTransaction(t, own, parent, 'delivery');
				const invoice = yield* sourceTransaction(t, own, parent);
				const payment = yield* sourcePayment(t, parent, invoice.id, '2');
				// the retained evidence: both documents, the payment and the order's source counterpart
				const evidence = () =>
					as.query({
						transactions: { where: { id: { in: [delivery.id, invoice.id] } } },
						source_payments: { where: { id: { eq: payment.id } } }
					});
				const retained = yield* evidence();
				committed(
					yield* as.act({
						'orders.update': [
							{ target: yield* t.target('orders', own.order), set: { archived: true } }
						]
					})
				).of('orders');
				expect(
					(yield* as.query({ orders: { where: { id: { eq: own.order } }, limit: 1 } })).orders
						.rows[0]
				).toMatchObject({
					archived: true,
					active: false,
					linked: true,
					payment_terms: before.payment_terms,
					total: before.total
				});
				expect(yield* evidence()).toEqual(retained);
			})
	);

	test.effect('orders.active excludes archived, voided, and closed Kingdee orders', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			const own = yield* draft(t);
			const activeOf = () =>
				as
					.query({
						orders: { where: { id: { eq: own.order } }, fields: ['active'], limit: 1 }
					})
					.pipe(Effect.map((answer) => answer.orders.rows[0]?.active));
			expect(yield* activeOf()).toBe(true);

			const setKingdee = (status: 'draft' | 'issued' | 'void', closed: boolean) =>
				t.db.write({
					text: 'UPDATE orders SET kingdee = $1::jsonb WHERE id = $2',
					params: [
						JSON.stringify({
							fid: '1001',
							reference: 'SO-1001',
							status,
							closed,
							version: '1',
							exchange_rate: '1'
						}),
						own.order
					]
				});

			// Kingdee status = 'issued', closed = false stays active
			yield* setKingdee('issued', false);
			expect(yield* activeOf()).toBe(true);

			// Kingdee status = 'void' becomes inactive
			yield* setKingdee('void', false);
			expect(yield* activeOf()).toBe(false);

			// Kingdee closed = true becomes inactive
			yield* setKingdee('issued', true);
			expect(yield* activeOf()).toBe(false);

			// Unclosed non-void order archived = true becomes inactive
			yield* setKingdee('issued', false);
			expect(yield* activeOf()).toBe(true);
			committed(
				yield* as.act({
					'orders.update': [
						{ target: yield* t.target('orders', own.order), set: { archived: true } }
					]
				})
			).of('orders');
			expect(yield* activeOf()).toBe(false);
		})
	);

	test.effect('an archived draft is read-only until unarchived and needs no status reason', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			const own = yield* draft(t);
			const line = (yield* as.query({ order_lines: { where: { id: { eq: own.line } }, limit: 1 } }))
				.order_lines.rows[0];
			committed(
				yield* as.act({
					'orders.update': [
						{ target: yield* t.target('orders', own.order), set: { archived: true } }
					]
				})
			).of('orders');
			expect(
				yield* as
					.act({
						'orders.update': [
							{
								target: yield* t.target('orders', own.order),
								set: { contract_remarks: 'Cannot edit archived remarks' }
							}
						]
					})
					.pipe(Effect.flip)
			).toMatchObject({ _tag: 'ActRefused' });
			expect(
				yield* as
					.act({
						'order_lines.update': [
							{ target: yield* t.target('order_lines', own.line), set: { quantity: '12' } }
						]
					})
					.pipe(Effect.flip)
			).toMatchObject({ _tag: 'ActRefused' });
			expect(yield* confirm(t, own.order).pipe(Effect.flip)).toMatchObject({ _tag: 'ActRefused' });
			expect(
				(yield* as.query({ order_lines: { where: { id: { eq: own.line } }, limit: 1 } }))
					.order_lines.rows[0]
			).toEqual(line);
			committed(
				yield* as.act({
					'orders.update': [
						{ target: yield* t.target('orders', own.order), set: { archived: false } }
					]
				})
			).of('orders');
			committed(
				yield* as.act({
					'orders.update': [
						{
							target: yield* t.target('orders', own.order),
							set: { contract_remarks: 'Customer may resume later' }
						}
					]
				})
			).of('orders');
			committed(
				yield* as.act({
					'order_lines.update': [
						{ target: yield* t.target('order_lines', own.line), set: { quantity: '12' } }
					]
				})
			).of('order_lines');
			expect(
				(yield* as.query({ orders: { where: { id: { eq: own.order } }, limit: 1 } })).orders.rows[0]
			).toMatchObject({
				linked: false,
				archived: false,
				contract_remarks: 'Customer may resume later'
			});
		})
	);
});
