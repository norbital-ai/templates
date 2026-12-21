import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { BigDecimal as D, Effect } from 'effect';
import { cashPortion, cashShare } from '../src/lib/commission-cash.js';
import {
	beforeCommissionPlan,
	commissionMark,
	commissionRead,
	commissionRows,
	commissionStarts,
	monthOf,
	paidInTime,
	readCommission
} from '../src/lib/monthly-commission.js';
import { businessRows } from './business-source.js';
import { commissionRule, commissionSale } from './commission-kit.js';
import { workspace } from './kit.js';
import { commissionTableOf } from './reads.js';
import { sourceOrder, sourcePayment, sourceTransaction } from './synced-kit.js';
import { fixtureId } from './test-runtime.js';

it('resolves the first rule by currency, independently of input order', () => {
	const dates = commissionStarts([
		{ currency: 'SGD', effective_on: PlainDate.make('2026-05-01') },
		{ currency: 'USD', effective_on: PlainDate.make('2024-01-01') },
		{ currency: 'SGD', effective_on: PlainDate.make('2026-01-01') }
	]);
	expect(dates.get('SGD')).toBe('2026-01-01');
	expect(dates.get('USD')).toBe('2024-01-01');
	expect(dates.has('EUR')).toBe(false);
});
it('uses the order date for the plan boundary even when cash arrives after launch', () => {
	const starts = commissionStarts([
		{ currency: 'SGD', effective_on: PlainDate.make('2026-05-01') }
	]);
	const order = {
		currency: 'SGD',
		ordered_on: PlainDate.make('2026-04-30'),
		commission: null
	} as const;
	expect(beforeCommissionPlan(order, starts)).toBe(true);
	expect(beforeCommissionPlan({ ...order, ordered_on: PlainDate.make('2026-05-01') }, starts)).toBe(
		false
	);
	expect(beforeCommissionPlan({ ...order, currency: 'USD' }, starts)).toBe(false);
});
const receipt = (
	amount: string,
	month: string,
	kind: 'receipt' | 'refund' | 'offset' | 'payment' = 'receipt',
	active = true
) => ({
	amount,
	settled_on: PlainDate.unsafe(`2026-${month}-02`),
	kind,
	active
});
it('only actual receipts accrue, overpayment is capped, and a later refund reverses its portion in its own month', () => {
	const rows = [
		receipt('40', '01'),
		receipt('70', '02'),
		receipt('-30', '03', 'refund'),
		receipt('20', '04'),
		receipt('50', '01', 'offset'),
		receipt('50', '01', 'payment'),
		receipt('80', '01', 'receipt', false)
	];
	const earned = (month: string, total = '100', full = '10') => {
		const share = cashShare(total, rows, '2026-' + month);
		return share ? D.format(cashPortion(D.fromStringUnsafe(full), share, 2)) : '0';
	};
	expect(['01', '02', '03', '04', '05'].map((m) => earned(m))).toEqual(['4', '6', '-2', '2', '0']);
	expect(earned('01', '0')).toBe('0');
	expect(cashShare(null, rows, '2026-01')).toBeNull();
	expect(cashShare('100', [receipt('100', '01', 'offset')], '2026-01')).toBeNull();
	const credit = cashShare('-60', [receipt('-30', '01', 'refund')], '2026-01');
	expect(credit && D.format(cashPortion(D.fromStringUnsafe('-15'), credit, 2))).toBe('-7.5');
});
it('conserves cents across split receipts regardless of arrival order and duplicate reads', () => {
	for (let i = 1; i <= 311; i++) {
		const a = 1 + ((i * 541) % 997),
			b = 1 + ((i * 131) % 733),
			c = 1 + ((i * 53) % 401);
		const rows = [receipt(String(c), '03'), receipt(String(a), '01'), receipt(String(b), '02')];
		const full = D.make(BigInt(i * 71), 2);
		const parts = ['01', '02', '03'].map((month) => {
			const cash = cashShare(String(a + b + c), rows, '2026-' + month);
			expect(cash).toEqual(cashShare(String(a + b + c), rows.toReversed(), '2026-' + month));
			if (!cash) throw new Error('Missing receipt');
			return cashPortion(full, cash, 2);
		});
		expect(D.equals(D.sumAll(parts), full)).toBe(true);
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

type Input = Parameters<typeof commissionRows>[0];
const seller = fixtureId('sys_user', 'seller');
/** One order, invoice and line each, worth 1,000 at a commission of 10%. */
const sale = (i: number) => {
	const order = fixtureId('orders', `order-${i}`);
	const line = fixtureId('order_lines', `line-${i}`);
	const invoice = fixtureId('transactions', `invoice-${i}`);
	const fact: Input['facts'][number] = {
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
		order: {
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
			commission: {
				rule_id: fixtureId('commission_rules', 'rule'),
				currency: 'SGD',
				effective_on: '2026-10-01',
				basis_unit: 't',
				fixed_rate: '0',
				spread_pct: '0',
				eligibility_expression: 'true',
				amount_expression: 'net * 0.1',
				engine_version: 'cel-decimal-v1',
				parameters: []
			},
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
		}
	};
	const pays = (amount: string, received: string, matched = received) => ({
		id: fixtureId('source_payments', `pay-${i}-${amount}-${matched}`),
		order,
		invoice,
		kind: amount.startsWith('-') ? ('refund' as const) : ('receipt' as const),
		amount,
		allocations: [{ line: `invoice:${i}:1`, gross: '1000', amount }],
		received_on: PlainDate.unsafe(received),
		settled_on: PlainDate.unsafe(matched),
		active: true
	});
	return {
		fact,
		invoice: { id: invoice, order, erp_id: `invoice:${i}`, currency: 'SGD' as const },
		pays
	};
};
const table = (month: string, over: Partial<Input>) =>
	commissionRows({
		period: PlainDate.unsafe(month),
		invoices: [],
		payments: [],
		facts: [],
		users: [{ id: seller, name: 'Seller' }],
		book: { floors: [], warehouses: [] },
		...over
	});

it('adds up thousands of invoices, each earning only in the month its money was matched', () => {
	const sales = Array.from({ length: 2000 }, (_, i) => sale(i));
	const input = {
		invoices: sales.map(({ invoice }) => invoice),
		facts: sales.map(({ fact }) => fact),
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

it('leaves out what earns nothing, counts what it cannot calculate, and refuses rows that do not fit', () => {
	const { fact, invoice, pays } = sale(0);
	const order = fact.order;
	if (!order?.kingdee) throw new Error('Expected a linked order');
	const october = (over: Partial<Input>) =>
		table('2026-10-01', {
			invoices: [invoice],
			payments: [pays('600.00', '2026-10-20')],
			facts: [fact],
			...over
		});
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
		expect(october({ facts: [{ ...fact, order: changed }] })).toEqual([]);

	const unruled = { facts: [{ ...fact, order: { ...order, commission: null } }] };
	const plan = (on: string) => ({
		floors: [],
		warehouses: [],
		planStarts: new Map([['SGD', on]])
	});
	// an order from before commission began is outside it; after that a missing rule is shown, never summed as zero
	expect(october({ ...unruled, book: plan('2026-10-02') })).toEqual([]);
	expect(october({ ...unruled, book: plan('2026-10-01') })).toMatchObject([
		{ amount: '0.00', unresolved: 1 }
	]);

	const payment = pays('600.00', '2026-10-20');
	for (const line of ['invoice:1:1', 'invoice:0:2'])
		expect(
			october({
				payments: [{ ...payment, allocations: [{ line, gross: '1000', amount: '600.00' }] }]
			})
		).toBeNull();
	expect(october({ payments: [{ ...payment, amount: '599.00' }] })).toBeNull();
});

it.live(
	'a salesperson earns on money that came within 30 days of the invoice, and sees only their own',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			yield* commissionRule(t);
			const { sales, own } = yield* commissionSale(t);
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
				const request = commissionRead(monthOf(period));
				const first = yield* finance.query(request);
				const book = yield* readCommission(finance, request, first, monthOf(period), false);
				return { book, now: Effect.map(finance.query(book.changes), commissionMark) };
			});
			yield* pay(1, '600.00', '2026-10-20', '2026-10-20');
			// the money can arrive one read before its invoice lines: the table waits instead of showing less
			expect(yield* Effect.flip(earned('2026-10-01'))).toMatchObject({ _tag: 'ReportRowsChanged' });
			const waiting = yield* held('2026-10-01');
			expect(waiting.book.rows).toBeNull();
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
