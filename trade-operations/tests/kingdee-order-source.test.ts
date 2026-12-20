import { notedLines } from '../src/integration/kingdee/noted-invoices.js';
import { bills } from '../src/integration/kingdee/bills.js';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal, Effect, Predicate, Schema } from 'effect';
import type { InstanceId } from '@norbital-ai/fuselage';
import { DatabaseRequest, type Json } from '@norbital-ai/fuselage/engine';
import { fixtureId, sameDecimal } from './test-runtime.js';
import { sourceOrderUuid } from '../src/integration/kingdee/submission.js';
import {
	headerUuidWindow,
	headerWindow,
	orderWindow,
	pairLines,
	readOrderGraph,
	readOwnedSales,
	familyProjection,
	selectByIds,
	readNativeRows,
	readSalesDocuments,
	readTransactions,
	type OrderSourceContext
} from '../src/integration/kingdee/order-source.js';
import { importedOrderKey } from '../src/integration/kingdee/order-identity.js';
import {
	orderWriter,
	readKingdeeOrderLines,
	readKingdeeOrders
} from '../src/integration/kingdee/orders.js';
import {
	readPaymentSource,
	readSalesFactSource
} from '../src/integration/kingdee/financial-source.js';
import { SourceUnavailable, type SqlRow } from '../src/integration/kingdee/polling.js';

const key = (value: number) => String(value).padStart(20, '0');
/** A 2-arg batched read's callback, as the engine calls it. */
type OnBatch = (
	rows: readonly unknown[],
	meta: { readonly index: number; readonly last: boolean }
) => Effect.fn.Return<void>;
const order = fixtureId('orders', '11111111-1111-4111-8111-111111111111');
const ownedLine = {
	id: 'line-owned',
	source_entry_id: null,
	product_code: '5861',
	quantity: '1',
	product_name: 'Resin'
};
const owned = Effect.fnUntraced(function* (lines = [ownedLine]) {
	return [{ order, uuid: yield* sourceOrderUuid(order, 'key'), currency: 'CNY', lines }];
});
const header = Effect.fnUntraced(function* (changes: SqlRow = {}) {
	return {
		__key: key(34135),
		fid: '34135',
		branch: '0',
		uuid: yield* sourceOrderUuid(order, 'key'),
		reference: 'SO-OWNED',
		currency: 'RMB',
		version: '000',
		cancelled: false,
		archive: 0,
		closed: 0,
		checker: '12',
		checked_on: '2026-10-01',
		party_id: '110',
		ordered_on: '2026-10-01',
		settlement: 'NET30',
		exchange_rate: '1.0000000000',
		tax_inclusive: 0,
		...changes
	};
});
const line: SqlRow = {
	__key: key(51001),
	fid: '34135',
	detail_id: '51001',
	entry_id: '1',
	item_id: '5861',
	unit: 'kg',
	quantity: '900.0000000000',
	unit_price: '2.0000000000',
	unit_price_inclusive: '2.0000000000',
	tax_rate: '0',
	net_amount: '1800',
	tax_amount: '0',
	gross_amount: '1800'
};

test.effect(
	'SO entries pair with bound lines first, then unbound lines in the order the writer sent them',
	() =>
		Effect.gen(function* () {
			const entry = (number: string, item = '5861', quantity = '1') => ({
				entry: number,
				detail: number,
				item,
				unit: 'kg',
				quantity,
				shipped_quantity: '0',
				line_closed: false,
				exclusive: '1',
				inclusive: '1',
				tax_rate: '0',
				net: '1',
				tax: '0',
				total: '1'
			});
			const lines = [
				{ id: 'b-added-second', source_entry_id: null, product_code: '5861', quantity: '1' },
				{ id: 'z-bound', source_entry_id: '3', product_code: '5861', quantity: '1' },
				{ id: 'a-added-first', source_entry_id: null, product_code: '5861', quantity: '1' }
			];
			const pairs = pairLines(lines, [entry('3'), entry('8'), entry('9')]);
			expect(pairs.get('3')?.id).toBe('z-bound');
			expect(pairs.get('8')?.id).toBe('a-added-first');
			expect(pairs.get('9')?.id).toBe('b-added-second');
			expect(pairLines(lines, [entry('3'), entry('8', '9999')]).get('8')).toBeUndefined();

			// Kingdee saved two lines and the answer was lost: what was done here since pairs none of them wrongly
			const line = (id: string, quantity: string, product_code = '5861') => ({
				id,
				source_entry_id: null,
				product_code,
				quantity
			});
			const saved = [entry('1', '5861', '100'), entry('2', '5861', '7')];
			const paired = (...local: ReturnType<typeof line>[]) =>
				[...pairLines(local, saved)].map(([number, { id }]) => `${number} ${id}`).sort();
			// another line was added, whatever its id
			expect(paired(line('0-new', '3', '7001'), line('a', '100.000'), line('b', '7'))).toEqual([
				'1 a',
				'2 b'
			]);
			// the first was deleted: the second keeps its own entry
			expect(paired(line('b', '7'))).toEqual(['2 b']);
			// the first has another quantity now
			expect(paired(line('a', '130'), line('b', '7'))).toEqual(['1 a', '2 b']);
		})
);

/** Script the already-existing database call boundary; no fabricated normalized ERP tables. */
function fixture(records: Readonly<Record<string, readonly SqlRow[]>>) {
	const calls: DatabaseRequest[] = [];
	return {
		calls,
		configuration: { branchNo: '0' },
		request: Effect.fnUntraced(function* (input: unknown) {
			const request = Schema.decodeUnknownSync(DatabaseRequest)(input);
			calls.push(request);
			if (
				request.op !== 'call' ||
				request.procedure.schema !== 'sys' ||
				request.procedure.name !== 'sp_executesql'
			)
				throw new Error('Expected the existing parameterized SQL call');
			const statement = request.arguments.stmt;
			if (typeof statement !== 'string') throw new Error('Static source SQL required');
			// the lookup behind a hand-entered invoice line names tables of its own
			const read = statement.replaceAll(notedLines, '');
			const table = Object.keys(records).find((name) => read.includes(`FROM dbo.${name} `));
			if (!table) throw new Error('Unexpected physical source table');
			const after = request.arguments.after;
			if (typeof after !== 'string') throw new Error('Bound source key required');
			return {
				rows: (statement.includes('kingdee-document-headers')
					? [...new Set(records[table]?.map((row) => Number(row.fid)))].map((fid) => {
							const head = records[table.replace(/Entry$/, '')]?.find(
								(row) => row.fid === String(fid)
							);
							return { ...head, __key: key(fid), fid: String(fid), header_id: head?.fid ?? null };
						})
					: (records[table] ?? [])
				)
					.filter((row) => typeof row.__key === 'string' && row.__key > after)
					.slice(0, 1000)
			};
		})
	};
}
test.effect(
	'each order lookup binds exact native IDs, splitting deduplicated input at 200 keys',
	() =>
		Effect.gen(function* () {
			for (const bill of [bills.sales, bills.purchasing]) {
				const ctx = fixture({ [bill.order]: [] });
				const uuid = '17a06dad-d35e-4341-aea8-c9e174552567';
				const ids = [
					uuid,
					'2147483647',
					...Array.from({ length: 199 }, (_, i) => String(i + 1)),
					uuid
				];
				yield* selectByIds(ctx, familyProjection(bill), ids, '0');
				expect(ctx.calls).toHaveLength(2);
				const [first, second] = ctx.calls;
				if (first?.op !== 'call' || second?.op !== 'call') throw Error('Missing family call');
				expect(first.arguments).toMatchObject({
					k0: uuid,
					k1: '2147483647',
					k199: '198',
					branch: '0'
				});
				expect(first.arguments.stmt).not.toContain(uuid);
				expect(first.arguments.stmt).toContain('anchor.' + bill.correlation + ' IN (@k0)');
				expect(first.arguments.params).toContain(
					'@k0 ' + (bill.direction === 'sales' ? 'uniqueidentifier' : 'nvarchar(50)') + ',@k1 int'
				);
				expect(second.arguments.k0).toBe('199');
				expect(second.arguments.stmt).toContain('anchor.FInterID IN (@k0)');
				expect(second.arguments.stmt).not.toContain('anchor.' + bill.correlation);
			}
		})
);
test.effect('bad correlation keys never reach the database or silently truncate', () =>
	Effect.gen(function* () {
		const ctx = fixture({ SEOrder: [] });
		for (const value of [
			'0',
			'-1',
			'2147483648',
			'1e6',
			'005',
			'1.3',
			'1;',
			'-'.repeat(36),
			'f'.repeat(36),
			'17a06dad-d35e-4341-aea8-c9e174552567x'
		]) {
			expect(
				yield* Effect.flip(selectByIds(ctx, familyProjection(bills.sales), [value], '0'))
			).toMatchObject({ column: '$id' });
		}
		expect(ctx.calls).toHaveLength(0);
	})
);
test.effect('owned ERP order uses the order FUUID and captured integer IDs for child reads', () =>
	Effect.gen(function* () {
		const ownHeader = yield* header();
		const ctx = fixture({ SEOrder: [ownHeader], SEOrderEntry: [line] });
		const { orders: result } = yield* readOwnedSales(bills.sales, yield* owned(), ctx);
		expect(result[0]).toMatchObject({ fid: '34135', order, currency: 'CNY', status: 'issued' });
		expect(result[0]?.lines[0]?.localLine.id).toBe('line-owned');
		const [headCall, lineCall] = ctx.calls;
		expect(headCall).toMatchObject({
			op: 'call',
			arguments: {
				branch: '0',
				k0: String(ownHeader.uuid).toLowerCase()
			}
		});
		expect(lineCall).toMatchObject({
			op: 'call',
			arguments: { ids: '<ids><id>34135</id></ids>' }
		});
		if (lineCall?.op !== 'call') throw new Error('Line call missing');
		expect(lineCall.arguments.stmt).toContain('line.FInterID IN');
		expect(lineCall.arguments.stmt).not.toContain('FOperDate');
		expect(lineCall.arguments.stmt).toContain('CONVERT(varchar(100),line.FQty)');
	})
);
test.effect(
	'NULL approval columns mean unapproved without accepting malformed checker identities',
	() =>
		Effect.gen(function* () {
			const unapproved = fixture({
				SEOrder: [yield* header({ checker: null, checked_on: null })],
				SEOrderEntry: [line]
			});
			expect(
				(yield* readOwnedSales(bills.sales, yield* owned(), unapproved)).orders[0]?.status
			).toBe('draft');
			for (const checker of ['-1', '1.5', 'not-an-id']) {
				const invalid = fixture({
					SEOrder: [yield* header({ checker, checked_on: null })],
					SEOrderEntry: [line]
				});
				expect(yield* readOwnedSales(bills.sales, yield* owned(), invalid)).toMatchObject({
					orders: [],
					broken: [{ order, column: 'checker' }]
				});
			}
			const inconsistent = fixture({
				SEOrder: [yield* header({ checker: null, checked_on: '2026-10-01' })],
				SEOrderEntry: [line]
			});
			expect(yield* readOwnedSales(bills.sales, yield* owned(), inconsistent)).toMatchObject({
				orders: [],
				broken: [{ order, column: 'checker' }]
			});
		})
);
test.effect('an archive flag alone cannot prove either a live source order or a genuine void', () =>
	Effect.gen(function* () {
		const ctx = fixture({
			SEOrder: [yield* header({ cancelled: true, archive: 1 })],
			SEOrderEntry: [line]
		});
		expect(yield* readOwnedSales(bills.sales, yield* owned(), ctx)).toMatchObject({
			orders: [],
			broken: [{ order, column: 'FChangeMark' }]
		});
	})
);
test.effect(
	'unknown UUIDs, duplicate ordinal positions and numeric money fail before acknowledging data',
	() =>
		Effect.gen(function* () {
			const foreign = fixture({
				SEOrder: [yield* header({ uuid: '00000000-0000-4000-8000-000000000000' })],
				SEOrderEntry: [line]
			});
			expect(yield* readOwnedSales(bills.sales, yield* owned(), foreign)).toEqual({
				orders: [],
				broken: []
			});
			const imprecise = fixture({
				SEOrder: [yield* header()],
				SEOrderEntry: [{ ...line, unit_price: 2 }]
			});
			expect(yield* readOwnedSales(bills.sales, yield* owned(), imprecise)).toMatchObject({
				orders: [],
				broken: [{ order, column: 'unit_price' }]
			});
			const duplicatePosition = fixture({
				SEOrder: [yield* header()],
				SEOrderEntry: [line, { ...line, __key: key(51002), detail_id: '51002' }]
			});
			const twoLines = yield* owned([ownedLine, { ...ownedLine, id: 'line-second' }]);
			expect(yield* readOwnedSales(bills.sales, twoLines, duplicatePosition)).toMatchObject({
				orders: [],
				broken: [{ column: 'FEntryID' }]
			});
		})
);
test.effect('native child listings key-page beyond one request and retain the lookahead', () =>
	Effect.gen(function* () {
		const records = Array.from({ length: 1001 }, (_, i) => ({
			__key: key(i + 1),
			fid: String(i + 1)
		}));
		const ctx = fixture({ SEOrderEntry: records });
		const result = yield* readNativeRows(ctx, {
			sql: 'SELECT FDetailID AS __key FROM dbo.SEOrderEntry line'
		});
		expect(result).toHaveLength(1001);
		expect(ctx.calls).toHaveLength(2);
		expect(ctx.calls[1]).toMatchObject({ op: 'call', arguments: { after: key(999) } });
	})
);
test.effect(
	'delivery lineage follows the owned source order ordinal and refuses missing source lines',
	() =>
		Effect.gen(function* () {
			const { orders: sales } = yield* readOwnedSales(
				bills.sales,
				yield* owned(),
				fixture({ SEOrder: [yield* header()], SEOrderEntry: [line] })
			);
			const deliveryHeader: SqlRow = {
				__key: key(64599),
				fid: '64599',
				reference: 'XOUT1',
				type: '21',
				date: '2026-10-02',
				checked_on: '2026-10-02',
				cancelled: false,
				rob: 1
			};
			const deliveryLine: SqlRow = {
				__key: `${key(64599)}:${key(1)}`,
				fid: '64599',
				entry_id: '1',
				source_type: '81',
				source_fid: '34135',
				source_entry: '1',
				item_id: '5861',
				unit: 'kg',
				quantity: '100.0000000000',
				lot: 'LOT-1'
			};
			const ctx = fixture({ ICStockBillEntry: [deliveryLine], ICStockBill: [deliveryHeader] });
			const { documents: deliveries } = yield* readSalesDocuments(
				bills.sales,
				sales,
				ctx,
				'delivery'
			);
			expect(ctx.calls).toHaveLength(2);
			const missing = fixture({ ICStockBillEntry: [deliveryLine], ICStockBill: [] });
			expect(
				yield* Effect.flip(readSalesDocuments(bills.sales, sales, missing, 'delivery'))
			).toMatchObject({
				_tag: 'SourceRowInvalid',
				column: 'FInterID'
			});
			expect(missing.calls).toHaveLength(1);
			const unaudited = fixture({
				ICStockBillEntry: [deliveryLine],
				ICStockBill: [{ ...deliveryHeader, checked_on: null }]
			});
			expect(yield* readSalesDocuments(bills.sales, sales, unaudited, 'delivery')).toEqual({
				documents: [],
				pendingIds: ['64599']
			});
			expect(unaudited.calls).toHaveLength(1);
			const draftRead = yield* readSalesDocuments(
				bills.sales,
				sales,
				fixture({
					ICStockBillEntry: [deliveryLine],
					ICStockBill: [{ ...deliveryHeader, checked_on: null }]
				}),
				'delivery',
				[],
				undefined,
				undefined,
				undefined,
				true
			);
			expect(draftRead.pendingIds).toEqual([]);
			expect(draftRead.documents).toHaveLength(1);
			expect(draftRead.documents[0]?.status).toBe('draft');
			expect(deliveries[0]?.lines[0]).toMatchObject({
				localLine: { id: 'line-owned' },
				upstream: { fid: '34135', entryId: '1' },
				lotNumber: 'LOT-1'
			});
			const ambiguous = fixture({
				ICStockBillEntry: [{ ...deliveryLine, source_entry: '2' }],
				ICStockBill: [deliveryHeader]
			});
			expect(
				yield* Effect.flip(readSalesDocuments(bills.sales, sales, ambiguous, 'delivery'))
			).toMatchObject({
				_tag: 'SourceRowInvalid',
				column: 'FSourceInterId'
			});
			const red = fixture({
				ICStockBillEntry: [deliveryLine],
				ICStockBill: [{ ...deliveryHeader, rob: -1 }]
			});
			const { documents: redDocuments } = yield* readSalesDocuments(
				bills.sales,
				sales,
				red,
				'delivery'
			);
			expect(sameDecimal(redDocuments[0]?.lines[0]?.quantity, '-100')).toBe(true);
			const returnFid = '64600';
			const returned = fixture({
				ICStockBillEntry: [
					deliveryLine,
					{
						...deliveryLine,
						__key: `${key(64600)}:${key(1)}`,
						fid: returnFid,
						source_type: '21',
						source_fid: '64599',
						quantity: '-25'
					}
				],
				ICStockBill: [
					deliveryHeader,
					{
						...deliveryHeader,
						__key: key(64600),
						fid: returnFid,
						reference: 'RETURN1',
						rob: -1
					}
				]
			});
			const { documents: withReturn } = yield* readSalesDocuments(
				bills.sales,
				sales,
				returned,
				'delivery'
			);
			// a warehouse transfer names the delivery it moves, as a return does: only a delivery document is one
			expect(
				returned.calls.some(
					(call) => call.op === 'call' && String(call.arguments.stmt).includes('moved.FTranType=21')
				)
			).toBe(true);
			const returnDoc = withReturn.find((doc) => doc.fid === returnFid);
			expect(returnDoc?.owner.order).toBe(deliveries[0]?.owner.order);
			expect(sameDecimal(returnDoc?.lines[0]?.quantity, '-25')).toBe(true);
			expect(returnDoc?.lines[0]?.localLine.id).toBe('line-owned');

			const invoiceHeader: SqlRow = {
				__key: key(2001),
				fid: '2001',
				reference: 'INV-1',
				type: '80',
				date: '2026-10-03',
				checked_on: '2026-10-03',
				cancelled: false,
				rob: 1,
				currency: 'RMB',
				due_on: '2026-11-03'
			};
			const invoiceLine: SqlRow = {
				__key: key(7001),
				fid: '2001',
				detail_id: '7001',
				entry_id: '1',
				source_type: '21',
				source_fid: '64599',
				source_entry: '1',
				item_id: '5861',
				unit: 'kg',
				quantity: '100',
				net_amount: '200.0000',
				gross_amount: '226.0000'
			};
			const invoiced = fixture({ ICSaleEntry: [invoiceLine], ICSale: [invoiceHeader] });
			const { documents: invoices } = yield* readSalesDocuments(
				bills.sales,
				sales,
				invoiced,
				'invoice',
				deliveries
			);
			expect(sameDecimal(invoices[0]?.total, '226')).toBe(true);
			expect(invoices[0]?.lines[0]).toMatchObject({
				localLine: { id: 'line-owned' },
				upstream: { fid: '64599', entryId: '1' },
				lotNumber: 'LOT-1'
			});
			expect(
				invoiced.calls.some(
					(call) =>
						call.op === 'call' &&
						typeof call.arguments.stmt === 'string' &&
						call.arguments.stmt.includes('line.FAllAmount')
				)
			).toBe(true);
			// an ordinary invoice bills as a VAT one does
			const ordinary = yield* readSalesDocuments(
				bills.sales,
				sales,
				fixture({ ICSaleEntry: [invoiceLine], ICSale: [{ ...invoiceHeader, type: '86' }] }),
				'invoice',
				deliveries
			);
			expect(sameDecimal(ordinary.documents[0]?.total, '226')).toBe(true);
			// a month-end estimate, billed and then reversed by a credit note that names it rather than its delivery
			const credited = fixture({
				ICSaleEntry: [
					invoiceLine,
					{
						...invoiceLine,
						__key: key(7002),
						fid: '2002',
						detail_id: '7002',
						source_type: '80',
						source_fid: '2001',
						quantity: '-100',
						net_amount: '-200.0000',
						gross_amount: '-226.0000'
					}
				],
				ICSale: [
					invoiceHeader,
					{ ...invoiceHeader, __key: key(2002), fid: '2002', reference: 'CREDIT-1', rob: -1 }
				]
			});
			const { documents: withCredit } = yield* readSalesDocuments(
				bills.sales,
				sales,
				credited,
				'invoice',
				deliveries
			);
			const credit = withCredit.find((doc) => doc.reference === 'CREDIT-1');
			expect(credit?.owner.order).toBe(order);
			expect(sameDecimal(credit?.total, '-226')).toBe(true);
			expect(credit?.lines[0]).toMatchObject({
				localLine: { id: 'line-owned' },
				upstream: { kind: 'delivery', fid: '64599', entryId: '1' },
				lotNumber: 'LOT-1'
			});
			expect(
				credited.calls.some(
					(call) =>
						call.op === 'call' &&
						String(call.arguments.stmt).includes('red.FSourceTranType IN (80,86)')
				)
			).toBe(true);
			const foreignCurrency = fixture({
				ICSaleEntry: [invoiceLine],
				ICSale: [{ ...invoiceHeader, currency: 'USD' }]
			});
			expect(
				yield* Effect.flip(
					readSalesDocuments(bills.sales, sales, foreignCurrency, 'invoice', deliveries)
				)
			).toMatchObject({ _tag: 'SourceRowInvalid', column: 'FCurrencyID' });
		})
);

test.effect('only a sales invoice line may name its order by its note alone', () =>
	Effect.gen(function* () {
		for (const bill of [bills.sales, bills.purchasing]) {
			const ctx = fixture({ [bill.invoice + 'Entry']: [], [bill.invoice]: [] });
			const owned = {
				direction: bill.direction,
				fid: '101',
				order,
				currency: 'CNY',
				status: 'issued' as const,
				reference: 'SO101',
				lines: []
			};
			yield* readSalesDocuments(bill, [owned], ctx, 'invoice');
			expect(
				ctx.calls.some(
					(call) => call.op === 'call' && String(call.arguments.stmt).includes(notedLines)
				)
			).toBe(bill.direction === 'sales');
		}
	})
);

test.effect(
	'cold-start order windows push live and open filters into SQL and skip history scans when requested',
	() =>
		Effect.gen(function* () {
			const coldSql = headerWindow(['sales', 'purchasing'], true);
			expect(coldSql).toContain('head.FChangeMark=0');
			// an order Kingdee's own client entered may carry no UUID: it is read all the same
			expect(coldSql).not.toContain('IS NOT NULL');
			expect(coldSql).toContain('head.FCancellation=0 AND head.FClosed=0 AND head.FStatus<>3');

			const incSql = headerWindow(['sales', 'purchasing'], false);
			expect(incSql).toContain('head.FChangeMark=0');
			expect(incSql).not.toContain('head.FCancellation=0 AND head.FClosed=0 AND head.FStatus<>3');
			// SQL Server joins the window's arms by position
			const columns = incSql
				.split('UNION ALL')
				.map((arm) => [...arm.matchAll(/ AS ([a-z_]+)(?=[,\n])/g)].map(([, name]) => name));
			expect(columns).toHaveLength(3);
			for (const arm of columns) expect(arm).toEqual(columns[0]);

			const lineSql = headerUuidWindow(['sales', 'purchasing']);
			expect(lineSql).toContain('/* kingdee-order-window */');
			expect(lineSql).not.toContain('LEFT JOIN dbo.t_Currency');
			expect(lineSql).not.toContain('LEFT JOIN dbo.t_Settle');

			const calls: string[] = [];
			const probeCtx = {
				configuration: { branchNo: '0' },
				request: (op: DatabaseRequest) => {
					if (op.op === 'call' && typeof op.arguments.stmt === 'string')
						calls.push(op.arguments.stmt);
					return Effect.succeed({
						rows: [
							{
								database_guid: '11111111-1111-1111-1111-111111111111',
								recovery_fork_guid: '22222222-2222-2222-2222-222222222222',
								observed_at: '2026-10-10T00:00:00.000Z',
								upper: '0x0000000000774337'
							}
						]
					});
				}
			};
			const win = yield* orderWindow(
				probeCtx,
				null,
				100,
				() => {
					throw new Error('must not build window SQL on skipInitialScan');
				},
				{ skipInitialScan: true }
			);
			expect(calls).toHaveLength(1);
			expect(win.initial).toBe(true);
			expect(win.quiet).toBe(false);
			expect(win.headers).toEqual([]);
			expect(win.more).toBe(false);
			const closed = yield* win.with('t0').close([]);
			expect(closed.cursor).toMatchObject({
				protocol: 'kingdee-owned-v1',
				bookmark: '0x0000000000774337',
				phase: 'finished'
			});
		})
);

test.effect(
	'large owned-order sweeps (>1000 orders) paginate cleanly under 1000-item in-clauses, 1000-row pages, and 40 crossings',
	() =>
		Effect.gen(function* () {
			expect(new SourceUnavailable({ reason: 'clear reason' }).message).toBe('clear reason');

			const N = 1050;
			const inst = Schema.decodeUnknownSync(
				Schema.declare<InstanceId<'kingdee'>>(
					(input): input is InstanceId<'kingdee'> => typeof input === 'string' && input.length > 0
				)
			)('kingdee');
			const partyId = fixtureId('parties', '10000000-0000-4000-8000-000000000001');
			const settleId = fixtureId('settlements', '20000000-0000-4000-8000-000000000001');
			const prodId = fixtureId('products', '30000000-0000-4000-8000-000000000001');
			const ownedRows = Array.from({ length: N }, (_, idx) => {
				const hex = String(idx + 1).padStart(12, '0');
				const id = fixtureId('orders', `00000000-0000-4000-8000-${hex}`);
				const lineId = fixtureId('order_lines', `00000000-0000-4000-9000-${hex}`);
				return {
					id,
					direction: 'sales',
					line_count: 1,
					source_order_key: `key-${idx + 1}`,
					write_target: {
						account: '11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222',
						branch: '0'
					},
					owner: fixtureId('sys_user', '40000000-0000-4000-8000-000000000001'),
					currency: 'CNY',
					tax_inclusive: false,
					updated_at: '2026-10-10T00:00:00.000Z',
					kingdee: { fid: String(10000 + idx), reference: `SO-${idx + 1}`, status: 'issued' },
					party: { external_code: '101' },
					lines: [
						{
							id: lineId,
							line_key: '1',
							source_entry_id: '1',
							product: prodId,
							product_code: '5861',
							product_name: 'Resin',
							product_spec: null,
							unit: 'kg',
							quantity: '10',
							unit_price: '2',
							discount_pct: '0',
							tax_rate: '13',
							net: '20',
							tax: '2.6',
							total: '22.6',
							floor_net: null,
							floor_on: null,
							revision: 1
						}
					]
				};
			});

			let crossings = 0;
			let maxInSize = 0;
			let firstFullRead = 0;
			const decodeQuery = Schema.decodeUnknownSync(
				Schema.declare<OrderSourceContext['query']>(
					(input): input is OrderSourceContext['query'] => typeof input === 'function'
				)
			);
			// a batched read answers its one root's rows to the callback, as one last batch
			const answer = (out: Record<string, unknown>, onBatch?: OnBatch) => {
				if (!onBatch) return Effect.succeed(out);
				const [root] = Object.values(out);
				const rows = Predicate.isObject(root) && Array.isArray(root['rows']) ? root['rows'] : [];
				return Effect.gen(function* () {
					yield* onBatch(rows, { index: 0, last: true });
				});
			};
			const makeCtx = (): OrderSourceContext => ({
				configuration: {
					baseCurrency: 'CNY',
					branchNo: '0',
					maxWindowMinutes: 15,

					directWriteCreditLimit: false,
					stockLocks: false
				},
				query: decodeQuery((spec: unknown, onBatch?: OnBatch) => {
					crossings += 1;
					const req = Predicate.isObject(spec) ? spec : {};
					for (const q of Object.values(req)) {
						if (!Predicate.isObject(q) || !Predicate.isObject(q['where'])) continue;
						for (const cond of Object.values(q['where'])) {
							if (Predicate.isObject(cond) && Array.isArray(cond['in'])) {
								maxInSize = Math.max(maxInSize, cond['in'].length);
								if (cond['in'].length > 1000)
									return Effect.die(new Error(`in-clause exceeded 1000: ${cond['in'].length}`));
							}
						}
					}
					const out: Record<string, unknown> = {};
					if ('orders' in req) {
						const ord = req['orders'];
						if (Predicate.isObject(ord) && Predicate.isObject(ord['aggregate'])) {
							out['orders'] = {
								count: ownedRows.length,
								max: { updated_at: ownedRows[0]?.updated_at ?? null }
							};
						} else {
							const status =
								Predicate.isObject(ord) &&
								Predicate.isObject(ord['where']) &&
								Predicate.isObject(ord['where']['status'])
									? ord['where']['status']['eq']
									: undefined;
							const ids =
								Predicate.isObject(ord) &&
								Predicate.isObject(ord['where']) &&
								Predicate.isObject(ord['where']['id']) &&
								Array.isArray(ord['where']['id']['in'])
									? new Set(ord['where']['id']['in'])
									: null;
							if (
								Predicate.isObject(ord) &&
								Array.isArray(ord['fields']) &&
								ord['fields'].includes('source_order_key') &&
								!firstFullRead
							)
								firstFullRead = ids?.size ?? N;
							out['orders'] = {
								rows:
									status === 'draft' ? [] : ids ? ownedRows.filter((o) => ids.has(o.id)) : ownedRows
							};
						}
					}
					if ('order_lines' in req) {
						const ol = req['order_lines'];
						const inList =
							Predicate.isObject(ol) &&
							Predicate.isObject(ol['where']) &&
							Predicate.isObject(ol['where']['order']) &&
							Array.isArray(ol['where']['order']['in'])
								? ol['where']['order']['in'].filter((v): v is string => typeof v === 'string')
								: [];
						const set = new Set(inList);
						out['order_lines'] = {
							rows: ownedRows
								.filter((o) => set.has(o.id))
								.flatMap((o) =>
									o.lines.map((l) => ({
										id: l.id,
										order: o.id,
										source_entry_id: l.source_entry_id,
										$sync: { kingdee: { status: 'synced' } }
									}))
								)
						};
					}
					if ('order_groups' in req) out['order_groups'] = { rows: [] };
					if ('packagings' in req) out['packagings'] = { rows: [] };
					if ('products' in req) {
						const p = req['products'];
						out['products'] =
							Predicate.isObject(p) && Predicate.isObject(p['aggregate'])
								? { count: 1 }
								: {
										rows: [
											{ id: prodId, external_code: '5861', name: 'Resin', spec: null, unit: 'kg' }
										]
									};
					}
					if ('parties' in req) {
						const p = req['parties'];
						out['parties'] =
							Predicate.isObject(p) && Predicate.isObject(p['aggregate'])
								? { count: 1 }
								: {
										rows: [{ id: partyId, external_code: '101', name: 'Cust', kind: 'customer' }]
									};
					}
					if ('settlements' in req) {
						const s = req['settlements'];
						out['settlements'] =
							Predicate.isObject(s) && Predicate.isObject(s['aggregate'])
								? { count: 1 }
								: { rows: [{ id: settleId, code: 'JF01' }] };
					}
					if ('sys_user' in req) out['sys_user'] = { rows: [] };
					if ('user_profiles' in req) out['user_profiles'] = { rows: [] };
					if ('commission_rules' in req) out['commission_rules'] = { rows: [] };
					if ('commercial_settings' in req) out['commercial_settings'] = { rows: [] };
					if ('transactions' in req) {
						const tx = req['transactions'];
						out['transactions'] =
							Predicate.isObject(tx) && Predicate.isObject(tx['aggregate'])
								? { count: 0 }
								: { rows: [] };
					}
					return answer(out, onBatch);
				}),
				request: (op: DatabaseRequest) => {
					crossings += 1;
					const stmt =
						op.op === 'call' && typeof op.arguments.stmt === 'string' ? op.arguments.stmt : '';
					if (stmt.includes('sys.database_recovery_status')) {
						return Effect.succeed({
							rows: [
								{
									database_guid: '11111111-1111-1111-1111-111111111111',
									recovery_fork_guid: '22222222-2222-2222-2222-222222222222',
									observed_at: '2026-10-10T00:00:00.000Z',
									upper: '0x0000000000774337'
								}
							]
						});
					}
					return Effect.succeed({ rows: [] });
				}
			});

			// 1. readKingdeeOrders paginates >1000 owned orders across multiple pages (<40 crossings/page)
			let orderCursor: Json | null = null;
			let orderPages = 0;
			do {
				crossings = 0;
				const current: Json | null = orderCursor;
				const page: Effect.Success<ReturnType<typeof readKingdeeOrders>> = yield* readKingdeeOrders(
					inst,
					current,
					makeCtx(),
					false
				);
				expect(crossings).toBeLessThanOrEqual(40);
				expect(page.rows.length).toBeLessThanOrEqual(1000);
				orderCursor = page.cursor;
				orderPages += 1;
				if (!page.more) break;
			} while (orderPages < 20);
			expect(orderPages).toBeGreaterThan(1);
			expect(orderCursor).toMatchObject({ phase: 'finished', bookmark: '0x0000000000774337' });
			expect(orderCursor).not.toHaveProperty('ownedAfter');

			// 2. readKingdeeOrderLines chunks where.order.in <= 500 and paginates >1000 orders cleanly
			let lineCursor: Json | null = null;
			let linePages = 0;
			do {
				crossings = 0;
				const current: Json | null = lineCursor;
				const page: Effect.Success<ReturnType<typeof readKingdeeOrderLines>> =
					yield* readKingdeeOrderLines(inst, current, makeCtx(), false);
				expect(crossings).toBeLessThanOrEqual(40);
				expect(page.rows.length).toBeLessThanOrEqual(1000);
				lineCursor = page.cursor;
				linePages += 1;
				if (!page.more) break;
			} while (linePages < 30);
			expect(maxInSize).toBeLessThanOrEqual(500);
			expect(linePages).toBeGreaterThan(1);
			expect(lineCursor).toMatchObject({ phase: 'finished', bookmark: '0x0000000000774337' });
			expect(lineCursor).not.toHaveProperty('ownedAfter');

			// 3. readOrderGraph paginates >1000 touched orders cleanly while preserving local token across pages
			let graphCursor: Json | null = null;
			let graphPages = 0;
			firstFullRead = 0;
			const visited = new Set<string>();
			const CursorToken = Schema.Struct({ token: Schema.optionalKey(Schema.String) });
			do {
				crossings = 0;
				const current: Json | null = graphCursor;
				const graph: Effect.Success<ReturnType<typeof readOrderGraph>> = yield* readOrderGraph(
					['sales'],
					inst,
					current,
					makeCtx(),
					false,
					undefined,
					// more arrives here once the first page is read
					Effect.succeed(graphPages === 0 ? 'cost:abc' : 'cost:later')
				);
				expect(graph).not.toBeNull();
				if (graph === null) break;
				expect(graph.affected.size).toBeLessThanOrEqual(20);
				for (const id of graph.affected) {
					expect(visited.has(id)).toBe(false);
					visited.add(id);
				}
				// an order the first page holds for review still waits when the last page is read
				const [heldOrder] = graph.affected;
				if (graphPages === 0 && heldOrder) graph.held.add(heldOrder);
				const page: { readonly cursor: Json; readonly more: boolean } = yield* graph.page([]);
				expect(crossings).toBeLessThanOrEqual(40);
				const decoded = Schema.decodeUnknownSync(CursorToken)(page.cursor);
				expect(decoded.token?.endsWith('|cost:abc')).toBe(true);
				graphCursor = page.cursor;
				graphPages += 1;
				if (!page.more) break;
			} while (graphPages < 60);
			expect(firstFullRead).toBe(20);
			expect(graphPages).toBeGreaterThan(1);
			expect(visited.size).toBe(N);
			expect(graphCursor).toMatchObject({
				phase: 'finished',
				bookmark: '0x0000000000774337',
				token: '2026-10-10T00:00:00.000Z|cost:abc'
			});
			expect(graphCursor).not.toHaveProperty('ownedAfter');
			expect(graphCursor).toHaveProperty('waiting', [expect.any(String)]);
			// what arrived during the read is news to the order held on its first page: it is tried again
			const retried = yield* readOrderGraph(
				['sales'],
				inst,
				graphCursor,
				makeCtx(),
				false,
				undefined,
				Effect.succeed('cost:later')
			);
			expect(retried?.affected).toEqual(new Set([[...visited][0]]));

			// A bulk edit can put every existing order inside the ten-minute overlap window.
			// Resume from an already committed page, even if its old page size differed.
			if (!graphCursor || typeof graphCursor !== 'object' || Array.isArray(graphCursor))
				throw new Error('expected an owned cursor');
			const changedAt = '2026-10-10T00:03:00.000Z';
			for (const order of ownedRows) order.updated_at = changedAt;
			const committed = ownedRows.slice(0, 40);
			let incremental: Json = {
				...graphCursor,
				waiting: [],
				phase: 'owned_sweep',
				after: '',
				upper: '0x0000000000774337',
				ownedAfter: committed.at(-1)?.id ?? ''
			};
			const changed = new Set<string>(committed.map((o) => o.id));
			let pages = 0;
			do {
				crossings = 0;
				firstFullRead = 0;
				const next: Effect.Success<ReturnType<typeof readOrderGraph>> = yield* readOrderGraph(
					['sales'],
					inst,
					incremental,
					makeCtx(),
					false,
					undefined,
					Effect.succeed('cost:abc')
				);
				if (!next) throw new Error('incremental page missing');
				expect(firstFullRead).toBeLessThanOrEqual(20);
				expect(next.affected.size).toBeGreaterThan(0);
				expect(next.affected.size).toBeLessThanOrEqual(20);
				for (const id of next.affected) {
					expect(changed.has(id)).toBe(false);
					changed.add(id);
				}
				const page: { readonly cursor: Json; readonly more: boolean } = yield* next.page([]);
				expect(crossings).toBeLessThanOrEqual(40);
				incremental = page.cursor;
				pages += 1;
				if (!page.more) break;
				expect(page.cursor).toMatchObject({
					phase: 'owned_sweep',
					token: '2026-10-10T00:00:00.000Z|cost:abc'
				});
			} while (pages < 60);
			expect(changed.size).toBe(N);
			expect(incremental).toMatchObject({ phase: 'finished', token: changedAt + '|cost:abc' });
		})
);

test.effect(
	'quiet ticks with waiting orders make zero workspace queries while preserving attention, and non-quiet idle ticks avoid full-table reads',
	() =>
		Effect.gen(function* () {
			const inst = Schema.decodeUnknownSync(
				Schema.declare<InstanceId<'kingdee'>>(
					(input): input is InstanceId<'kingdee'> => typeof input === 'string' && input.length > 0
				)
			)('kingdee');
			const decodeQuery = Schema.decodeUnknownSync(
				Schema.declare<OrderSourceContext['query']>(
					(input): input is OrderSourceContext['query'] => typeof input === 'function'
				)
			);
			const recordedQueries: Record<string, unknown>[] = [];
			const kingdeeStmts: string[] = [];
			const makeCtx = (): OrderSourceContext => ({
				configuration: {
					baseCurrency: 'CNY',
					branchNo: '0',
					maxWindowMinutes: 15,

					directWriteCreditLimit: false,
					stockLocks: false
				},
				query: decodeQuery((spec: unknown) => {
					const req = Predicate.isObject(spec) ? spec : {};
					recordedQueries.push(req);
					const out: Record<string, unknown> = {};
					for (const [model, q] of Object.entries(req)) {
						if (Predicate.isObject(q) && Predicate.isObject(q['aggregate'])) {
							out[model] =
								model === 'orders'
									? { count: 1697, max: { updated_at: '2026-10-10T00:00:00.000Z' } }
									: { count: 100 };
						} else {
							out[model] = { rows: [] };
						}
					}
					return Effect.succeed(out);
				}),
				request: (op: DatabaseRequest) => {
					const stmt =
						op.op === 'call' && typeof op.arguments.stmt === 'string' ? op.arguments.stmt : '';
					kingdeeStmts.push(stmt);
					if (stmt.includes('database_guid'))
						return Effect.succeed({
							rows: [
								{
									database_guid: '11111111-1111-1111-1111-111111111111',
									recovery_fork_guid: '22222222-2222-2222-2222-222222222222',
									observed_at: '2026-10-10T01:00:00.000Z',
									upper: '0x0000000000774337'
								}
							]
						});
					return Effect.succeed({ rows: [] });
				}
			});

			// Build a valid finished cursor that carries 46 waiting UUIDs + stored attention health.
			const baseWin = yield* orderWindow(makeCtx(), null, 500, () => '', { skipInitialScan: true });
			const waiting = Array.from(
				{ length: 46 },
				(_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
			);
			const seedOrders = yield* baseWin.with('token-orders').close(waiting, undefined, undefined, {
				code: 'orderSource',
				message: '46 orders waiting'
			});
			const seedGraph = yield* baseWin
				.with('2026-10-10T00:00:00.000Z|received:offsets:100:')
				.close(waiting, undefined, undefined, {
					code: 'documentReview',
					message: 'held for review'
				});
			const seedSales = yield* baseWin
				.with('2026-10-10T00:00:00.000Z|')
				.close(waiting, undefined, undefined, {
					code: 'documentReview',
					message: 'held for review'
				});

			// Migration must still check the old checkpoint before accepting a new date basis.
			for (const stale of [
				{ ...seedSales.cursor, source: 'other-database:other-branch' },
				{ ...seedSales.cursor, source: seedSales.cursor.source.split(':')[0] + ':other-branch' },
				{ ...seedSales.cursor, bookmark: '0xffffffffffffffff' },
				{ ...seedSales.cursor, protocol: 'broken' }
			]) {
				expect(yield* Effect.flip(readTransactions(inst, stale, makeCtx(), true))).toMatchObject({
					_tag: 'SourceRowInvalid',
					column: '$cursor'
				});
			}
			// An old date basis triggers a single re-read. The new cursor must retain cheap quiet ticks.
			const migrated = yield* readTransactions(inst, seedSales.cursor, makeCtx(), true);
			const migratedToken = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(
				migrated.cursor
			).token;
			expect(migratedToken).toContain('|noted:');
			const seedTx = yield* baseWin.with(migratedToken).close(waiting, undefined, undefined, {
				code: 'documentReview',
				message: 'held for review'
			});

			// Lines read before delivery batches existed are read once more, to take the batch each is due in.
			recordedQueries.length = 0;
			const batched = yield* readKingdeeOrderLines(inst, seedOrders.cursor, makeCtx(), true);
			expect(recordedQueries.some((q) => 'orders' in q)).toBe(true);
			const lineToken = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(
				batched.cursor
			).token;
			const seedLines = { ...seedOrders.cursor, token: lineToken };

			// Even with no writes since the last read, an old owner cursor must check the bindings once.
			recordedQueries.length = 0;
			const oldOrders = yield* baseWin.with('old-token').close([]);
			const upgraded = yield* readKingdeeOrders(
				inst,
				{ ...oldOrders.cursor, extent: 'sales' },
				makeCtx(),
				true
			);
			expect(recordedQueries.some((q) => 'user_profiles' in q)).toBe(true);
			const upgradedToken = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(
				upgraded.cursor
			).token;

			// 1. Quiet ticks (`local_unchanged = true`) with waiting orders: ZERO workspace Postgres queries,
			//    1 Kingdee ceiling probe per feed (0 window scans), and attention health preserved.
			recordedQueries.length = 0;
			kingdeeStmts.length = 0;
			const quietOrders = yield* readKingdeeOrders(
				inst,
				{ ...seedOrders.cursor, extent: 'sales', token: upgradedToken },
				makeCtx(),
				true
			);
			const quietLines = yield* readKingdeeOrderLines(inst, seedLines, makeCtx(), true);
			const quietTx = yield* readTransactions(inst, seedTx.cursor, makeCtx(), true);
			const quietPay = yield* readPaymentSource(inst, seedGraph.cursor, makeCtx(), true);
			const salesCursor = { ...seedSales.cursor, token: '2026-10-10T00:00:00.000Z|noted:' };
			const quietSales = yield* readSalesFactSource(inst, salesCursor, makeCtx(), true);
			expect(recordedQueries).toHaveLength(0);
			expect(kingdeeStmts).toHaveLength(5);
			expect(kingdeeStmts.every((stmt) => stmt.includes('database_guid'))).toBe(true);
			expect(quietOrders.health).toEqual({
				state: 'attention',
				code: 'orderSource',
				message: '46 orders waiting'
			});
			expect(quietLines.health).toEqual(quietOrders.health);
			expect(quietTx.health).toEqual({
				state: 'attention',
				code: 'documentReview',
				message: 'held for review'
			});
			expect(quietPay.health).toEqual(quietTx.health);
			expect(quietSales.health).toEqual(quietTx.health);

			// 2. Non-quiet ticks (`local_unchanged = false`) with 0 Kingdee changes and unchanged local watermarks:
			//    never scan confirmed orders, parties, source_payments, source_sales_lines, or full transactions.
			recordedQueries.length = 0;
			const firstOrders = yield* readKingdeeOrders(inst, seedOrders.cursor, makeCtx(), false);
			recordedQueries.length = 0;
			const idleOrders = yield* readKingdeeOrders(inst, firstOrders.cursor, makeCtx(), false);
			expect(idleOrders.rows).toEqual([]);
			expect(recordedQueries).toHaveLength(1);
			// Only drafts + count aggregates + user_profiles — never confirmed orders or party rows.
			expect(recordedQueries[0]?.['parties']).toMatchObject({ aggregate: { count: true } });
			expect(recordedQueries[0]?.['settlements']).toMatchObject({ aggregate: { count: true } });
			expect(recordedQueries[0]?.['orders']).toMatchObject({
				where: { linked: { eq: false } }
			});
			// an idle read keeps watching the drafts Kingdee may delete
			const watching = yield* readKingdeeOrders(
				inst,
				{
					...seedOrders.cursor,
					token: Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(
						firstOrders.cursor
					).token,
					waiting: [],
					extent: 'sales',
					drafts: ['sales:34135:34135']
				},
				makeCtx(),
				false
			);
			expect(watching.cursor).toMatchObject({ drafts: ['sales:34135:34135'] });
			// more of Kingdee to read begins the read again
			const extended = (extent: string) =>
				orderWindow(makeCtx(), { ...seedOrders.cursor, extent: 'sales' }, 500, () => '', {
					extent
				});
			expect((yield* extended('sales')).initial).toBe(false);
			expect((yield* extended('sales+purchasing')).initial).toBe(true);

			recordedQueries.length = 0;
			const idleTx = yield* readTransactions(inst, seedTx.cursor, makeCtx(), false);
			expect(idleTx.rows).toEqual([]);
			expect(idleTx.health).toEqual({
				state: 'attention',
				code: 'documentReview',
				message: 'held for review'
			});
			// Only 1 aggregate watermark query on orders + 1 narrow draft-deliveries query; zero full orders/transactions scans.
			expect(recordedQueries).toHaveLength(2);
			expect(recordedQueries[0]?.['orders']).toMatchObject({
				aggregate: { max: ['updated_at'] }
			});
			expect(recordedQueries[1]?.['transactions']).toMatchObject({
				where: { kind: { eq: 'delivery' }, status: { eq: 'draft' } }
			});

			recordedQueries.length = 0;
			const idlePay = yield* readPaymentSource(inst, seedGraph.cursor, makeCtx(), false);
			expect(idlePay.rows).toEqual([]);
			expect(idlePay.health).toEqual({
				state: 'attention',
				code: 'documentReview',
				message: 'held for review'
			});
			// Only 2 aggregate queries (orders max updated_at + invoice count); zero source_payments or transaction row reads.
			expect(recordedQueries).toHaveLength(2);
			expect(recordedQueries[0]?.['orders']).toMatchObject({
				aggregate: { max: ['updated_at'] }
			});
			expect(recordedQueries[1]?.['transactions']).toMatchObject({
				aggregate: { count: true }
			});

			recordedQueries.length = 0;
			const idleSales = yield* readSalesFactSource(inst, salesCursor, makeCtx(), false);
			expect(idleSales.rows).toEqual([]);
			expect(idleSales.health).toEqual({
				state: 'attention',
				code: 'documentReview',
				message: 'held for review'
			});
			// Only 1 aggregate query (orders max updated_at); zero source_sales_lines or order row reads.
			expect(recordedQueries).toHaveLength(1);
			expect(recordedQueries[0]?.['orders']).toMatchObject({
				aggregate: { max: ['updated_at'] }
			});
		})
);

test.effect(
	'a moved Kingdee header reads only the owned orders its FInterID names, and still updates the one it names',
	() =>
		Effect.gen(function* () {
			const inst = Schema.decodeUnknownSync(
				Schema.declare<InstanceId<'kingdee'>>(
					(input): input is InstanceId<'kingdee'> => typeof input === 'string' && input.length > 0
				)
			)('kingdee');
			const decodeQuery = Schema.decodeUnknownSync(
				Schema.declare<OrderSourceContext['query']>(
					(input): input is OrderSourceContext['query'] => typeof input === 'function'
				)
			);
			const partyId = fixtureId('parties', '10000000-0000-4000-8000-000000000002');
			const settleId = fixtureId('settlements', '20000000-0000-4000-8000-000000000002');
			const ownedOrder = {
				id: order,
				direction: 'sales',
				write_target: { account: 'a/b', branch: '0' },
				source_order_key: 'key',
				owner: fixtureId('sys_user', '40000000-0000-4000-8000-000000000002'),
				kingdee: {
					fid: '34135',
					reference: 'SO-OWNED',
					version: '000',
					status: 'issued',
					closed: false,
					exchange_rate: '1.0000000000'
				},
				currency: 'CNY',
				tax_inclusive: false,
				updated_at: '2026-10-01T00:00:00.000Z',
				line_count: 1,
				party: { external_code: '110' }
			};
			const reads: Record<string, unknown>[] = [];
			let upper = '0x0000000000774337';
			const moved = { ...(yield* header()), direction: 'sales', __key: `s${key(34135)}` };
			const ctx: OrderSourceContext = {
				configuration: {
					baseCurrency: 'CNY',
					branchNo: '0',
					maxWindowMinutes: 15,

					directWriteCreditLimit: false,
					stockLocks: false
				},
				query: decodeQuery((spec: unknown, onBatch?: OnBatch) => {
					const req = Predicate.isObject(spec) ? spec : {};
					reads.push(req);
					const out: Record<string, unknown> = {};
					for (const [model, q] of Object.entries(req))
						out[model] =
							Predicate.isObject(q) && Predicate.isObject(q['aggregate'])
								? { count: 1 }
								: model === 'orders' && onBatch
									? { rows: [ownedOrder] }
									: model === 'parties'
										? {
												rows: [
													{ id: partyId, external_code: '110', name: 'Cust', kind: 'customer' }
												]
											}
										: model === 'settlements'
											? { rows: [{ id: settleId, code: 'NET30' }] }
											: { rows: [] };
					if (!onBatch) return Effect.succeed(out);
					const [root] = Object.values(out);
					const rows = Predicate.isObject(root) && Array.isArray(root['rows']) ? root['rows'] : [];
					return Effect.gen(function* () {
						yield* onBatch(rows, { index: 0, last: true });
					});
				}),
				request: (op: DatabaseRequest) => {
					const stmt =
						op.op === 'call' && typeof op.arguments.stmt === 'string' ? op.arguments.stmt : '';
					if (stmt.includes('database_guid'))
						return Effect.succeed({
							rows: [
								{
									database_guid: '11111111-1111-1111-1111-111111111111',
									recovery_fork_guid: '22222222-2222-2222-2222-222222222222',
									observed_at: '2026-10-10T00:00:00.000Z',
									upper
								}
							]
						});
					return Effect.succeed({
						rows: stmt.includes('kingdee-order-window') ? [moved] : []
					});
				}
			};
			// Use the cursor produced by a real first read, including its profile fingerprint.
			const seed = yield* readKingdeeOrders(inst, null, ctx, false);
			upper = '0x0000000000774400';
			reads.length = 0;
			const page = yield* readKingdeeOrders(inst, seed.cursor, ctx, false);
			// the order the window names is still read back
			expect(page.rows).toHaveLength(1);
			expect(page.rows[0]).toMatchObject({ source_order_key: 'key' });
			// every read of owned orders names them: no ledger-wide order list
			const ownedReads = reads.flatMap((req) => {
				const orders = req['orders'];
				return Predicate.isObject(orders) &&
					!Predicate.isObject(orders['aggregate']) &&
					Predicate.isObject(orders['where']) &&
					Predicate.isObject(orders['where']['linked']) &&
					orders['where']['linked']['eq'] === true
					? [orders['where']]
					: [];
			});
			expect(ownedReads).toHaveLength(1);
			expect(ownedReads[0]).toMatchObject({
				or: expect.arrayContaining([{ kingdee_fid: { in: ['34135'] } }])
			});
		})
);

test.effect('a write batch reads its orders and their owners once, whatever its size', () =>
	Effect.gen(function* () {
		const decodeQuery = Schema.decodeUnknownSync(
			Schema.declare<OrderSourceContext['query']>(
				(input): input is OrderSourceContext['query'] => typeof input === 'function'
			)
		);
		const sourceKey = importedOrderKey(
			'11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222',
			'0',
			'33333333-3333-4333-8333-333333333333'
		);
		const imported = {
			id: order,
			number: 'TR-2026-0001',
			owner: fixtureId('sys_user', '40000000-0000-4000-8000-000000000003'),
			direction: 'sales',
			linked: true,
			ledger: 'kingdee',
			source_order_key: sourceKey,
			write_target: { account: 'a/b', branch: '0' },
			kingdee: {
				fid: '34135',
				reference: 'SO-OWNED',
				version: '000',
				status: 'issued',
				closed: false,
				exchange_rate: '1.0000000000'
			},
			currency: 'CNY',
			tax_inclusive: false,
			trade: { kind: 'domestic' },
			ordered_on: '2026-10-01',
			party: { external_code: '110' },
			payment_terms: { code: 'NET30' },
			lines: []
		};
		const reads: string[] = [];
		const ctx: OrderSourceContext = {
			configuration: {
				baseCurrency: 'CNY',
				branchNo: '0',
				maxWindowMinutes: 15,

				directWriteCreditLimit: false,
				stockLocks: false
			},
			query: decodeQuery((spec: unknown) => {
				const roots = Object.keys(Predicate.isObject(spec) ? spec : {});
				reads.push(...roots);
				return Effect.succeed(
					Object.fromEntries(
						roots.map((root) => [root, { rows: root === 'orders' ? [imported] : [] }])
					)
				);
			}),
			request: () => Effect.die(new Error('loading a write batch asks Kingdee nothing'))
		};
		const other = fixtureId('orders', '22222222-2222-4222-8222-222222222222');
		const writer = yield* orderWriter([order, other, order], ctx);
		expect(reads).toEqual(['orders', 'order_groups', 'order_lines', 'user_profiles']);
		// a line the import created answers its identity from the batch's orders, with no further read
		expect(writer.importedLineId({ order, source_entry_id: '1' })).toBe(
			`sales:0:34135:${sourceKey}:1`
		);
		expect(writer.importedLineId({ order: other, source_entry_id: '1' })).toBeNull();
		expect(reads).toHaveLength(4);
	})
);

for (const bill of [bills.sales, bills.purchasing]) {
	test.effect(
		`${bill.label} consolidates partial movements on selected same-SKU lines and invoices only the billed entries`,
		() =>
			Effect.gen(function* () {
				const other = fixtureId('orders', '22222222-2222-4222-8222-222222222222');
				const lineId = (fid: string, entry: string) =>
					fixtureId('order_lines', `00000000-0000-4000-9000-00000000${fid}${entry}`);
				const parent = (fid: string, id: typeof order) => ({
					direction: bill.direction,
					fid,
					order: id,
					currency: 'CNY',
					status: 'issued' as const,
					reference: bill.label + fid,
					lines: ['1', '2', '3'].map((entryId) => ({
						entryId,
						detailId: fid + entryId,
						itemId: '5861',
						unit: 'kg',
						quantity: BigDecimal.fromStringUnsafe('10'),
						lotNumber: null,
						netAmount: null,
						grossAmount: null,
						localLine: { id: lineId(fid, entryId), product_name: 'Resin' },
						upstream: null
					}))
				});
				const parents = [parent('101', order), parent('102', other)];
				const head = (fid: string, type: string) => ({
					__key: key(Number(fid)),
					fid,
					reference: 'D' + fid,
					type,
					date: '2026-10-01',
					checked_on: '2026-10-01',
					cancelled: false,
					rob: 1,
					currency: 'CNY',
					due_on: null
				});
				const entry = (id: number, src: string, source_entry: string, quantity: string) => ({
					__key: key(id),
					fid: '510',
					entry_id: String(id),
					source_type: src === '0' ? '0' : String(bill.type),
					source_fid: src,
					source_entry,
					item_id: '5861',
					unit: 'kg',
					quantity,
					lot: 'A'
				});
				const billed = (id: number, source_entry: string, quantity: string, amount: string) => ({
					...entry(id, '510', source_entry, quantity),
					fid: '610',
					detail_id: String(100 + id),
					source_type: String(bill.movement),
					net_amount: amount,
					gross_amount: amount
				});
				const db = fixture({
					ICStockBill: [head('510', String(bill.movement))],
					ICStockBillEntry: [
						entry(1, '101', '1', '4'),
						entry(2, '101', '3', '7'),
						entry(3, '102', '2', '5'),
						entry(4, '0', '0', '8')
					],
					[bill.invoice]: [head('610', bill.invoiceTypes[0])],
					[bill.invoice + 'Entry']: [
						billed(1, '2', '2', '20'),
						billed(2, '3', '3', '30'),
						billed(3, '4', '8', '80')
					]
				});
				const { documents: moves } = yield* readSalesDocuments(bill, parents, db, 'delivery');
				expect(
					moves.map((m) => [
						m.owner.fid,
						m.lines.map((l) => [l.localLine.id, BigDecimal.format(l.quantity)])
					])
				).toEqual([
					[
						'101',
						[
							[lineId('101', '1'), '4'],
							[lineId('101', '3'), '7']
						]
					],
					['102', [[lineId('102', '2'), '5']]]
				]);
				const { documents: invoices } = yield* readSalesDocuments(
					bill,
					parents,
					db,
					'invoice',
					moves
				);
				expect(
					invoices.map((m) => [
						m.owner.fid,
						m.lines.map((l) => l.localLine.id),
						m.total && BigDecimal.format(m.total)
					])
				).toEqual([
					['101', [lineId('101', '3')], '20'],
					['102', [lineId('102', '2')], '30']
				]);
				const onlyOrphans = fixture({
					ICStockBill: [head('510', String(bill.movement))],
					ICStockBillEntry: [entry(1, '0', '0', '5')],
					[bill.invoice]: [head('610', bill.invoiceTypes[0])],
					[bill.invoice + 'Entry']: [
						{ ...billed(1, '0', '5', '50'), source_type: '0', source_fid: '0' }
					]
				});
				for (const kind of ['delivery', 'invoice'] as const)
					expect((yield* readSalesDocuments(bill, parents, onlyOrphans, kind)).documents).toEqual(
						[]
					);
			})
	);
}
