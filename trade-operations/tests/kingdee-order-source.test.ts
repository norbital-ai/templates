import { notedLines } from '../src/integration/kingdee/noted-invoices.js';
import { awaitsAudit, bills } from '../src/integration/kingdee/bills.js';
import { expect, it as test } from '@effect/vitest';
import { Effect, Predicate, Schema } from 'effect';
import type { InstanceId } from '@norbital-ai/fuselage';
import { DatabaseRequest } from '@norbital-ai/fuselage/engine';
import { fixtureId } from './test-runtime.js';
import { sourceOrderUuid } from '../src/integration/kingdee/submission.js';
import {
	headerUuidWindow,
	headerWindow,
	orderWindow,
	pairLines,
	readSourceOrderFamilies,
	familyProjection,
	selectByIds,
	readNativeRows,
	type OrderSourceContext
} from '../src/integration/kingdee/order-source.js';
import { importedOrderKey } from '../src/integration/kingdee/order-identity.js';
import { orderWriter, readKingdeeOrders } from '../src/integration/kingdee/orders.js';
import { type SqlRow } from '../src/integration/kingdee/polling.js';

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
		const { orders: result } = yield* readSourceOrderFamilies(bills.sales, yield* owned(), ctx);
		expect(result).toMatchObject([
			{ order, source: { fid: '34135', status: 'issued', lines: [{ number: '1' }] } }
		]);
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
				(yield* readSourceOrderFamilies(bills.sales, yield* owned(), unapproved)).orders[0]?.source
					.status
			).toBe('draft');
			for (const checker of ['-1', '1.5', 'not-an-id']) {
				const invalid = fixture({
					SEOrder: [yield* header({ checker, checked_on: null })],
					SEOrderEntry: [line]
				});
				expect(yield* readSourceOrderFamilies(bills.sales, yield* owned(), invalid)).toMatchObject({
					orders: [],
					broken: [{ order, column: 'checker' }]
				});
			}
			const inconsistent = fixture({
				SEOrder: [yield* header({ checker: null, checked_on: '2026-10-01' })],
				SEOrderEntry: [line]
			});
			expect(
				yield* readSourceOrderFamilies(bills.sales, yield* owned(), inconsistent)
			).toMatchObject({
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
		expect(yield* readSourceOrderFamilies(bills.sales, yield* owned(), ctx)).toMatchObject({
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
			expect(yield* readSourceOrderFamilies(bills.sales, yield* owned(), foreign)).toEqual({
				orders: [],
				broken: []
			});
			const imprecise = fixture({
				SEOrder: [yield* header()],
				SEOrderEntry: [{ ...line, unit_price: 2 }]
			});
			expect(yield* readSourceOrderFamilies(bills.sales, yield* owned(), imprecise)).toMatchObject({
				orders: [],
				broken: [{ order, column: 'unit_price' }]
			});
			// orders of 2019 hold two lines of one number: the second is named by its goods, a third of the same is not
			const numbered = (...details: readonly string[]) =>
				fixture({
					SEOrder: [duplicated],
					SEOrderEntry: [
						line,
						...details.map((id) => ({ ...line, __key: key(Number(id)), detail_id: id }))
					]
				});
			const duplicated = yield* header();
			const twoLines = yield* owned([ownedLine, { ...ownedLine, id: 'line-second' }]);
			expect(
				(yield* readSourceOrderFamilies(bills.sales, twoLines, numbered('51002'))).orders[0]?.source
					.lines
			).toMatchObject([{ entry: '1' }, { entry: '1:5861' }]);
			expect(
				yield* readSourceOrderFamilies(bills.sales, twoLines, numbered('51002', '51003'))
			).toMatchObject({ orders: [], broken: [{ column: 'FEntryID' }] });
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
test('an order Kingdee closed while its delivery waits for the audit is still open: its goods have not moved', () => {
	for (const [direction, movement] of [
		['sales', 21],
		['purchasing', 1]
	] as const) {
		const bill = bills[direction];
		const waits = awaitsAudit(bill, 'head');
		expect(waits).toContain(`dbo.${bill.order}Entry waiting`);
		expect(waits).toContain(`doc.FTranType=${movement} AND doc.FStatus=0`);
		// a line Kingdee or this workspace closed wants nothing more, whatever is on its way
		expect(waits).toContain('waiting.FMrpClosed=0');
		const closed = `CASE WHEN (head.FClosed<>0 OR head.FStatus=3) AND NOT ${waits} THEN 1 ELSE 0 END AS closed`;
		expect(headerWindow([direction])).toContain(closed);
		expect(familyProjection(bill)(['34135']).sql).toContain(closed);
	}
});
test.effect(
	'a first order window takes every live order, and skips the history scan when requested',
	() =>
		Effect.gen(function* () {
			const coldSql = headerWindow(['sales', 'purchasing'], true);
			expect(coldSql).toContain('head.FChangeMark=0');
			// an order Kingdee's own client entered may carry no UUID: it is read all the same
			expect(coldSql).not.toContain('IS NOT NULL');
			// every live order, closed and voided ones too
			for (const sql of [coldSql, headerWindow(['sales', 'purchasing'], false)])
				expect(sql).not.toContain('head.FClosed=0');

			const incSql = headerWindow(['sales', 'purchasing'], false);
			expect(incSql).toContain('head.FChangeMark=0');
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

					directWriteCreditLimit: false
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
			expect(ownedReads).toEqual([
				// the orders whose last edit Kingdee refused
				expect.objectContaining({ $sync: { kingdee: { status: { in: ['failed'] } } } }),
				expect.objectContaining({
					or: expect.arrayContaining([{ kingdee_fid: { in: ['34135'] } }])
				})
			]);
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

				directWriteCreditLimit: false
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
