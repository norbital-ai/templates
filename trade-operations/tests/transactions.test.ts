import { firstRow, decimalText, sameDecimal } from './test-runtime.js';
import { BigDecimal, Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import { Trade, shared, draft, confirm, committed, PRODUCT } from './kit.js';
import { sourceOrder, sourceTransaction, sync } from './synced-kit.js';
import {
	deliveredByLine,
	fulfillmentLines,
	transactionSummary,
	orderDeliveries,
	orderFulfillmentTotals
} from '../src/data/model/orders/order-delivery.js';
layer(shared(), { excludeTestServices: true })('transactions', (test) => {
	test.effect(
		'warehouse order detail reads posted lines and both document kinds without billing data',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const own = yield* draft(t);
				yield* confirm(t, own.order);
				const parent = yield* sourceOrder(t, own.order);
				yield* sourceTransaction(t, own, parent, 'delivery');
				yield* sourceTransaction(t, own, parent, 'invoice');
				const warehouse = yield* t.as(t.member(['logistics']));
				const where = { order: { eq: own.order }, kind: { in: ['delivery', 'invoice'] } } as const;
				const result = yield* warehouse.query({
					...fulfillmentLines(own.order, true),
					transactions: {
						output: 'logistics',
						where,
						fields: [...transactionSummary.logistics, 'credit_check', 'source_updated_at']
					}
				});
				expect(result.order_lines.rows.map((r) => r.id)).toEqual([own.line]);
				expect(result.transactions.rows.map((r) => r.reference).sort()).toEqual(['DO-1', 'INV-1']);
				for (const row of result.transactions.rows) {
					expect(row).not.toHaveProperty('total');
					expect(row).not.toHaveProperty('due_on');
				}
				const finance = yield* t.as(t.member(['finance']));
				const ledger = yield* finance.query({
					transactions: { where, fields: transactionSummary.default }
				});
				expect(ledger.transactions.rows).toHaveLength(2);
				expect(ledger.transactions.rows[0]).toMatchObject({
					issued_on: '2026-08-01',
					total: decimalText('21.80')
				});
			})
	);

	test.effect(
		'SQL invoices allow absent document files while retaining issued-evidence guards',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade,
					own = yield* draft(t);
				yield* confirm(t, own.order);
				const parent = yield* sourceOrder(t, own.order),
					invoice = yield* sourceTransaction(t, own, parent);
				expect(yield* sync(t, 'transactions', [{ ...invoice.input, documents: [] }])).toMatchObject(
					{ kind: 'committed' }
				);
				for (const change of [
					{
						documents: [
							{
								name: 'invoice.pdf',
								url: 'http://example.test/invoice.pdf',
								sha256: 'a'.repeat(64)
							}
						]
					},
					{ total: null },
					{ order: null }
				])
					expect(
						yield* sync(t, 'transactions', [{ ...invoice.input, ...change }])
					).not.toMatchObject({ kind: 'committed' });
				expect(
					(yield* (yield* t.as(t.admin)).query({
						transactions: { where: { id: { eq: invoice.id } }, limit: 1 }
					})).transactions.rows[0]
				).toMatchObject({
					total: decimalText('21.80'),
					issued_on: '2026-08-01',
					documents: []
				});
			})
	);
	test.effect(
		'delivery replay keeps one row and refuses cross-order lines, duplicate lots and sign changes',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const own = yield* draft(t);
				const foreign = yield* draft(t);
				yield* confirm(t, own.order);
				yield* confirm(t, foreign.order);
				const parent = yield* sourceOrder(t, own.order);
				const delivery = yield* sourceTransaction(t, own, parent, 'delivery', '10');
				const item = delivery.input.items?.[0];
				if (!item) throw new Error('Source item required');
				const replay = () => sync(t, 'transactions', [delivery.input]);
				yield* Effect.all([replay(), replay()], { concurrency: 2, mode: 'result' });
				for (const items of [
					[{ ...item, order_line_id: foreign.line }],
					[item, item],
					[{ ...item, quantity: '-10' }]
				])
					expect(yield* sync(t, 'transactions', [{ ...delivery.input, items }])).not.toMatchObject({
						kind: 'committed'
					});
				const result = yield* (yield* t.as(t.admin)).query({
					transactions: { where: { order: { eq: own.order } } }
				});
				expect(result.transactions.rows).toHaveLength(1);
				expect(result.transactions.rows[0]?.id).toBe(delivery.id);
				expect(sameDecimal(result.transactions.rows[0]?.items?.[0]?.quantity, '10')).toBe(true);
			})
	);

	test.effect(
		'replays a full page of evidence for one order without exhausting the parent lookup',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const own = yield* draft(t);
				yield* confirm(t, own.order);
				const parent = yield* sourceOrder(t, own.order);
				const delivery = yield* sourceTransaction(t, own, parent, 'delivery', '1');
				const page = Array.from({ length: 501 }, (_, i) => ({
					...delivery.input,
					erp_id: `bulk:${i}`,
					reference: `DO-${i}`
				}));
				expect(yield* sync(t, 'transactions', page)).toMatchObject({
					kind: 'committed'
				});
				const corrected = page.map((row) => ({ ...row, reference: `${row.reference}-corrected` }));
				expect(yield* sync(t, 'transactions', corrected)).toMatchObject({
					kind: 'committed'
				});
				const { transactions } = yield* (yield* t.as(t.admin)).query({
					transactions: { where: { order: { eq: own.order } }, fields: ['erp_id', 'reference'] }
				});
				expect(transactions.rows).toHaveLength(page.length + 1);
				expect(
					transactions.rows.filter((row) => row.reference.endsWith('-corrected'))
				).toHaveLength(page.length);
			})
	);

	test.effect(
		'uses exact line identities in a mixed delivery and applies linked returns without capping overdelivery',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade,
					own = yield* draft(t),
					as = yield* t.as(t.admin);
				const other = committed(
					'order_lines',
					yield* as.act({
						'order_lines.create': [
							{
								order: own.order,
								product: PRODUCT,
								quantity: '10',
								unit_price: '2'
							}
						]
					})
				);
				yield* confirm(t, own.order);
				const parent = yield* sourceOrder(t, own.order);
				const item = (line: string, quantity: string) => ({
					order_line_id: line,
					product_name: 'Resin A',
					unit: 'kg',
					quantity
				});
				yield* sourceTransaction(t, own, parent, 'delivery', '14', {
					items: [item(own.line, '14'), item(other, '3')]
				});
				yield* sourceTransaction(t, own, parent, 'delivery', '-2', {
					items: [item(own.line, '-2')]
				});
				yield* sourceTransaction(t, own, parent, 'invoice', '7');
				const { transactions } = yield* as.query(orderDeliveries(own.order));
				expect(transactions.total).toBe(2);
				const quantities = deliveredByLine(transactions.rows);
				expect(quantities.get(`${own.line}/kg`)).toEqual(decimalText('12'));
				expect(quantities.get(`${other}/kg`)).toEqual(decimalText('3'));
				expect(quantities.get(`${own.line}/t`)).toBeUndefined();
			})
	);

	test.effect('a delivery keeps counting on its line after the confirmed order changes', () =>
		Effect.gen(function* () {
			const t = yield* Trade,
				own = yield* draft(t),
				as = yield* t.as(t.admin);
			yield* confirm(t, own.order);
			const parent = yield* sourceOrder(t, own.order);
			yield* sourceTransaction(t, own, parent, 'delivery', '4');
			committed(
				'order_lines',
				yield* as.act({
					'order_lines.update': [
						{ target: yield* t.at('order_lines', own.line), set: { quantity: '12' } }
					]
				})
			);
			const { transactions } = yield* as.query(orderDeliveries(own.order));
			const delivered = deliveredByLine(transactions.rows);
			expect(delivered.get(`${own.line}/kg`)).toEqual(decimalText('4'));
			const summary = orderFulfillmentTotals(
				[{ id: own.line, quantity: '12', unit: 'kg' }],
				delivered,
				false
			);
			expect(summary.complete).toBe(false);
			expect(summary.anyDelivered).toBe(true);
			expect(summary.groups).toEqual([
				{
					unit: 'kg',
					delivered: decimalText('4'),
					agreed: decimalText('12'),
					remaining: decimalText('8')
				}
			]);
			const kingdee = orderFulfillmentTotals(
				[{ id: own.line, quantity: '12', unit: 'kg', shipped_quantity: '9', line_closed: false }],
				delivered,
				false
			);
			expect(kingdee.complete).toBe(false);
			expect(kingdee.groups).toEqual([
				{
					unit: 'kg',
					delivered: decimalText('9'),
					agreed: decimalText('12'),
					remaining: decimalText('3')
				}
			]);
			// Header closure can leave the underlying line open. Keep the factual shortfall, release all work.
			const short = {
				id: own.line,
				quantity: '12',
				unit: 'kg',
				shipped_quantity: '9',
				line_closed: false
			};
			const ended = orderFulfillmentTotals([short], delivered, true);
			expect(ended.complete).toBe(false);
			expect(ended.groups[0]).toEqual({
				unit: 'kg',
				delivered: decimalText('9'),
				agreed: decimalText('12'),
				remaining: decimalText('0')
			});
			// Posted stock can have no linked sales delivery. A matching standard slip must never count twice.
			const posted = { ...short, shipped_quantity: '12' };
			for (const slips of [
				new Map<string, BigDecimal.BigDecimal>(),
				delivered,
				new Map([[`${own.line}/kg`, BigDecimal.fromBigInt(12n)]])
			]) {
				const moved = orderFulfillmentTotals([posted], slips, true);
				expect(moved.anyDelivered).toBe(true);
				expect(moved.complete).toBe(true);
				expect(moved.groups[0]?.delivered).toEqual(decimalText('12'));
				expect(moved.groups[0]?.remaining).toEqual(decimalText('0'));
			}
			const closed = orderFulfillmentTotals(
				[{ id: own.line, quantity: '12', unit: 'kg', shipped_quantity: '9', line_closed: true }],
				delivered,
				false
			);
			expect(closed.complete).toBe(false);
			expect(closed.groups).toEqual([
				{
					unit: 'kg',
					delivered: decimalText('9'),
					agreed: decimalText('12'),
					remaining: decimalText('0')
				}
			]);
		})
	);
});
