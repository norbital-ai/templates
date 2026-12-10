import { SourceRowInvalid } from '../src/integration/kingdee/polling.js';
import { readdirSync, readFileSync } from 'node:fs';
import { Effect } from 'effect';
import { expect, it } from '@effect/vitest';
import type { DatabaseRequest } from '@norbital-ai/fuselage/engine';
import {
	sourceOrderBatch,
	sourceOrderDocument,
	settlementDate,
	termDueOn,
	type OrderPayload,
	type SourceOrderBindings
} from '../src/integration/kingdee/order-batch.js';
import {
	purchaseOrderKisSql,
	purchaseOrderSql,
	sourceOrderSql,
	sourceOrderUuid,
	submitOrder
} from '../src/integration/kingdee/submission.js';

const account = '11111111-1111-4111-8111-111111111111/11111111-1111-4111-8111-111111111111';
const payload: OrderPayload = {
	order_id: 'order-a',
	key: 'key-a',
	reference: "SO-';&<",
	direction: 'sales',
	write_target: { account, branch: '0' },
	owner_binding: { employeeId: '701', departmentId: '601' },
	ordered_on: '2026-10-26',
	currency: 'USD',
	tax_inclusive: true,
	party_code: '101',
	payment_terms: 'NET30',
	lines: [
		{
			id: 'line-a',
			product_code: '301',
			unit: 'kg',
			quantity: '5',
			unit_price: '12.6',
			discount_pct: '0',
			tax_rate: '13',
			net: '55.75',
			tax: '7.25',
			total: '63.00'
		}
	]
};
const bindings: SourceOrderBindings = {
	branchNo: '0',
	billerId: '1',
	employeeId: '701',
	departmentId: '601',
	partyId: '101',
	settlementId: '1',
	currencyId: '133',
	baseCurrency: 'CNY',
	rate: '7.2',
	packagingId: '',
	creditDays: 30,
	fromMonthEnd: false,
	items: [{ itemId: '301', unitId: '401' }]
};
const configuration = {
	baseCurrency: 'CNY',
	writeAccount: account,
	branchNo: '0',
	billerId: '1',
	currencyBindings: JSON.stringify({
		CNY: { id: '1', base: true },
		USD: { id: '133', base: false }
	}),
	settlementRules: JSON.stringify({ NET30: { creditDays: 30, fromMonthEnd: false } })
};
const lookupRows = [
	{ kind: 'party', local: '', id: '101', unit_id: '', unit_name: '', rate: '' },
	{ kind: 'settlement', local: '', id: '1', unit_id: '', unit_name: '', rate: '' },
	{ kind: 'employee', local: '', id: '701', unit_id: '', unit_name: '', rate: '' },
	{ kind: 'department', local: '', id: '601', unit_id: '', unit_name: '', rate: '' },
	{ kind: 'currency', local: '', id: '133', unit_id: '', unit_name: '', rate: '7.2' },
	{ kind: 'item', local: 'line-a', id: '301', unit_id: '401', unit_name: 'kg', rate: '' }
];
const context = (extraLookup: readonly (typeof lookupRows)[number][] = []) => {
	const calls: DatabaseRequest[] = [];
	return {
		configuration,
		calls,
		request: Effect.fnUntraced(function* (operation: DatabaseRequest) {
			calls.push(operation);
			if (operation.op !== 'call' || operation.procedure.name !== 'sp_executesql')
				throw new Error('Existing SQL RPC required');
			const { stmt } = operation.arguments;
			if (stmt !== sourceOrderSql && stmt !== purchaseOrderSql && stmt !== purchaseOrderKisSql)
				return { rows: [...lookupRows, ...extraLookup] };
			const hash = operation.arguments.fingerprint;
			if (typeof hash !== 'string') throw new Error('Fingerprint required');
			return { rows: [{ remote: '9002', hash }] };
		})
	};
};

it('projects the real sales header and all price/amount fields with precise foreign-currency math', () => {
	const batch = sourceOrderBatch(payload, bindings);
	expect(batch.header).toMatchObject({
		FTranType: '81',
		FCustID: '101',
		FEmpID: '701',
		FDeptID: '601',
		FSaleStyle: '102',
		FSettleDate: '2026-11-25T00:00:00'
	});
	expect(batch.header).not.toHaveProperty('FCheckerID');
	expect(batch.header).not.toHaveProperty('FCheckDate');
	expect(batch.items[0]).toMatchObject({
		FEntryID: '1',
		FItemID: '301',
		FUnitID: '401',
		Fauxprice: '11.15044248',
		FTaxPrice: '12.600000000000',
		FAmount: '55.75',
		FTaxAmt: '7.25',
		FAllAmount: '63.00',
		FAllStdAmount: '453.60'
	});
	expect(sourceOrderDocument(batch)).toContain('SO-&apos;;&amp;&lt;');
	expect(
		sourceOrderBatch(payload, { ...bindings, baseCurrency: 'KWD', rate: '7.12345' }).items[0]
			?.FAllStdAmount
	).toBe('448.777');
});

it('carries the approved discount into the source effective price and refuses inconsistent amounts', () => {
	const line = {
		...payload.lines[0],
		id: 'line-a',
		product_code: '301',
		unit: 'kg',
		quantity: '3',
		unit_price: '100',
		discount_pct: '10',
		tax_rate: '10',
		net: '270.00',
		tax: '27.00',
		total: '297.00'
	};
	const batch = sourceOrderBatch({ ...payload, tax_inclusive: false, lines: [line] }, bindings);
	expect(batch.items[0]).toMatchObject({
		Fauxprice: '90.000000000000',
		FTaxPrice: '99.00000000',
		FAmount: '270.00',
		FTaxAmt: '27.00',
		FAllAmount: '297.00'
	});
	expect(() =>
		sourceOrderBatch(
			{
				...payload,
				lines: [
					{
						...payload.lines[0],
						id: 'line-a',
						product_code: '301',
						unit: 'kg',
						quantity: '5',
						unit_price: '12.6',
						discount_pct: '0',
						tax_rate: '13',
						net: '1',
						tax: '7.25',
						total: '63.00'
					}
				]
			},
			bindings
		)
	).toThrow(SourceRowInvalid);
	expect(settlementDate('2026-12-15', 30, true)).toBe('2027-01-31');
	expect(settlementDate('2026-12-15', 60, true)).toBe('2027-01-31');
	expect(settlementDate('2026-12-15', 0, true)).toBe('2026-12-31');
});

it('an invoice falls due by its terms from its first delivery, a 票到 term from the invoice', () => {
	const net60 = { creditDays: 60, fromMonthEnd: false };
	// 货到60天付款: from delivery, whatever the invoice date
	expect(termDueOn(net60, '货到60天付款（电汇）', '2026-11-20', '2026-11-02')).toBe('2027-01-01');
	// no delivery read: from the invoice
	expect(termDueOn(net60, '货到60天付款', '2026-11-20', null)).toBe('2027-01-19');
	// 票到: from the invoice; 货到票到: from the later of the two
	expect(termDueOn(net60, '票到60天', '2026-11-20', '2026-11-02')).toBe('2027-01-19');
	expect(termDueOn(net60, '货到票到60天', '2026-11-20', '2026-11-25')).toBe('2027-01-24');
	// 月结: month end after the delivery month
	expect(
		termDueOn({ creditDays: 30, fromMonthEnd: true }, '月结30天', '2026-12-20', '2026-11-28')
	).toBe('2026-12-31');
});

it.effect('uses only the existing RPC with stable provenance and bound data on retries', () =>
	Effect.gen(function* () {
		const ctx = context();
		expect(yield* submitOrder(payload, ctx)).toBe('9002');
		expect(yield* submitOrder(payload, ctx)).toBe('9002');
		const writes = ctx.calls.filter(
			(operation) => operation.op === 'call' && operation.arguments.stmt === sourceOrderSql
		);
		expect(writes).toHaveLength(2);
		for (const operation of writes) {
			if (operation.op !== 'call') throw new Error('RPC required');
			expect(operation.transaction).toBe('serializable');
			expect(operation.arguments.correlation).toBe(
				yield* sourceOrderUuid(payload.order_id, payload.key)
			);
			expect(operation.arguments.stmt).not.toContain(payload.reference);
			expect(operation.arguments.document).toContain('SO-&apos;;&amp;&lt;');
		}
		expect(writes[0]).toEqual(writes[1]);
		expect(sourceOrderSql).toContain('dbo.ICMaxNum WITH (UPDLOCK,ROWLOCK)');
		expect(sourceOrderSql).toContain('FUUID=CAST(@correlation AS uniqueidentifier)');
		expect(sourceOrderSql).toContain('Source order line count differs');
		expect(sourceOrderSql.indexOf('Source order header differs')).toBeGreaterThan(
			sourceOrderSql.indexOf('INSERT INTO dbo.SEOrderEntry')
		);
		expect(sourceOrderSql).not.toMatch(/\bTHROW\b|\bMERGE\b|\bOPENJSON\b/);
	})
);

it('uses no SQL a Kingdee account set at compatibility level 100 refuses', () => {
	// an account set upgraded from SQL Server 2008 R2 to 2017 stays at level 100: TRY_* and OPENJSON need 110 and 130
	const directory = new URL('../src/integration/kingdee/', import.meta.url);
	for (const file of readdirSync(directory).filter((name) => name.endsWith('.ts')))
		expect(readFileSync(new URL(file, directory), 'utf8'), file).not.toMatch(
			/\bTRY_(CONVERT|CAST|PARSE)\b|\bOPENJSON\b/
		);
});

it.effect('keeps unpinned and retargeted orders out of the SQL connection', () =>
	Effect.gen(function* () {
		const ctx = context();
		const { write_target: _target, ...unpinned } = payload;
		for (const [order, config] of [
			[payload, { ...configuration, writeAccount: null }],
			[unpinned, configuration],
			[payload, { ...configuration, branchNo: '1' }],
			[payload, { ...configuration, writeAccount: account.replaceAll('1', '2') }]
		] as const) {
			expect(
				yield* Effect.flip(
					submitOrder(order, {
						...ctx,
						configuration: config
					})
				)
			).toMatchObject({ _tag: 'SourceRowInvalid', column: 'writeAccount' });
		}
		expect(ctx.calls).toHaveLength(0);
	})
);

it.effect('refuses unread entries and unmapped source IDs before network access', () =>
	Effect.gen(function* () {
		const ctx = context();
		expect(
			yield* Effect.flip(
				submitOrder(
					{ ...payload, lines: payload.lines.map((line) => ({ ...line, source_entry_id: '1' })) },
					ctx
				)
			)
		).toMatchObject({ _tag: 'SourceRowInvalid', column: 'FEntryID' });
		expect(
			yield* Effect.flip(submitOrder({ ...payload, party_code: 'customer-name' }, ctx))
		).toMatchObject({ _tag: 'SourceRowInvalid', column: 'party_code' });
		expect(ctx.calls).toHaveLength(0);
	})
);

it.effect('a PO is written on its own columns through the PO statement, against its supplier', () =>
	Effect.gen(function* () {
		const purchase = { ...payload, direction: 'purchasing' as const };
		const batch = sourceOrderBatch(purchase, bindings);
		expect(batch.header).toMatchObject({ FTranType: '71', FSupplyID: '101', FSettleID: '1' });
		expect(batch.header).not.toHaveProperty('FCustID');
		expect(batch.header).not.toHaveProperty('FAreaPS');
		const [item] = batch.items;
		expect(item).toMatchObject({
			FTaxRate: '13',
			FAmount: '55.75',
			FTaxAmount: '7.25',
			FAllAmount: '63.00'
		});
		expect(item?.FPrice).toBe(sourceOrderBatch(payload, bindings).items[0]?.FPrice);
		expect(item).not.toHaveProperty('FCESS');
		const ctx = context();
		expect(yield* submitOrder(purchase, ctx)).toBe('9002');
		const [lookup, write] = ctx.calls;
		expect(lookup?.op === 'call' && String(lookup.arguments.stmt)).toContain('dbo.t_Supplier');
		expect(write?.op === 'call' && write.arguments.stmt).toBe(purchaseOrderSql);
		expect(purchaseOrderSql).toContain("FTableName='POOrder'");
		// an order's lines are replaced only while it is unaudited and still holds the entries last read
		expect(purchaseOrderSql).toContain('ISNULL(FCheckerID,0)<>0');
		expect(purchaseOrderSql).toContain('DELETE actual FROM dbo.POOrderEntry');
		expect(sourceOrderSql).toContain('DELETE actual FROM dbo.SEOrderEntry');
		expect(sourceOrderSql).not.toContain('POOrder');
	})
);

it.effect('a KIS PO without FUUID correlates through FTplOrderID and writes VAT to FCess', () =>
	Effect.gen(function* () {
		const purchase = { ...payload, direction: 'purchasing' as const };
		const batch = sourceOrderBatch(purchase, bindings, { kisPurchase: true });
		expect(batch.header).toMatchObject({
			FTranType: '71',
			FSupplyID: '101',
			FPOStyle: '252',
			FAreaPS: '20302',
			FVersionNo: '000'
		});
		const [item] = batch.items;
		expect(item).toMatchObject({
			FTaxRate: '0',
			FCess: '13',
			FAuxQty: '5',
			FPlanMode: '14036',
			FMrpAutoClosed: '1'
		});
		const ctx = context([
			{ kind: 'po_schema', local: '', id: 'FTplOrderID', unit_id: 'kis', unit_name: '', rate: '' }
		]);
		expect(yield* submitOrder(purchase, ctx)).toBe('9002');
		const [, write] = ctx.calls;
		expect(write?.op === 'call' && write.arguments.stmt).toBe(purchaseOrderKisSql);
		expect(purchaseOrderKisSql).toContain('FTplOrderID=@correlation');
		expect(purchaseOrderKisSql).not.toContain('FUUID');
	})
);
