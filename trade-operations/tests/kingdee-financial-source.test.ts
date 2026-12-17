import { PlainDate } from '@norbital-ai/fuselage';
import { bills } from '../src/integration/kingdee/bills.js';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal, Effect } from 'effect';
import { fixtureId, sameDecimal } from './test-runtime.js';
import {
	mapPayments,
	mapSalesFacts,
	type FinancialDocument
} from '../src/integration/kingdee/financial-source.js';
import { SourceRowInvalid, type SqlRow } from '../src/integration/kingdee/polling.js';

const observed = '2026-10-26T03:00:00.000Z';
const owner = {
	order: fixtureId('orders', '019b76dc-51c8-7000-a2d1-819d9cbbbf03'),
	currency: 'CNY'
};
type Line = FinancialDocument['lines'][number];
const line = (set: Partial<Line> = {}): Line => ({
	entryId: '1',
	detailId: '201',
	unit: 'kg',
	quantity: BigDecimal.fromStringUnsafe('10'),
	lotNumber: 'lot-A',
	netAmount: null,
	grossAmount: null,
	localLine: { id: 'line-A' },
	upstream: null,
	...set
});
const document = (set: Partial<FinancialDocument> = {}): FinancialDocument => ({
	fid: '10',
	reference: 'XOUT10',
	issuedOn: PlainDate.make('2026-10-25'),
	currency: 'CNY',
	status: 'issued',
	owner,
	lines: [line()],
	...set
});
const invoice = (deliveryId = '10', set: Partial<FinancialDocument> = {}) =>
	document({
		fid: '20',
		reference: 'INV20',
		issuedOn: PlainDate.make('2026-11-02'),
		lines: [
			line({
				upstream: { fid: deliveryId, entryId: '1' },
				netAmount: BigDecimal.fromStringUnsafe('100'),
				grossAmount: BigDecimal.fromStringUnsafe('113')
			})
		],
		...set
	});
const payment = (set: SqlRow = {}): SqlRow => ({
	detail_id: '1',
	check_id: '100',
	source_type: '5',
	invoice_id: '20',
	invoice_entry: '1',
	receipt_id: '30',
	settled_on: '2026-10-26',
	received_on: '2026-10-24',
	amount: '9007199254740993.12',
	entry_amount: set.amount ?? '9007199254740993.12',
	contact_invoice: '20',
	receipt_reference: 'RC30',
	counterpart_reference: null,
	receipt_direction: '1',
	verified_cash: 1,
	currency: 'RMB',
	...set
});

test('a settlement spanning invoice lines adds its entries up without precision loss', () => {
	const source = invoice('10', {
		lines: [
			line({ grossAmount: BigDecimal.fromStringUnsafe('9007199254740993') }),
			line({ entryId: '2', detailId: '202', grossAmount: BigDecimal.fromStringUnsafe('0.12') })
		]
	});
	const facts = mapPayments(
		[
			payment({ entry_amount: '9007199254740993' }),
			payment({ detail_id: '2', invoice_entry: '2', entry_amount: '0.12' })
		],
		[source],
		observed,
		bills.sales
	);
	expect(facts).toHaveLength(1);
	expect(sameDecimal(facts[0]?.amount, '9007199254740993.12')).toBe(true);
	expect(facts[0]).toMatchObject({
		$id: 'receipt:100',
		external_code: 'receipt:100',
		order: owner.order,
		invoiceFid: '20',
		reference: 'RC30/100',
		kind: 'receipt',
		settled_on: '2026-10-26',
		received_on: '2026-10-24',
		currency: 'CNY',
		active: true
	});
});

test('cash stays on the precise invoice detail, even when two details share an SO line', () => {
	const lines = ['201', '202'].map((detailId, i) =>
		line({
			entryId: String(i + 1),
			detailId,
			grossAmount: BigDecimal.fromStringUnsafe(i ? '900' : '100')
		})
	);
	const facts = mapPayments(
		[payment({ amount: '40', invoice_entry: '1' })],
		[invoice('10', { lines })],
		observed,
		bills.sales
	);
	expect(facts[0]?.allocations).toMatchObject([
		{ line: 'invoice:20:201', amount: '40', gross: '100' }
	]);
});

test('several receipts settling one invoice are a payment each, and a credit note an offset', () => {
	const paid = (set: SqlRow) => payment({ amount: '113', ...set });
	const facts = mapPayments(
		[
			paid({ entry_amount: '41.70' }),
			paid({ detail_id: '2', receipt_id: '31', receipt_reference: 'RC31', entry_amount: '61.30' }),
			paid({
				detail_id: '3',
				source_type: '3',
				receipt_id: '21',
				receipt_reference: null,
				counterpart_reference: 'INVR21',
				receipt_direction: null,
				entry_amount: '10'
			})
		],
		[invoice()],
		observed,
		bills.sales
	);
	expect(
		facts.map(({ external_code, kind, reference, offset_against, amount }) => [
			external_code,
			kind,
			reference,
			offset_against,
			Number(amount)
		])
	).toEqual([
		['receipt:100:30', 'receipt', 'RC30/100', null, 41.7],
		['receipt:100:31', 'receipt', 'RC31/100', null, 61.3],
		['receipt:100:offset', 'offset', 'INV20/100', 'INVR21', 10]
	]);
	// the credit note settles under a header of its own
	const credit = mapPayments(
		[
			paid({
				amount: '-10',
				entry_amount: '-10',
				source_type: '3',
				invoice_id: '21',
				receipt_id: '20',
				receipt_reference: null,
				counterpart_reference: 'INV20',
				contact_invoice: '21',
				receipt_direction: null
			})
		],
		[invoice('10', { fid: '21', reference: 'INVR21' })],
		observed,
		bills.sales
	);
	expect(credit).toMatchObject([
		{ kind: 'offset', invoiceFid: '21', reference: 'INVR21/100', offset_against: 'INV20' }
	]);
	expect(Number(credit[0]?.amount)).toBe(-10);
});

test('settlement entries that name another invoice or kind, or miss their header total, are refused', () => {
	const conflicts: readonly SqlRow[] = [
		{ detail_id: '2', invoice_id: '21', entry_amount: '0' },
		{ detail_id: '2', source_type: '9', entry_amount: '0' },
		{ detail_id: '2', entry_amount: '1' }
	];
	for (const conflicting of conflicts)
		expect(() =>
			mapPayments([payment(), payment(conflicting)], [invoice()], observed, bills.sales)
		).toThrow(SourceRowInvalid);
});

test('unknown source lineage, missing joins and changing header data fail before producing payments', () => {
	const invalidRows: readonly SqlRow[] = [
		{ contact_invoice: '999' },
		{ receipt_direction: '0' },
		{ verified_cash: 0 },
		{ verified_cash: null },
		{ invoice_entry: '999' },
		{ amount: 1.23 },
		{ amount: '1.005' },
		{ settled_on: null },
		{ receipt_reference: '' }
	];
	for (const bad of invalidRows)
		expect(() => mapPayments([payment(bad)], [invoice()], observed, bills.sales)).toThrow(
			SourceRowInvalid
		);
	expect(() =>
		mapPayments(
			[payment(), payment({ detail_id: '2', amount: '1' })],
			[invoice()],
			observed,
			bills.sales
		)
	).toThrow(SourceRowInvalid);
	expect(() => mapPayments([payment(), payment()], [invoice()], observed, bills.sales)).toThrow(
		SourceRowInvalid
	);
});

test('a settlement of nothing is no payment, and a negative one is money given back', () => {
	expect(mapPayments([], [invoice()], observed, bills.sales)).toEqual([]);
	expect(mapPayments([payment({ amount: '0' })], [invoice()], observed, bills.sales)).toEqual([]);
	expect(() =>
		mapPayments([payment()], [invoice('10', { status: 'void' })], observed, bills.sales)
	).toThrow(SourceRowInvalid);
	expect(
		mapPayments([payment({ amount: '-10' })], [invoice()], observed, bills.sales)
	).toMatchObject([{ kind: 'refund' }]);
});

test('a settlement is in its invoice’s currency, foreign ones included', () => {
	const foreign = invoice('10', { currency: 'USD', owner: { ...owner, currency: 'USD' } });
	expect(
		mapPayments([payment({ currency: 'USD' })], [foreign], observed, bills.sales)
	).toMatchObject([{ currency: 'USD', amount: '9007199254740993.12' }]);
	expect(() => mapPayments([payment()], [foreign], observed, bills.sales)).toThrow(
		SourceRowInvalid
	);
});

test('a negative delivery maps as a return and keeps signed money', () => {
	const returned = document({
		fid: '12',
		reference: 'RET12',
		lines: [
			line({
				quantity: BigDecimal.fromStringUnsafe('-2'),
				netAmount: BigDecimal.fromStringUnsafe('-4'),
				grossAmount: BigDecimal.fromStringUnsafe('-4.52')
			})
		]
	});
	const facts = mapSalesFacts([returned], [], observed);
	expect(facts).toHaveLength(1);
	expect(facts[0]).toMatchObject({
		external_code: 'return:12:1',
		kind: 'return',
		quantity: '-2',
		net_amount: '-4',
		tax_amount: '-0.52',
		active: true
	});
});

test('a return with positive money is refused', () => {
	const returned = document({
		fid: '12',
		reference: 'RET12',
		lines: [
			line({
				quantity: BigDecimal.fromStringUnsafe('-2'),
				netAmount: BigDecimal.fromStringUnsafe('4'),
				grossAmount: BigDecimal.fromStringUnsafe('4.52')
			})
		]
	});
	expect(() => mapSalesFacts([returned], [], observed)).toThrow(SourceRowInvalid);
});

test('a linked red invoice reverses quantity and money without inventing a return delivery', () => {
	const red = document({
		fid: '21',
		reference: 'INVR21',
		issuedOn: PlainDate.make('2026-11-03'),
		lines: [
			line({
				upstream: { fid: '10', entryId: '1' },
				quantity: BigDecimal.fromStringUnsafe('-10'),
				netAmount: BigDecimal.fromStringUnsafe('-100'),
				grossAmount: BigDecimal.fromStringUnsafe('-113')
			})
		]
	});
	const facts = mapSalesFacts([document()], [invoice('10'), red], observed);
	const invoiced = facts.filter((fact) => fact.kind === 'invoice');
	expect(invoiced).toHaveLength(2);
	expect(invoiced[1]).toMatchObject({
		external_code: 'invoice:21:201',
		reference: 'INVR21/1',
		quantity: '-10',
		net_amount: '-100',
		tax_amount: '-13',
		active: true
	});
	expect(
		BigDecimal.isZero(
			BigDecimal.sumAll(invoiced.map((fact) => BigDecimal.fromStringUnsafe(fact.net_amount ?? '0')))
		)
	).toBe(true);
});

test('a red invoice whose amount sign disagrees with its quantity is refused', () => {
	const red = document({
		fid: '21',
		reference: 'INVR21',
		lines: [
			line({
				upstream: { fid: '10', entryId: '1' },
				quantity: BigDecimal.fromStringUnsafe('-10'),
				netAmount: BigDecimal.fromStringUnsafe('100'),
				grossAmount: BigDecimal.fromStringUnsafe('113')
			})
		]
	});
	expect(() => mapSalesFacts([document()], [red], observed)).toThrow(SourceRowInvalid);
});

test('invoice money is attributed to the precise delivery line instead of another shipment of the same local line', () => {
	const first = document(),
		second = document({ fid: '11', reference: 'XOUT11' });
	const facts = mapSalesFacts([first, second], [invoice('10')], observed);
	expect(facts).toHaveLength(3);
	expect(facts[0]).toMatchObject({
		external_code: 'shipment:10:1',
		order_line: 'line-A',
		active: true
	});
	expect(sameDecimal(facts[0]?.net_amount, '100')).toBe(true);
	expect(sameDecimal(facts[0]?.tax_amount, '13')).toBe(true);
	expect(facts[1]?.net_amount).toBeNull();
	expect(facts[2]).toMatchObject({
		external_code: 'invoice:20:201',
		kind: 'invoice',
		business_on: '2026-11-02',
		reference: 'INV20/1'
	});
	expect(sameDecimal(facts[2]?.net_amount, '100')).toBe(true);
	expect(facts.every((fact) => fact.freight === null && fact.unit_cost === null)).toBe(true);
});

test('partially invoiced deliveries retain their actual quantity while financial amounts remain unknown', () => {
	const billed = invoice('10', {
		lines: [
			line({
				quantity: BigDecimal.fromStringUnsafe('5'),
				upstream: { fid: '10', entryId: '1' },
				netAmount: BigDecimal.fromStringUnsafe('50'),
				grossAmount: BigDecimal.fromStringUnsafe('56.5')
			})
		]
	});
	const [fact, invoiced] = mapSalesFacts([document()], [billed], observed);
	expect(sameDecimal(fact?.quantity, '10')).toBe(true);
	expect(fact?.net_amount).toBeNull();
	expect(fact?.tax_amount).toBeNull();
	expect(sameDecimal(invoiced?.quantity, '5')).toBe(true);
	expect(sameDecimal(invoiced?.net_amount, '50')).toBe(true);
});

test('an invoice carries its delivery line cost only for the billed quantity', () => {
	const counted = 'CNY';
	const costed = document({
		lines: [
			line({
				quantity: BigDecimal.fromStringUnsafe('10'),
				costAmount: BigDecimal.fromStringUnsafe('5.1234567891')
			})
		]
	});
	const partial = invoice('10', {
		lines: [
			line({
				quantity: BigDecimal.fromStringUnsafe('4'),
				upstream: { fid: '10', entryId: '1' },
				netAmount: BigDecimal.fromStringUnsafe('40'),
				grossAmount: BigDecimal.fromStringUnsafe('45.2')
			})
		]
	});
	const [shipment, invoiced] = mapSalesFacts([costed], [partial], observed, counted);
	expect(sameDecimal(shipment?.booked_cost, '5.1234567891')).toBe(true);
	expect(sameDecimal(invoiced?.booked_cost, '2.0493827156')).toBe(true);
	expect(invoiced?.booked_cost_currency).toBe('CNY');
	expect(mapSalesFacts([costed], [partial], observed)[1]?.booked_cost).toBeNull();
});

test('invoice evidence cannot cross its delivery order or line', () => {
	for (const changed of [
		invoice('10', {
			owner: { ...owner, order: fixtureId('orders', '019b76dc-55b0-7000-843e-8a138a0a4dae') }
		}),
		invoice('10', { currency: 'USD' }),
		invoice('10', {
			lines: [line({ upstream: { fid: '10', entryId: '1' }, localLine: { id: 'another-line' } })]
		})
	])
		expect(() => mapSalesFacts([document()], [changed], observed)).toThrow(SourceRowInvalid);
});

test('void deliveries stay as inactive evidence and void invoices do not supply current financial amounts', () => {
	const fact = mapSalesFacts(
		[document({ status: 'void' })],
		[invoice('10', { status: 'void' })],
		observed
	)[0];
	expect(fact).toMatchObject({ active: false, net_amount: null, tax_amount: null });
});

test('withholds overallocated invoice cost without dropping either invoice revenue', () => {
	const costed = document({ lines: [line({ costAmount: BigDecimal.fromStringUnsafe('30') })] });
	const facts = mapSalesFacts([costed], [invoice(), invoice('10', { fid: '21' })], observed, 'CNY');
	expect(
		facts
			.filter((fact) => fact.kind === 'invoice')
			.map((fact) => [sameDecimal(fact.net_amount, '100'), fact.booked_cost])
	).toEqual([
		[true, null],
		[true, null]
	]);
	expect(sameDecimal(facts.find((fact) => fact.kind === 'shipment')?.booked_cost, '30')).toBe(true);
});
