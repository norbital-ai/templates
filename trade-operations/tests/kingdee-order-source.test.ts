import { bills } from '../src/integration/kingdee/bills.js';
import { expect, it as test } from '@effect/vitest';
import { Effect, Predicate, Schema } from 'effect';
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
	readNativeRows,
	readSalesDocuments,
	type OrderSourceContext
} from '../src/integration/kingdee/order-source.js';
import { readKingdeeOrderLines, readKingdeeOrders } from '../src/integration/kingdee/orders.js';
import { SourceUnavailable, type SqlRow } from '../src/integration/kingdee/polling.js';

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
			const decodeQuery = Schema.decodeUnknownSync(
				Schema.declare<OrderSourceContext['query']>(
					(input): input is OrderSourceContext['query'] => typeof input === 'function'
				)
			);
			const makeCtx = (): OrderSourceContext => ({
				configuration: {
					baseCurrency: 'CNY',
					branchNo: '0',
					maxWindowMinutes: 15,
					directApproveOrders: false,
					directWriteCreditLimit: false
				},
				query: decodeQuery((spec: unknown) => {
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
					const out: Record<string, { rows: unknown[] }> = {};
					if ('orders' in req) {
						const ord = req['orders'];
						const status =
							Predicate.isObject(ord) &&
							Predicate.isObject(ord['where']) &&
							Predicate.isObject(ord['where']['status'])
								? ord['where']['status']['eq']
								: undefined;
						out['orders'] = { rows: status === 'draft' ? [] : ownedRows };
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
										source_entry_id: l.source_entry_id,
										$sync: { kingdee: { status: 'synced' } }
									}))
								)
						};
					}
					if ('products' in req)
						out['products'] = {
							rows: [{ id: prodId, external_code: '5861', name: 'Resin', spec: null, unit: 'kg' }]
						};
					if ('parties' in req)
						out['parties'] = {
							rows: [{ id: partyId, external_code: '101', name: 'Cust', kind: 'customer' }]
						};
					if ('settlements' in req) out['settlements'] = { rows: [{ id: settleId, code: 'JF01' }] };
					if ('sys_user' in req) out['sys_user'] = { rows: [] };
					if ('user_profiles' in req) out['user_profiles'] = { rows: [] };
					if ('commission_rules' in req) out['commission_rules'] = { rows: [] };
					if ('commercial_settings' in req) out['commercial_settings'] = { rows: [] };
					if ('transactions' in req) out['transactions'] = { rows: [] };
					return Effect.succeed(out);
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
									upper: '0x0000000000774337',
									po_corr_col: '',
									po_has_cess: 0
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
			expect(orderCursor).toMatchObject({ finish: true, bookmark: '0x0000000000774337' });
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
			expect(lineCursor).toMatchObject({ finish: true, bookmark: '0x0000000000774337' });
			expect(lineCursor).not.toHaveProperty('ownedAfter');

			// 3. readOrderGraph paginates >1000 touched orders cleanly while preserving local token across pages
			let graphCursor: Json | null = null;
			let graphPages = 0;
			let totalAffected = 0;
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
					Effect.succeed('cost:abc')
				);
				expect(graph).not.toBeNull();
				if (graph === null) break;
				totalAffected += graph.affected.size;
				const page: { readonly cursor: Json; readonly more: boolean } = yield* graph.page([]);
				expect(crossings).toBeLessThanOrEqual(40);
				const decoded = Schema.decodeUnknownSync(CursorToken)(page.cursor);
				expect(decoded.token?.endsWith('|cost:abc')).toBe(true);
				graphCursor = page.cursor;
				graphPages += 1;
				if (!page.more) break;
			} while (graphPages < 30);
			expect(graphPages).toBeGreaterThan(1);
			expect(totalAffected).toBe(N);
			expect(graphCursor).toMatchObject({
				finish: true,
				bookmark: '0x0000000000774337',
				token: '2026-10-10T00:00:00.000Z|cost:abc'
			});
			expect(graphCursor).not.toHaveProperty('ownedAfter');
		})
);
