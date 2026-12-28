// The deliveries, invoices and payments of each order, as Kingdee's documents and matches say them.
import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import { documentRows } from '../src/integration/kingdee/documents.js';
import { paymentRows } from '../src/integration/kingdee/payments.js';
import type { SqlRow } from '../src/integration/kingdee/polling.js';
import { kingdeeFixture } from './kingdee-fixture.js';
import { confirm, draft, workspace } from './kit.js';
import { setKingdeeOrder } from './synced-kit.js';
import { firstRow, fixtureId } from './test-runtime.js';

const A = fixtureId('orders', 'A');
const B = fixtureId('orders', 'B');
const line = (id: string) => ({
	id: fixtureId('order_lines', id),
	product_name: 'Resin A',
	unit: 'KG'
});
const orders = new Map([
	[
		'sales:9001',
		{
			id: A,
			lines: new Map([
				['1', line('a1')],
				['1:77', line('a1-second')]
			])
		}
	],
	['sales:9002', { id: B, lines: new Map([['1', line('b1')]]) }]
]);
const row = (over: SqlRow = {}): SqlRow => ({
	document: '70',
	reference: 'DOC-70',
	dated_on: '2026-09-10',
	status: 'issued',
	order: '9001',
	order_entry: '1',
	product: '5',
	lot: 'L-1',
	currency: 'RMB',
	quantity: '10.0000000000',
	due_on: null,
	net: '100.0000',
	gross: '113.0000',
	delivery: 'DO-1/1',
	delivered_on: '2026-09-05',
	settlement: null,
	settlement_code: null,
	...over
});
const rules = { NET30: { creditDays: 30, fromMonthEnd: false } };
const invoice = (...rows: readonly SqlRow[]) =>
	documentRows(
		'invoice:70',
		rows.map((one) => ({ book: { direction: 'sales', kind: 'invoice' } as const, row: one })),
		orders,
		rules
	);

describe('a document as its order has it', () => {
	it('adds up the lines of one order line, lot and delivery, and keeps the others apart', () => {
		expect(invoice(row(), row({ net: '50.5', gross: '57' }), row({ lot: 'L-2' }))).toMatchObject([
			{
				month: '2026-09:sales:invoice',
				whole: true,
				row: {
					erp_id: 'invoice:70',
					order: A,
					currency: 'CNY',
					total: '283.00',
					items: [
						{ order_line_id: 'a1', lot_number: 'L-1', quantity: '20.000', net_amount: '150.5' },
						{ order_line_id: 'a1', lot_number: 'L-2', quantity: '10.000' }
					]
				}
			}
		]);
	});
	it('is each order’s own share where it names several, or where a line names none', () => {
		expect(invoice(row(), row({ order: '9002', gross: '7' })).map(({ row }) => row)).toMatchObject([
			{ erp_id: `invoice:70:${A}`, order: A, total: '113.00' },
			{ erp_id: `invoice:70:${B}`, order: B, total: '7.00' }
		]);
		expect(invoice(row(), row({ order: null })).map(({ row }) => row?.erp_id)).toEqual([
			`invoice:70:${A}`
		]);
		expect(invoice(row({ order: null }))).toEqual([]);
	});
	it('names the second line of one number by its goods, and corrects a price without goods', () => {
		expect(invoice(row({ product: '77', quantity: '0', net: '-3', gross: '-3.39' }))).toMatchObject(
			[{ row: { total: '-3.39', items: [{ order_line_id: 'a1-second', quantity: '0.000' }] } }]
		);
	});
	it('waits for an order or a line that is not here yet', () => {
		expect(invoice(row({ order: '9999' }))).toEqual([
			{ month: '2026-09:sales:invoice', whole: false, row: null }
		]);
		expect(invoice(row(), row({ order_entry: '8' }))).toMatchObject([
			{ whole: false, row: { total: '113.00' } }
		]);
	});
	it('falls due by its posted plan, then by its terms from the first delivery, and else not at all', () => {
		const due = (over: SqlRow) => invoice(row(over))[0]?.row?.due_on;
		const terms = { settlement: '月结30天', settlement_code: 'NET30' };
		expect(due({ ...terms, due_on: '2026-12-01' })).toBe('2026-12-01');
		expect(due(terms)).toBe('2026-10-05');
		expect(due({})).toBeNull();
	});
});

describe('what settled an invoice', () => {
	const invoices = new Map([
		[`invoice:70/${A}`, fixtureId('transactions', 'whole')],
		[`invoice:80:${A}/${A}`, fixtureId('transactions', 'share-a')],
		[`invoice:80:${B}/${B}`, fixtureId('transactions', 'share-b')]
	]);
	const match = (over: SqlRow = {}): SqlRow => ({
		check: '500',
		receipt: '31',
		receipt_reference: 'RCP-31',
		against: null,
		invoice: '70',
		invoice_reference: 'INV-70',
		invoice_line: '701',
		order: '9001',
		settled_on: '2026-10-02',
		received_on: '2026-09-30',
		amount: '60.00',
		gross: '113.0000',
		currency: 'RMB',
		...over
	});
	const settled = (...rows: readonly SqlRow[]) =>
		paymentRows(
			rows.map((one) => ({ direction: 'sales' as const, row: one })),
			new Map([
				['sales:9001', A],
				['sales:9002', B]
			]),
			invoices
		).map(({ row }) => row);

	it('is one receipt with what it paid of each line', () => {
		expect(settled(match(), match({ invoice_line: '702', amount: '40' }))).toMatchObject([
			{
				external_code: 'receipt:500',
				kind: 'receipt',
				reference: 'RCP-31/500',
				invoice: 'whole',
				amount: '100.00',
				received_on: '2026-09-30',
				allocations: [
					{ line: 'invoice:70:701', gross: '113', amount: '60' },
					{ line: 'invoice:70:702', amount: '40' }
				]
			}
		]);
	});
	it('is one for each receipt, the credit notes set off against it, and money given back', () => {
		const offset = { receipt: null, receipt_reference: null, received_on: null };
		expect(
			settled(
				match(),
				match({ receipt: '32', receipt_reference: 'RCP-32', amount: '-5' }),
				match({ ...offset, against: 'CN-2', amount: '3' }),
				match({ ...offset, against: 'CN-1', amount: '1' })
			)
		).toMatchObject([
			{ external_code: 'receipt:500:31', kind: 'receipt' },
			{ external_code: 'receipt:500:32', kind: 'refund', amount: '-5.00' },
			{
				external_code: 'receipt:500:offset',
				kind: 'offset',
				reference: 'INV-70/500',
				offset_against: 'CN-1, CN-2',
				amount: '4.00',
				allocations: null
			}
		]);
	});
	it('is each order’s own share of an invoice of several, in the invoice’s currency', () => {
		expect(
			settled(
				match({ invoice: '80', currency: 'USD' }),
				match({ invoice: '80', currency: 'USD', order: '9002', amount: '7' })
			)
		).toMatchObject([
			{ external_code: `receipt:500:${A}`, invoice: 'share-a', currency: 'USD', amount: '60.00' },
			{ external_code: `receipt:500:${B}`, invoice: 'share-b', amount: '7.00' }
		]);
	});
	it('is nothing when it comes to nothing or names no order, and waits for an invoice not here yet', () => {
		expect(settled(match(), match({ amount: '-60' }))).toEqual([]);
		expect(settled(match({ order: null }))).toEqual([]);
		expect(settled(match({ invoice: '99' }))).toEqual([null]);
	});
});

/** A Kingdee that answers with its months' sums, and with the documents and matches of the months asked for. */
const kingdee = () => {
	const fixture = kingdeeFixture();
	const state: { documents: SqlRow[]; matches: SqlRow[]; asked: string[] } = {
		documents: [],
		matches: [],
		asked: []
	};
	const months = (rows: readonly SqlRow[], on: string, more: object) =>
		JSON.stringify(
			[...Map.groupBy(rows, (one) => String(one[on]).slice(0, 7))].map(([month, held]) => ({
				...more,
				direction: 'sales',
				month,
				n: held.length,
				q: JSON.stringify(held)
			}))
		);
	return {
		fixture,
		state,
		request: (op: Parameters<typeof fixture.request>[0]) => {
			const stmt = op.op === 'call' ? String(op.arguments.stmt) : '';
			const after = op.op === 'call' ? String(op.arguments.after ?? '') : '';
			const of = (kind: string) =>
				state.documents.filter((one) => String(one.kind ?? 'invoice') === kind);
			if (stmt.includes('kingdee-documents-checkpoint'))
				return Effect.succeed({
					rows: [
						{
							__key: 'documents',
							months: JSON.stringify(
								['delivery', 'invoice'].flatMap((kind) =>
									JSON.parse(months(of(kind), 'dated_on', { kind }))
								)
							)
						}
					]
				});
			if (stmt.includes('kingdee-payments-checkpoint'))
				return Effect.succeed({
					rows: [{ __key: 'payments', months: months(state.matches, 'settled_on', {}) }]
				});
			const documents = stmt.includes('/* kingdee-documents */');
			if (!documents && !stmt.includes('/* kingdee-payments */')) return fixture.request(op);
			const asked = [...stmt.matchAll(/'(\d{4}-\d{2})'/g)].map(([, month]) => month);
			const kind = stmt.includes('FROM dbo.ICStockBill h') ? 'delivery' : 'invoice';
			if (after === '') state.asked.push(`${documents ? kind : 'payments'}:${asked.join('+')}`);
			return Effect.succeed({
				rows: (documents ? of(kind) : state.matches).filter(
					(one) =>
						asked.includes(String(one[documents ? 'dated_on' : 'settled_on']).slice(0, 7)) &&
						String(one.__key) > after
				)
			});
		}
	};
};

it.live(
	'an order’s documents and payments follow Kingdee, and only a month that moved is read',
	() =>
		Effect.gen(function* () {
			const source = kingdee();
			const t = yield* workspace({ source: source.request });
			const as = yield* t.as(t.admin);
			const sale = yield* draft(t, 'sales', undefined, '2026-09-01');
			yield* confirm(t, sale.order);
			const delivery = row({
				__key: '1:1',
				kind: 'delivery',
				document: '60',
				reference: 'DO-1',
				status: 'draft',
				net: null,
				gross: null,
				delivery: null
			});
			const bill = row({ __key: '2:1', reference: 'INV-70', dated_on: '2026-10-01' });
			const paid: SqlRow = {
				__key: '1',
				check: '500',
				receipt: '31',
				receipt_reference: 'RCP-31',
				against: null,
				invoice: '70',
				invoice_reference: 'INV-70',
				invoice_line: '701',
				order: '9001',
				settled_on: '2026-10-02',
				received_on: '2026-10-02',
				amount: '113',
				gross: '113',
				currency: 'RMB'
			};
			source.state.documents = [delivery, bill];
			source.state.matches = [paid];
			const pull = Effect.gen(function* () {
				source.state.asked = [];
				yield* t.pull('transactions');
				yield* t.pull('source_payments');
				const { transactions, source_payments } = yield* Effect.all(
					{
						transactions: as.query.transactions({
							name: 'row',
							order_by: 'erp_id',
							limit: 10
						}),
						source_payments: as.query.source_payments({
							name: 'default',
							limit: 10,
							omit: ['order']
						})
					},
					{ concurrency: 'unbounded' }
				);
				return {
					documents: transactions.rows.map(({ erp_id, status }) => `${erp_id} ${status}`),
					payments: source_payments.rows.map(
						({ external_code, invoice, active }) =>
							`${external_code} of ${invoice?.erp_id}${active ? '' : ' withdrawn'}`
					),
					asked: source.state.asked
				};
			});
			// the order is not linked to Kingdee's 9001 yet: nothing is told, and it is asked again
			expect(yield* pull).toMatchObject({ documents: [], payments: [] });
			const key = firstRow(
				(yield* as.query.orders({ name: 'row', where: { id: { eq: sale.order } }, limit: 1 })).rows
			).source_order_key;
			yield* setKingdeeOrder(t, key ?? '', 'issued');
			yield* t.db.write({
				text: `UPDATE orders SET kingdee = kingdee || '{"fid":"9001"}'::jsonb WHERE id = $1`,
				params: [sale.order]
			});
			yield* t.db.write({
				text: `UPDATE order_lines SET source_entry_id = '1' WHERE id = $1`,
				params: [sale.line]
			});
			expect(yield* pull).toEqual({
				documents: ['delivery:60 draft', 'invoice:70 issued'],
				payments: ['receipt:500 of invoice:70'],
				// the newest month first
				asked: ['invoice:2026-10', 'delivery:2026-09', 'payments:2026-10']
			});
			expect((yield* pull).asked).toEqual([]);
			// the delivery is audited; nothing else is read for it
			source.state.documents = [{ ...delivery, status: 'issued' }, bill];
			expect(yield* pull).toMatchObject({
				documents: ['delivery:60 issued', 'invoice:70 issued'],
				asked: ['delivery:2026-09']
			});
			// the match is taken back and the invoice voided; the delivery no longer names this order
			source.state.matches = [];
			source.state.documents = [
				{ ...delivery, order: null },
				{ ...bill, status: 'void' }
			];
			expect(yield* pull).toMatchObject({
				documents: ['delivery:60 void', 'invoice:70 void'],
				payments: ['receipt:500 of invoice:70 withdrawn']
			});

			// historical pre-cutover orders below the workspace's lowest synced FInterID (9001) do not
			// trap months in endless re-reads, while missing orders at or above the floor still wait
			source.state.documents = [
				...source.state.documents,
				row({
					__key: '3:1',
					document: '50',
					reference: 'INV-50',
					dated_on: '2024-06-15',
					order: '5000'
				})
			];
			source.state.matches = [
				{
					...paid,
					__key: '2',
					check: '400',
					invoice: '50',
					order: '5000',
					settled_on: '2024-06-20'
				}
			];
			yield* pull;
			expect((yield* pull).asked).toEqual([]);

			source.state.documents = [
				...source.state.documents,
				row({
					__key: '4:1',
					document: '80',
					reference: 'INV-80',
					dated_on: '2026-10-15',
					order: '9002'
				})
			];
			yield* pull;
			expect((yield* pull).asked).toEqual(['invoice:2026-10']);

			// once newer orders have synced well past an older missing FInterID (e.g. a backdated
			// pre-cutover or deleted order), that historical month checkpoints while a recent
			// interleaved FInterID near the head still waits
			const recent = yield* draft(t, 'sales', undefined, '2026-12-28');
			yield* t.db.write({
				text: `UPDATE orders SET linked = true, kingdee = '{"fid":"9500","reference":"SO-9500","version":"000","status":"issued","closed":false,"exchange_rate":"1"}'::jsonb WHERE id = $1`,
				params: [recent.order]
			});
			yield* pull;
			expect((yield* pull).asked).toEqual([]);

			source.state.documents = [
				...source.state.documents,
				row({
					__key: '5:1',
					document: '81',
					reference: 'INV-81',
					dated_on: '2026-12-27',
					order: '9495'
				})
			];
			yield* pull;
			expect((yield* pull).asked).toEqual(['invoice:2026-12']);
		})
);
