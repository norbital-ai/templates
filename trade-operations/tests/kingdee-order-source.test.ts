import { bills } from '../src/integration/kingdee/bills.js';
import { expect, it as test } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import { DatabaseRequest, type Json } from '@norbital-ai/fuselage/engine';
import { fixtureId, sameDecimal } from './test-runtime.js';
import { sourceOrderUuid } from '../src/integration/kingdee/submission.js';
import {
	headerUuidWindow,
	headerWindow,
	orderWindow,
	pairLines,
	readOwnedSales,
	readNativeRows,
	readSalesDocuments
} from '../src/integration/kingdee/order-source.js';
import type { SqlRow } from '../src/integration/kingdee/polling.js';

const key = (value: number) => String(value).padStart(20, '0');
const order = fixtureId('orders', '11111111-1111-4111-8111-111111111111');
const ownedLine = {
	id: 'line-owned',
	source_entry_id: null,
	product_code: '5861',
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
			const entry = (number: string, item = '5861') => ({
				entry: number,
				detail: number,
				item,
				unit: 'kg',
				quantity: '1',
				exclusive: '1',
				inclusive: '1',
				tax_rate: '0',
				net: '1',
				tax: '0',
				total: '1'
			});
			const lines = [
				{ id: 'b-added-second', source_entry_id: null, product_code: '5861' },
				{ id: 'z-bound', source_entry_id: '3', product_code: '5861' },
				{ id: 'a-added-first', source_entry_id: null, product_code: '5861' }
			];
			const pairs = pairLines(lines, [entry('3'), entry('8'), entry('9')]);
			expect(pairs.get('3')?.id).toBe('z-bound');
			expect(pairs.get('8')?.id).toBe('a-added-first');
			expect(pairs.get('9')?.id).toBe('b-added-second');
			expect(pairLines(lines, [entry('3'), entry('8', '9999')]).get('8')).toBeUndefined();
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
			const table = Object.keys(records).find((name) => statement.includes(`FROM dbo.${name} `));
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
test.effect('owned ERP order uses the order FUUID and captured integer IDs for child reads', () =>
	Effect.gen(function* () {
		const ownHeader = yield* header();
		const ctx = fixture({ SEOrder: [ownHeader], SEOrderEntry: [line] });
		const result = yield* readOwnedSales(bills.sales, yield* owned(), ctx);
		expect(result[0]).toMatchObject({ fid: '34135', order, currency: 'CNY', status: 'issued' });
		expect(result[0]?.lines[0]?.localLine.id).toBe('line-owned');
		const [headCall, lineCall] = ctx.calls;
		expect(headCall).toMatchObject({
			op: 'call',
			arguments: {
				branch: '0',
				ids: `<ids><id>${String(ownHeader.uuid).toLowerCase()}</id></ids>`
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
			expect((yield* readOwnedSales(bills.sales, yield* owned(), unapproved))[0]?.status).toBe(
				'draft'
			);
			for (const checker of ['-1', '1.5', 'not-an-id']) {
				const invalid = fixture({
					SEOrder: [yield* header({ checker, checked_on: null })],
					SEOrderEntry: [line]
				});
				expect(
					yield* Effect.flip(readOwnedSales(bills.sales, yield* owned(), invalid))
				).toMatchObject({
					_tag: 'SourceRowInvalid',
					column: 'checker'
				});
			}
			const inconsistent = fixture({
				SEOrder: [yield* header({ checker: null, checked_on: '2026-10-01' })],
				SEOrderEntry: [line]
			});
			expect(
				yield* Effect.flip(readOwnedSales(bills.sales, yield* owned(), inconsistent))
			).toMatchObject({
				_tag: 'SourceRowInvalid',
				column: 'checker'
			});
		})
);
test.effect('an archive flag alone cannot prove either a live source order or a genuine void', () =>
	Effect.gen(function* () {
		const ctx = fixture({
			SEOrder: [yield* header({ cancelled: true, archive: 1 })],
			SEOrderEntry: [line]
		});
		expect(yield* Effect.flip(readOwnedSales(bills.sales, yield* owned(), ctx))).toMatchObject({
			_tag: 'SourceRowInvalid',
			column: 'FChangeMark'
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
			expect(
				yield* Effect.flip(readOwnedSales(bills.sales, yield* owned(), foreign))
			).toMatchObject({
				_tag: 'SourceRowInvalid',
				column: 'FUUID'
			});
			const imprecise = fixture({
				SEOrder: [yield* header()],
				SEOrderEntry: [{ ...line, unit_price: 2 }]
			});
			expect(
				yield* Effect.flip(readOwnedSales(bills.sales, yield* owned(), imprecise))
			).toMatchObject({
				_tag: 'SourceRowInvalid',
				column: 'unit_price'
			});
			const duplicatePosition = fixture({
				SEOrder: [yield* header()],
				SEOrderEntry: [line, { ...line, __key: key(51002), detail_id: '51002' }]
			});
			const twoLines = yield* owned([ownedLine, { ...ownedLine, id: 'line-second' }]);
			expect(
				yield* Effect.flip(readOwnedSales(bills.sales, twoLines, duplicatePosition))
			).toMatchObject({
				_tag: 'SourceRowInvalid',
				column: 'FEntryID'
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
			const sales = yield* readOwnedSales(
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
				[],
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

test.effect(
	'cold-start order windows push live/open/UUID filters into SQL and skip history scans when requested',
	() =>
		Effect.gen(function* () {
			const poSchema = { corrCol: 'FTplOrderID' as const, hasCess: true };
			const coldSql = headerWindow(['sales', 'purchasing'], poSchema, true);
			expect(coldSql).toContain('head.FChangeMark=0');
			expect(coldSql).toContain(
				"head.FUUID IS NOT NULL AND LTRIM(RTRIM(CONVERT(varchar(36),head.FUUID)))<>''"
			);
			expect(coldSql).toContain(
				"head.FTplOrderID IS NOT NULL AND LTRIM(RTRIM(CONVERT(varchar(36),head.FTplOrderID)))<>''"
			);
			expect(coldSql).toContain('head.FCancellation=0 AND head.FClosed=0 AND head.FStatus<>3');

			const incSql = headerWindow(['sales', 'purchasing'], poSchema, false);
			expect(incSql).toContain('head.FChangeMark=0');
			expect(incSql).not.toContain('head.FCancellation=0 AND head.FClosed=0 AND head.FStatus<>3');

			const lineSql = headerUuidWindow(['sales', 'purchasing'], poSchema);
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
								upper: '0x0000000000774337',
								po_corr_col: 'FTplOrderID',
								po_has_cess: 1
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
				finish: true
			});
		})
);
