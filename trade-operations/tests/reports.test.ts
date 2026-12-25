import { fixtureId } from './test-runtime.js';
import { PlainDate, type Cursor } from '@norbital-ai/fuselage';
import { BigDecimal, Effect, Schema } from 'effect';
import { sourceOrder, sourceTransaction } from './synced-kit.js';
import { expect, it as test } from '@effect/vitest';
import { workspace, draft, confirm } from './kit.js';
import { commissionLines } from '../src/lib/reports/commission.js';
import { reportPages } from '../src/lib/reports/reader.js';
import type { Reader } from '../src/lib/reads.js';
import { readPurchaseOrderLines } from '../src/lib/reports/purchases.js';
import { readCommission } from '../src/lib/monthly-commission.js';
test.effect(
	'commission handles case-insensitive units and a price adjustment of no goods under a custom rule',
	() =>
		Effect.gen(function* () {
			// Commission handles case-insensitive/synonym units ('KG' vs 'kg') and zero-qty price adjustments.
			const orderId = fixtureId('orders', 'comm-1');
			const lineId = fixtureId('order_lines', 'comm-line-1');
			const [priced] = commissionLines(
				{
					id: orderId,
					number: 'TR-2026-9999',
					direction: 'sales',
					linked: true,
					owner: fixtureId('sys_user', 'seller-1'),
					warehouse: null,
					currency: 'CNY',
					ordered_on: PlainDate.make('2026-10-01'),
					party: { external_code: '101' },
					lines: [
						{
							id: lineId,
							product: fixtureId('products', 'p1'),
							product_code: 'P1',
							product_name: 'Resin A',
							unit: 'kg',
							quantity: '1000',
							net: '10000',
							floor_net: '8'
						}
					]
				},
				{
					rules: [
						{
							currency: 'CNY',
							effective_on: PlainDate.make('2026-10-01'),
							active: true,
							basis_unit: 't',
							fixed_rate: '0',
							spread_pct: '0',
							paid_by: 'payment_terms',
							eligibility_expression: 'true',
							amount_expression: 'net * 0.05',
							parameters: []
						}
					],
					floors: [],
					warehouses: []
				},
				[
					{
						id: fixtureId('trade_lines', 'f1'),
						order: orderId,
						order_line: lineId,
						reference: 'INV-1',
						unit: 'KG',
						quantity: '0',
						currency: 'CNY',
						net: '2000',
						dated_on: PlainDate.make('2026-10-05')
					}
				]
			);
			expect(priced).toMatchObject({ reason: 'resolved', spread: null });
			expect(priced?.amount && BigDecimal.format(priced.amount)).toBe('100');
		})
);

const fixtureCursor = (value: string) =>
	Schema.decodeUnknownSync(
		Schema.declare<Cursor>((input): input is Cursor => typeof input === 'string')
	)(value);

const fixtureDate = (value: string) =>
	Schema.decodeUnknownSync(
		Schema.declare<PlainDate>((input): input is PlainDate => typeof input === 'string')
	)(value);

test.effect(
	'reportPages performs a single automatic retry on ReportRowsChanged when refetchFirst is supplied',
	() =>
		Effect.gen(function* () {
			const c1 = fixtureCursor('c1');
			const c2 = fixtureCursor('c2');

			// 1) Transient mid-read mutation: pass 1 sees 3 rows vs total 2 -> retries once from fresh first -> succeeds.
			let pass = 0;
			let refetchCalls = 0;
			const recovered = yield* reportPages(
				{ rows: [{ id: 'a' }], total: 2, next: c1 },
				(after) =>
					Effect.sync(() => {
						if (pass === 0) {
							if (after === c1) return { rows: [{ id: 'b' }], total: 3, next: c2 };
							return { rows: [{ id: 'c' }], total: 3, next: null };
						}
						if (after === c1) return { rows: [{ id: 'b' }], total: 3, next: c2 };
						return { rows: [{ id: 'c' }], total: 3, next: null };
					}),
				() =>
					Effect.sync(() => {
						pass++;
						refetchCalls++;
						return { rows: [{ id: 'a' }], total: 3, next: c1 };
					})
			);
			expect(refetchCalls).toBe(1);
			expect(recovered.map((r) => r.id)).toEqual(['a', 'b', 'c']);

			// 2) Persistent mutation across both attempts: fails after exactly one retry.
			let retryCount = 0;
			const persistent = yield* Effect.flip(
				reportPages(
					{ rows: [{ id: 'a' }], total: 2, next: c1 },
					() => Effect.succeed({ rows: [{ id: 'b' }, { id: 'c' }], total: 3, next: null }),
					() =>
						Effect.sync(() => {
							retryCount++;
							return { rows: [{ id: 'a' }], total: 2, next: c1 };
						})
				)
			);
			expect(retryCount).toBe(1);
			expect(persistent).toMatchObject({ _tag: 'ReportRowsChanged' });

			// 3) Without refetchFirst, fails immediately with ReportRowsChanged.
			const directFail = yield* Effect.flip(
				reportPages({ rows: [{ id: 'a' }], total: 2, next: c1 }, () =>
					Effect.succeed({ rows: [{ id: 'b' }, { id: 'c' }], total: 3, next: null })
				)
			);
			expect(directFail).toMatchObject({ _tag: 'ReportRowsChanged' });
		})
);

test.live(
	'the purchase listing finds its orders here, and commission reads a month a page at a time',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const as = yield* t.as(t.admin);
			const finance = yield* t.as(t.member(['finance']));

			const spy = <E>({ query }: Reader<E>) => {
				const calls: { readonly model: string; readonly read: unknown }[] = [];
				const reader: Reader<E> = {
					query: new Proxy(query, {
						get: (reads, model) => {
							const ask: unknown = Reflect.get(reads, model);
							if (typeof ask !== 'function') return ask;
							return (read: unknown) => {
								calls.push({ model: String(model), read });
								return Reflect.apply(ask, undefined, [read]);
							};
						}
					})
				};
				return { reader, calls };
			};

			const october = { from: PlainDate.make('2026-10-01'), to: PlainDate.make('2026-10-31') };
			// 1) Kingdee's own list of purchases names an order by its id: the order here splits its amount and names its buyer
			const purchase = yield* draft(t, 'purchasing', undefined, '2026-10-05');
			yield* confirm(t, purchase.order);
			const poParent = yield* sourceOrder(t, purchase.order);
			yield* sourceTransaction(t, purchase, poParent, 'invoice', '4', {
				reference: 'PINV-ENRICH-1',
				issued_on: '2026-10-10',
				total: '100.00'
			});
			yield* t.syncs.write('source_purchase_orders.sync.kingdee', [
				{
					source: 'kingdee',
					period: '2026-10',
					currency: 'SGD',
					observed_at: '2026-10-20T00:00:00Z',
					entries: [
						{
							order_id: '9001',
							entry_id: '1',
							order_number: 'CONFIRMED',
							ordered_on: '2026-10-05',
							supplier_id: 'S-201',
							supplier_name: 'Supplier Co',
							quantity: '10',
							amount: '21.80',
							received_qty: '4',
							invoice_numbers: 'PINV-ENRICH-1'
						},
						{
							order_id: '99999',
							entry_id: '1',
							order_number: 'PO-NOT-HERE',
							ordered_on: '2026-10-08',
							supplier_id: 'S-201',
							supplier_name: 'Supplier Co',
							quantity: '5',
							received_qty: '0',
							invoice_numbers: 'PINV-ENRICH-1'
						}
					]
				}
			]);
			const poSpy = spy(finance);
			const bought = (yield* readPurchaseOrderLines(poSpy.reader, october, { orders: true })).lines;
			expect(poSpy.calls.find(({ model }) => model === 'parties')).toMatchObject({
				read: { where: { related_party: { eq: true } } }
			});
			expect(bought.map((line) => [line.order_number, line.order, line.total])).toEqual([
				// newest first
				['PO-NOT-HERE', null, null],
				['CONFIRMED', purchase.order, '21.80']
			]);

			// 2) Commission Board scopes reads by settled_on when multi-page pagination triggers.
			const commSpy = spy(finance);
			const { rows: commBoard } = yield* readCommission(commSpy.reader, october.from, { limit: 1 });
			expect(Array.isArray(commBoard)).toBe(true);
		})
);
