import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal } from 'effect';
import { risksOf } from '../src/lib/delivery-risks.js';
import { project, type OpenLine } from '../src/lib/projection.js';

const TODAY = PlainDate.make('2027-01-06');
const line = (orderNumber: string, openQty: string, date: string | null, over = {}): OpenLine => ({
	lineId: orderNumber,
	line: null,
	orderId: null,
	orderNumber,
	direction: 'sales',
	linked: true,
	ownerId: null,
	ownerName: null,
	batchLabel: '',
	date: date === null ? null : PlainDate.unsafe(date),
	openQty,
	reserved: '0',
	unit: 'kg',
	createdAt: '2027-01-04T00:00:00Z',
	regionKey: 'group:SH',
	unaudited: false,
	held: false,
	...over
});
const told = (lines: readonly OpenLine[], stock = '100') =>
	risksOf({
		products: [
			{
				$id: 'resin',
				product: 'RESIN',
				code: 'R-1',
				projection: project({
					today: TODAY,
					stock: new Map([['group:SH', BigDecimal.fromStringUnsafe(stock)]]),
					unit: 'kg',
					lines
				})
			}
		],
		unplaced: [
			{ reference: 'Z', orderId: null, ownerId: null, product: 'X-9', why: 'unknown_product' }
		]
	}).map(({ name, reasons }) => [
		name,
		...reasons.map((reason) => (reason.kind === 'details' ? reason.missing : reason.kind))
	]);

test('the plan lists what might fail and nothing that is fine, the most urgent first', () => {
	expect(
		told([
			line('fine', '30', '2027-01-06'),
			line('long late', '10', '2026-12-02'),
			line('late sale', '10', '2027-01-02'),
			line('late purchase', '10', '2027-01-03', { direction: 'purchasing' }),
			line('undated purchase', '10', null, { direction: 'purchasing' }),
			line('no warehouse', '10', '2027-01-07', { regionKey: null, orderId: 'o' }),
			line('short later', '90', '2027-02-02'),
			line('short first', '70', '2027-01-20', { unaudited: true }),
			// waiting for an approval is no fault of the delivery
			line('held', '10', '2027-01-08', { held: true })
		])
	).toEqual([
		['short first', 'shortage', 'unaudited'],
		['short later', 'shortage'],
		['late sale', 'overdue_sale'],
		['long late', 'overdue_sale'],
		['late purchase', 'overdue_purchase'],
		['no warehouse', 'no_warehouse'],
		['undated purchase', 'no_date'],
		['Z', 'unknown_product']
	]);
});

test('a product whose quantity cannot be read is at risk as a whole', () => {
	expect(told([line('odd', '1', '2027-01-07', { unit: 'drum' })])).toEqual([
		['R-1', 'unreadable'],
		['Z', 'unknown_product']
	]);
});
