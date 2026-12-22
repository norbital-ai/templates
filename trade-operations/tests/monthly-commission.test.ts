import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { BigDecimal as D, Effect } from 'effect';
import { receiptPortions } from '../src/lib/commission-cash.js';
import { commissionRule } from '../src/lib/commission-expressions.js';
import {
	beforeCommissionPlan,
	commissionMark,
	commissionRead,
	commissionReceipts,
	commissionRows,
	paidInTime,
	readCommission,
	type CommissionInput
} from '../src/lib/monthly-commission.js';
import { firstOfMonth } from '../src/lib/period.js';
import { businessRows } from './business-source.js';
import { commissionRule as writeRule, commissionSale } from './commission-kit.js';
import { bindKingdeeOwner, workspace } from './kit.js';
import { commissionTableOf } from './reads.js';
import { sourceOrder, sourcePayment, sourceTransaction } from './synced-kit.js';
import { fixtureId } from './test-runtime.js';

const RULE = {
	currency: 'SGD',
	effective_on: PlainDate.make('2026-10-01'),
	active: true,
	basis_unit: 't',
	fixed_rate: '0',
	spread_pct: '0',
	eligibility_expression: 'true',
	amount_expression: 'net * 0.1',
	parameters: []
} as const;
it('pays an order by the latest rule of its currency that is on and dated no later than it', () => {
	const rules = [
		{ ...RULE, effective_on: PlainDate.make('2026-05-01'), fixed_rate: '2' },
		{ ...RULE, effective_on: PlainDate.make('2026-01-01'), fixed_rate: '1' },
		{ ...RULE, effective_on: PlainDate.make('2026-06-01'), fixed_rate: '3', active: false },
		{
			...RULE,
			effective_on: PlainDate.make('2026-07-01'),
			fixed_rate: '9',
			currency: 'USD' as const
		}
	];
	const rate = (ordered_on: string) =>
		commissionRule(rules, { currency: 'SGD', ordered_on: PlainDate.unsafe(ordered_on) })
			?.fixed_rate;
	expect(['2025-12-31', '2026-01-01', '2026-04-30', '2026-05-01', '2026-08-01'].map(rate)).toEqual([
		undefined,
		'1',
		'1',
		'2',
		'2'
	]);
});
it('leaves an order from before its currency had a commission rule out of commission', () => {
	const before = (currency: 'SGD' | 'USD', ordered_on: string) =>
		beforeCommissionPlan({ currency, ordered_on: PlainDate.unsafe(ordered_on) }, [
			{ currency: 'SGD', effective_on: PlainDate.make('2026-05-01') },
			{ currency: 'SGD', effective_on: PlainDate.make('2026-08-01') }
		]);
	expect(before('SGD', '2026-04-30')).toBe(true);
	expect(before('SGD', '2026-05-01')).toBe(false);
	// no rule at all is something to put right, not a reason to leave it out
	expect(before('USD', '2026-04-30')).toBe(false);
});
it('each receipt earns its share, an overpayment earns nothing, and a refund takes its share back', () => {
	const portions = (gross: string, receipts: readonly string[], full = '10') =>
		receiptPortions(D.fromStringUnsafe(full), gross, receipts, 2).map(D.format);
	expect(portions('100', ['40', '70', '-30', '20'])).toEqual(['4', '6', '-2', '2']);
	// nothing was invoiced: nothing is earned
	expect(portions('0', ['40'])).toEqual(['0']);
	// a credit note is negative, as is the money that settles it
	expect(portions('-60', ['-30', '-30'], '-15')).toEqual(['-7.5', '-7.5']);
});
it('conserves cents however a payment is split', () => {
	for (let i = 1; i <= 311; i++) {
		const parts = [1 + ((i * 541) % 997), 1 + ((i * 131) % 733), 1 + ((i * 53) % 401)];
		const full = D.make(BigInt(i * 71), 2);
		const gross = String(parts.reduce((sum, part) => sum + part, 0));
		expect(D.equals(D.sumAll(receiptPortions(full, gross, parts.map(String), 2)), full)).toBe(true);
	}
});

it('money counts by the day it arrived, up to 30 days after the invoice', () => {
	const issued = PlainDate.make('2026-10-15');
	const paid = (received_on: string | null, settled_on: string) =>
		paidInTime(
			{
				received_on: received_on === null ? null : PlainDate.unsafe(received_on),
				settled_on: PlainDate.unsafe(settled_on)
			},
			issued
		);
	// the 30th day counts and the 31st does not; money paid in advance is in time
	expect(paid('2026-11-14', '2026-11-14')).toBe(true);
	expect(paid('2026-11-15', '2026-11-15')).toBe(false);
	expect(paid('2026-09-01', '2026-10-20')).toBe(true);
	// accounting may match it to the invoice weeks later
	expect(paid('2026-11-10', '2026-12-20')).toBe(true);
	expect(paid(null, '2026-11-15')).toBe(false);
});

const seller = fixtureId('sys_user', 'seller');
type Order = CommissionInput['orders'][number];
/** One order, invoice and line each, worth 1,000 at a commission of 10%. */
const sale = (i: number) => {
	const order = fixtureId('orders', `order-${i}`);
	const line = fixtureId('order_lines', `line-${i}`);
	const invoice = fixtureId('transactions', `invoice-${i}`);
	const fact: CommissionInput['facts'][number] = {
		id: fixtureId('trade_lines', `fact-${i}`),
		external_code: `invoice:${i}:1`,
		order_line: line,
		reference: `INV-${i}`,
		unit: 'kg',
		quantity: '500',
		currency: 'SGD',
		net: '1000.00',
		tax: '0',
		dated_on: PlainDate.make('2026-10-15'),
		order
	};
	const sold: Order = {
		id: order,
		number: `TR-${i}`,
		direction: 'sales',
		linked: true,
		kingdee: {
			fid: String(i + 1),
			reference: `SO-${i}`,
			version: '1',
			status: 'issued',
			closed: false,
			exchange_rate: '1',
			owner_verified: true
		},
		owner: seller,
		warehouse: null,
		currency: 'SGD',
		ordered_on: PlainDate.make('2026-10-01'),
		party: { external_code: 'C' },
		lines: [
			{
				id: line,
				product: fixtureId('products', 'product'),
				product_code: 'P',
				product_name: 'Resin',
				unit: 'kg',
				quantity: '500',
				net: '1000.00',
				floor_net: '1.50'
			}
		]
	};
	const pays = (amount: string, received: string, matched = received) => ({
		id: fixtureId('source_payments', `pay-${i}-${amount}-${matched}`),
		order,
		invoice,
		kind: amount.startsWith('-') ? ('refund' as const) : ('receipt' as const),
		reference: `R-${i}-${matched}`,
		amount,
		allocations: [{ line: `invoice:${i}:1`, gross: '1000', amount }],
		received_on: PlainDate.unsafe(received),
		settled_on: PlainDate.unsafe(matched),
		active: true
	});
	return {
		fact,
		order: sold,
		invoice: {
			id: invoice,
			order,
			erp_id: `invoice:${i}`,
			reference: `INV-${i}`,
			currency: 'SGD' as const,
			employee: '701'
		},
		pays
	};
};
const book = (rules: CommissionInput['book']['rules']) => ({ rules, floors: [], warehouses: [] });
const lines = (month: string, over: Partial<CommissionInput>) =>
	commissionReceipts({
		invoices: [],
		payments: [],
		facts: [],
		orders: [],
		sellers: new Map([['701', seller]]),
		book: book([RULE]),
		...over
	}).filter(({ period }) => period === month);
const table = (month: string, over: Partial<CommissionInput>) =>
	commissionRows(lines(month, over), [{ id: seller, name: 'Seller' }]);

it('adds up thousands of invoices, each earning only in the month its money was matched', () => {
	const sales = Array.from({ length: 2000 }, (_, i) => sale(i));
	const input = {
		invoices: sales.map(({ invoice }) => invoice),
		facts: sales.map(({ fact }) => fact),
		orders: sales.map(({ order }) => order),
		payments: sales.flatMap(({ pays }, i) =>
			i < 20
				? [pays('600.00', '2026-10-20'), pays('400.00', '2026-11-10')]
				: i === 20
					? [pays('1000.00', '2026-11-05'), pays('-100.00', '2026-12-01')]
					: i === 21
						? // paid in full in October: a later overpayment earns nothing
							[pays('1000.00', '2026-10-25'), pays('50.00', '2026-11-03')]
						: // 31 days after the invoice
							[pays('1000.00', '2026-11-15')]
		)
	};
	expect(table('2026-11-01', input)).toEqual([
		{
			$id: expect.any(String),
			owner_name: 'Seller',
			currency: 'SGD',
			invoices: 21,
			amount: '900.00',
			unresolved: 0
		}
	]);
	expect(table('2026-10-01', input)).toMatchObject([{ invoices: 21, amount: '1300.00' }]);
	// a refund takes its share back, however late it comes
	expect(table('2026-12-01', input)).toMatchObject([{ invoices: 1, amount: '-10.00' }]);
});

it('leaves out what earns nothing, and names what it cannot work out yet, never as zero', () => {
	const { fact, order, invoice, pays } = sale(0);
	if (!order.kingdee) throw new Error('Expected a linked order');
	const all = {
		invoices: [invoice],
		payments: [pays('600.00', '2026-10-20')],
		facts: [fact],
		orders: [order]
	};
	const october = (over: Partial<CommissionInput>) => table('2026-10-01', { ...all, ...over });
	expect(october({})).toMatchObject([{ invoices: 1, amount: '60.00', unresolved: 0 }]);
	// an invoice of two lines is one invoice
	const other = {
		...fact,
		id: fixtureId('trade_lines', 'second-line'),
		external_code: 'invoice:0:2',
		reference: 'INV-0'
	};
	expect(
		october({
			facts: [fact, other],
			payments: [
				{
					...pays('600.00', '2026-10-20'),
					allocations: [fact, other].map(({ external_code }) => ({
						line: external_code,
						gross: '1000',
						amount: '300.00'
					}))
				}
			]
		})
	).toMatchObject([{ invoices: 1, amount: '60.00' }]);
	for (const changed of [
		{ ...order, linked: false },
		{ ...order, kingdee: { ...order.kingdee, status: 'void' as const } }
	])
		expect(october({ orders: [changed] })).toEqual([]);

	const from = (on: string) =>
		book([{ ...RULE, active: false, effective_on: PlainDate.unsafe(on) }]);
	// an order from before commission began is outside it; after that a missing rule is shown, never summed as zero
	expect(october({ book: from('2026-10-02') })).toEqual([]);
	expect(october({ book: from('2026-10-01') })).toMatchObject([{ amount: '0.00', unresolved: 1 }]);

	const payment = pays('600.00', '2026-10-20');
	for (const line of ['invoice:1:1', 'invoice:0:2'])
		expect(
			october({
				payments: [{ ...payment, allocations: [{ line, gross: '1000', amount: '600.00' }] }]
			})
		).toMatchObject([{ amount: '0.00', unresolved: 1 }]);
	// from a receipt that does not fit on, none of that invoice's money can be placed; what came before it stands
	const later = lines('2026-10-01', {
		...all,
		payments: [
			pays('300.00', '2026-10-18'),
			{ ...pays('200.00', '2026-10-20'), amount: '199.00' },
			pays('100.00', '2026-10-22')
		]
	});
	expect(later.map(({ status, reason, amount }) => ({ status, reason, amount }))).toEqual([
		{ status: 'unresolved', reason: 'receipt_unmatched', amount: null },
		{ status: 'unresolved', reason: 'receipt_unmatched', amount: null },
		{ status: 'earned', reason: null, amount: '30.00' }
	]);
});

it('says why a line earned what it did', () => {
	const { fact, order, invoice, pays } = sale(0);
	const all = { invoices: [invoice], facts: [fact], orders: [order] };
	expect(
		lines('2026-11-01', {
			...all,
			payments: [pays('600.00', '2026-11-14'), pays('400.00', '2026-11-20')]
		})
	).toMatchObject([
		{
			status: 'earned',
			reason: null,
			subject: 'invoice:0:1',
			reference: 'INV-0',
			invoiced_on: '2026-10-15',
			received_on: '2026-11-14',
			days_to_pay: 30,
			product: 'Resin',
			quantity: '500',
			received: '600.00',
			amount: '60.00'
		},
		// it stays on the statement, at nothing, with the days it took
		{
			status: 'ineligible',
			reason: 'paid_late',
			days_to_pay: 36,
			received: '400.00',
			amount: '0.00'
		}
	]);
	expect(
		lines('2026-10-01', {
			...all,
			payments: [pays('600.00', '2026-10-20')],
			book: book([{ ...RULE, eligibility_expression: 'false' }])
		})
	).toMatchObject([{ status: 'ineligible', reason: 'not_eligible', amount: '0.00' }]);
});

it.live(
	'a salesperson earns on money that came within 30 days of the invoice, and sees only their own',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			yield* writeRule(t);
			const { sales, own } = yield* commissionSale(t);
			yield* bindKingdeeOwner(t, fixtureId('sys_user', sales.id));
			const finance = yield* t.as(t.member(['finance']));
			const seller = yield* t.as(sales);
			const parent = yield* sourceOrder(t, own.order);
			// two invoices of 15 October, 500 kg and SGD 1,000 each, worth 105 of commission each
			const invoices = [];
			for (const n of [1, 2])
				invoices.push(
					yield* sourceTransaction(t, own, parent, 'invoice', '500', {
						erp_id: `invoice:${n}`,
						reference: `INV-${n}`,
						employee: '701',
						issued_on: '2026-10-15',
						due_on: '2026-11-15',
						total: '1000.00'
					})
				);
			const [first, second] = invoices;
			if (!first || !second) throw new Error('Expected two invoices');
			const pay = (n: 1 | 2, amount: string, received_on: string, settled_on: string) =>
				sourcePayment(t, parent, (n === 1 ? first : second).id, amount, `R-${n}-${settled_on}`, {
					allocations: [{ line: `invoice:${n}:${n}`, gross: '1000', amount }],
					received_on,
					settled_on
				});
			const earned = (period: string) =>
				Effect.map(commissionTableOf(finance, { period }), (rows) =>
					rows.map(({ amount }) => amount)
				);
			expect(yield* earned('2026-10-01')).toEqual([]);

			// what a page holds of a month, and what the small read it watches says of the same rows now
			const held = Effect.fnUntraced(function* (period: string) {
				const request = commissionRead(firstOfMonth(PlainDate.unsafe(period)));
				const first = yield* finance.query(request);
				const book = yield* readCommission(
					finance,
					request,
					first,
					firstOfMonth(PlainDate.unsafe(period)),
					{ commercial: false }
				);
				return { book, now: Effect.map(finance.query(book.changes), commissionMark) };
			});
			yield* pay(1, '600.00', '2026-10-20', '2026-10-20');
			// the money can arrive one read before its invoice lines: the table says that it is incomplete
			const waiting = yield* held('2026-10-01');
			expect(waiting.book.rows).toMatchObject([{ amount: '0.00', unresolved: 1 }]);
			// nothing changed since: the page keeps what it holds
			expect(yield* waiting.now).toBe(waiting.book.mark);
			yield* businessRows(
				t,
				'trade_lines',
				[1, 2].map((n) => ({
					external_code: `invoice:${n}:${n}`,
					direction: 'sales',
					kind: 'invoice',
					order: own.order,
					order_line: own.line,
					reference: `INV-${n}`,
					dated_on: '2026-10-15',
					unit: 'kg',
					quantity: '500',
					currency: 'SGD',
					net: '1000',
					tax: '0'
				}))
			);
			// the lines arriving are seen, and worked out again
			expect(yield* waiting.now).not.toBe(waiting.book.mark);
			expect(yield* earned('2026-10-01')).toEqual(['63.00']);
			const settled = yield* held('2026-10-01');
			expect(yield* settled.now).toBe(settled.book.mark);

			// the rest arrived on the 30th day and was matched later; the second invoice was paid a day too late
			yield* pay(1, '400.00', '2026-11-14', '2026-11-20');
			yield* pay(2, '1000.00', '2026-11-15', '2026-11-20');
			expect(yield* earned('2026-10-01')).toEqual(['63.00']);
			expect(yield* earned('2026-11-01')).toEqual(['42.00']);
			// a payment of an invoice in another month is seen too: it is part of what the month's share is out of
			expect(yield* settled.now).not.toBe(settled.book.mark);
			yield* pay(1, '-200.00', '2026-12-05', '2026-12-05');
			expect(yield* earned('2026-12-01')).toEqual(['-21.00']);

			const november = { period: '2026-11-01', commercial: true };
			const mine = yield* commissionTableOf(seller, november);
			expect(mine).toMatchObject([
				{ currency: 'SGD', invoices: 1, amount: '42.00', unresolved: 0 }
			]);
			// however few rows a read answers with
			expect(yield* commissionTableOf(seller, { ...november, limit: 1 })).toEqual(mine);
			expect(yield* commissionTableOf(yield* t.as(t.member(['sales'])), november)).toEqual([]);
		})
);
