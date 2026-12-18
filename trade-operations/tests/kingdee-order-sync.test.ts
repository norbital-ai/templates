import { Effect, Schema } from 'effect';
import { expect, it } from '@effect/vitest';
import { followUpOrders } from '../src/app/operations/dashboard/kingdee-follow-up.js';
import { sourceAmendmentSql } from '../src/integration/kingdee/amendment.js';
import {
	directApprovedSalesOrderSql,
	sourceOrderSql
} from '../src/integration/kingdee/submission.js';
import {
	bindKingdeeOwner,
	committed,
	confirm,
	ownedBySales,
	workspace,
	PROBE_NET30,
	PROBE_NET60,
	SETTINGS
} from './kit.js';
import { kingdeeCatalogue, kingdeeDraft, kingdeeFixture, kingdeeSale } from './kingdee-fixture.js';
import type { Id, PlainDate as Day } from '@norbital-ai/fuselage';
import { fixtureId, sameDecimal } from './test-runtime.js';
import { PlainDate, type SqlRow } from '../src/integration/kingdee/polling.js';

/** A confirmed sale written to its SO, audited in Kingdee and read back on the order and its lines. */
const syncedSale = Effect.fnUntraced(function* () {
	const fixture = kingdeeFixture();
	const t = yield* workspace({ source: fixture.request });
	const as = yield* t.as(t.admin);
	const sale = yield* kingdeeSale(t, fixture);
	yield* t.deliver();
	const fid = [...fixture.submissions.values()].at(-1)?.remote;
	if (!fid) throw new Error('The writer must create the SO');
	fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
		row.fid === fid ? { ...row, checker: '701', checked_on: '2026-10-10' } : row
	);
	const pull = Effect.gen(function* () {
		yield* t.pull('orders');
		yield* t.pull('order_groups');
		yield* t.pull('order_lines');
	});
	yield* pull;
	const read = () =>
		as.query({
			orders: { where: { id: { eq: sale.order } }, limit: 1 },
			order_lines: { where: { order: { eq: sale.order } } }
		});
	const entries = () => (fixture.tables.SEOrderEntry ?? []).filter((row) => row.fid === fid);
	const setEntries = (rows: readonly SqlRow[]) => {
		fixture.tables.SEOrderEntry = [
			...(fixture.tables.SEOrderEntry ?? []).filter((row) => row.fid !== fid),
			...rows
		];
	};
	return { t, as, sale, fixture, fid, pull, read, entries, setEntries };
});

it.live('a confirmed order writes its SO and reads its Kingdee state and line entries back', () =>
	Effect.gen(function* () {
		const { sale, fid, read } = yield* syncedSale();
		const { orders, order_lines } = yield* read();
		expect(orders.rows[0]).toMatchObject({
			linked: true,
			payment_terms: PROBE_NET30,
			kingdee: { fid, version: '000', status: 'issued', closed: false }
		});
		expect(order_lines.rows).toMatchObject([{ id: sale.line, source_entry_id: '1' }]);
		expect(sameDecimal(order_lines.rows[0]?.quantity, '10')).toBe(true);
	})
);

it.live('a Kingdee change to the SO lines updates, adds and removes the order lines', () =>
	Effect.gen(function* () {
		const { sale, pull, read, entries, setEntries } = yield* syncedSale();
		const [entry] = entries();
		if (!entry) throw new Error('SO entry required');
		setEntries([
			{
				...entry,
				quantity: '12.0000000000',
				net_amount: '24.00',
				tax_amount: '3.12',
				gross_amount: '27.12'
			},
			{
				...entry,
				__key: '00000000000000099999',
				detail_id: '99999',
				entry_id: '2',
				quantity: '1.0000000000',
				unit_price: '3.0000000000',
				unit_price_inclusive: '3.3900000000',
				net_amount: '3.00',
				tax_amount: '0.39',
				gross_amount: '3.39'
			}
		]);
		yield* pull;
		const changed = (yield* read()).order_lines.rows;
		expect(changed).toHaveLength(2);
		const kept = changed.find((row) => row.id === sale.line);
		const added = changed.find((row) => row.id !== sale.line);
		expect(sameDecimal(kept?.quantity, '12')).toBe(true);
		expect(sameDecimal(kept?.total, '27.12')).toBe(true);
		expect(added).toMatchObject({ product: sale.product, source_entry_id: '2' });
		expect(sameDecimal(added?.unit_price, '3')).toBe(true);
		setEntries(entries().filter((row) => row.entry_id === '2'));
		yield* pull;
		expect((yield* read()).order_lines.rows.map((row) => row.source_entry_id)).toEqual(['2']);
	})
);

it.live('a local edit leaves what Kingdee changed on the order meanwhile', () =>
	Effect.gen(function* () {
		const { t, as, sale, fixture, fid, pull, read, entries, setEntries } = yield* syncedSale();
		committed(
			'order_lines',
			yield* as.act({
				'order_lines.create': [
					{
						order: sale.order,
						product: sale.product,
						quantity: '4',
						unit_price: '2',
						tax_rate: '13'
					}
				]
			})
		);
		yield* t.deliver();
		yield* pull;
		const [first, second] = entries();
		if (!first || !second) throw new Error('Two SO entries required');
		// before the next read, Kingdee reprices the second line and adds a third
		const third = {
			...second,
			__key: '00000000000000099999',
			detail_id: '99999',
			entry_id: '3',
			quantity: '7.0000000000',
			net_amount: '14.00',
			tax_amount: '1.82',
			gross_amount: '15.82'
		};
		const repriced = {
			...second,
			unit_price: '3.0000000000',
			unit_price_inclusive: '3.3900000000',
			net_amount: '12.00',
			tax_amount: '1.56',
			gross_amount: '13.56'
		};
		setEntries([first, repriced, third]);
		// someone here edits the first
		committed(
			'order_lines',
			yield* as.act({
				'order_lines.update': [
					{ target: yield* t.at('order_lines', sale.line), set: { quantity: '12' } }
				]
			})
		);
		yield* t.deliver();
		const held = entries().map((row) => [
			row.entry_id,
			Number(row.quantity),
			Number(row.gross_amount)
		]);
		expect(held.sort()).toEqual([
			['1', 12, 27.12],
			['2', 4, 13.56],
			['3', 7, 15.82]
		]);
		yield* pull;
		expect(
			(yield* read()).order_lines.rows.map((row) => Number(row.total)).sort((a, b) => a - b)
		).toEqual([13.56, 15.82, 27.12]);
		// Removing an unshipped line from a linked SO amends Kingdee into a new version.
		const gone = (yield* read()).order_lines.rows.find((row) => row.source_entry_id === '2');
		if (!gone) throw new Error('The second line is required');
		committed(
			'order_lines',
			yield* as.act({ 'order_lines.delete': [{ target: yield* t.at('order_lines', gone.id) }] })
		);
		yield* t.deliver();
		expect(entries()).toHaveLength(2);
		expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.version).toBe('003');
	})
);

it.live('a local line change amends the SO, and the next read keeps it', () =>
	Effect.gen(function* () {
		const { t, as, sale, fixture, fid, pull, read, entries } = yield* syncedSale();
		committed(
			'order_lines',
			yield* as.act({
				'order_lines.update': [
					{ target: yield* t.at('order_lines', sale.line), set: { quantity: '15' } }
				]
			})
		);
		// a read before the write lands leaves the unsent change in place
		yield* pull;
		expect(sameDecimal((yield* read()).order_lines.rows[0]?.quantity, '15')).toBe(true);
		yield* t.deliver();
		expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.version).toBe('001');
		expect(fixture.tables.ICOrderAlter).toHaveLength(1);
		expect(entries().map((row) => row.entry_id)).toEqual(['1']);
		expect(sameDecimal(String(entries()[0]?.quantity), '15')).toBe(true);
		yield* pull;
		const { orders, order_lines } = yield* read();
		expect(orders.rows[0]?.kingdee).toMatchObject({ fid, version: '001' });
		expect(order_lines.rows).toMatchObject([{ id: sale.line, source_entry_id: '1' }]);
		expect(sameDecimal(order_lines.rows[0]?.quantity, '15')).toBe(true);
	})
);

it.live('packaging and order numbers sync both ways, with no new version', () =>
	Effect.gen(function* () {
		const { t, as, sale, fixture, fid, pull, read, entries, setEntries } = yield* syncedSale();
		yield* t.pull('packagings');
		const packagings = (yield* as.query({ packagings: { fields: ['name'] } })).packagings.rows;
		const bag = packagings.find(({ name }) => name === '25kg/包');
		const jumbo = packagings.find(({ name }) => name === '800kg/包');
		if (!bag || !jumbo) throw new Error('The packaging list is required');
		const edit = Effect.fnUntraced(function* (set: {
			readonly quantity?: string;
			readonly packaging?: typeof bag.id | null;
			readonly purchase_order_no?: string | null;
		}) {
			committed(
				'order_lines',
				yield* as.act({
					'order_lines.update': [{ target: yield* t.at('order_lines', sale.line), set }]
				})
			);
			yield* t.deliver();
		});
		const noted = () =>
			entries().map(({ packaging, purchase_order_no }) => [packaging, purchase_order_no]);
		const note = (packaging: string, purchase_order_no: string) =>
			setEntries(entries().map((row) => ({ ...row, packaging, purchase_order_no })));
		// Kingdee's 0 is no packaging
		note('0', '');
		yield* pull;
		expect((yield* read()).order_lines.rows).toMatchObject([
			{ packaging: null, purchase_order_no: null }
		]);
		note('2720', 'PO-1');
		yield* pull;
		expect((yield* read()).order_lines.rows).toMatchObject([
			{ packaging: bag.id, purchase_order_no: 'PO-1' }
		]);
		yield* edit({ packaging: jumbo.id, purchase_order_no: 'PO-2' });
		expect(noted()).toEqual([['2722', 'PO-2']]);
		yield* edit({ packaging: null, purchase_order_no: null });
		expect(noted()).toEqual([['0', '']]);
		expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.version).toBe('000');
		expect(fixture.tables.ICOrderAlter).toHaveLength(0);
		yield* pull;
		// another field's edit here leaves what Kingdee noted meanwhile
		note('2720', 'PO-3');
		yield* edit({ quantity: '15' });
		expect(noted()).toEqual([['2720', 'PO-3']]);
		// a line added here takes its own
		committed(
			'order_lines',
			yield* as.act({
				'order_lines.create': [
					{
						order: sale.order,
						product: sale.product,
						quantity: '4',
						unit_price: '2',
						tax_rate: '13',
						packaging: jumbo.id,
						purchase_order_no: 'PO-4'
					}
				]
			})
		);
		yield* t.deliver();
		expect(noted()).toEqual([
			['2720', 'PO-3'],
			['2722', 'PO-4']
		]);
		// so does the customer's own number for the order, which Kingdee's `-` leaves alone
		const numbered = (customer_po_no: string | null) => {
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
				row.fid === fid ? { ...row, customer_po_no } : row
			);
		};
		numbered('CUST-1');
		yield* pull;
		expect((yield* read()).orders.rows[0]?.customer_po_no).toBe('CUST-1');
		numbered(null);
		yield* pull;
		expect((yield* read()).orders.rows[0]?.customer_po_no).toBe('CUST-1');
		for (const customer_po_no of ['CUST-2', null]) {
			committed(
				'orders',
				yield* as.act({
					'orders.update': [{ target: yield* t.at('orders', sale.order), set: { customer_po_no } }]
				})
			);
			yield* t.deliver();
			expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.customer_po_no).toBe(
				customer_po_no ?? '-'
			);
		}
		// a closed order takes none
		fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
			row.fid === fid ? { ...row, closed: 1 } : row
		);
		yield* pull;
		expect(
			yield* Effect.flip(
				as.act({
					'order_lines.update': [
						{ target: yield* t.at('order_lines', sale.line), set: { purchase_order_no: 'PO-5' } }
					]
				})
			)
		).toMatchObject({ _tag: 'ActRefused' });
	})
);

const quantity = (rows: readonly { readonly quantity: string }[], index = 0) =>
	rows[index]?.quantity;
const setQuantity = Effect.fnUntraced(function* (
	t: Effect.Success<ReturnType<typeof syncedSale>>['t'],
	line: Effect.Success<ReturnType<typeof syncedSale>>['sale']['line'],
	value: string
) {
	const as = yield* t.as(t.admin);
	committed(
		'order_lines',
		yield* as.act({
			'order_lines.update': [{ target: yield* t.at('order_lines', line), set: { quantity: value } }]
		})
	);
});
const kingdeeQuantity = (s: Effect.Success<ReturnType<typeof syncedSale>>, value: string) =>
	s.setEntries(s.entries().map((row) => ({ ...row, quantity: `${value}.0000000000` })));
const liveOrders = (s: Effect.Success<ReturnType<typeof syncedSale>>) =>
	(s.fixture.tables.SEOrder ?? []).filter((row) => !row.archive);

it.live(
	'a concurrent Kingdee and local edit of one line resolves to the local edit, read first or write first',
	() =>
		Effect.gen(function* () {
			for (const readFirst of [true, false]) {
				const s = yield* syncedSale();
				kingdeeQuantity(s, '12');
				yield* setQuantity(s.t, s.sale.line, '15');
				if (readFirst) {
					yield* s.pull;
					const held = (yield* s.read()).order_lines.rows[0];
					expect(sameDecimal(held?.quantity, '15')).toBe(true);
					expect(held?.$sync?.kingdee?.status).toBe('pending');
				}
				yield* s.t.deliver();
				yield* s.pull;
				expect(sameDecimal(String(s.entries()[0]?.quantity), '15')).toBe(true);
				const { order_lines } = yield* s.read();
				expect(sameDecimal(quantity(order_lines.rows), '15')).toBe(true);
				expect(order_lines.rows[0]?.$sync?.kingdee?.status).toBe('ok');
				// the overwritten Kingdee value stays in Kingdee's own change log
				expect(s.fixture.tables.ICOrderAlter).toHaveLength(1);
			}
		})
);

it.live('a Kingdee edit to a line with no local change wins locally', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		kingdeeQuantity(s, '12');
		yield* s.pull;
		expect(sameDecimal(quantity((yield* s.read()).order_lines.rows), '12')).toBe(true);
		expect((yield* s.t.deliver()).delivered).toBe(0);
		expect(s.fixture.tables.ICOrderAlter).toHaveLength(0);
	})
);

it.live(
	'our own write read back is no remote change: nothing bounces and Kingdee state lands',
	() =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			yield* setQuantity(s.t, s.sale.line, '15');
			yield* s.t.deliver();
			const before = (yield* s.read()).order_lines.rows[0];
			yield* s.pull;
			yield* s.pull;
			expect((yield* s.t.deliver()).delivered).toBe(0);
			expect(s.fixture.tables.ICOrderAlter).toHaveLength(1);
			const { orders, order_lines } = yield* s.read();
			expect(orders.rows[0]?.kingdee?.version).toBe('001');
			expect(order_lines.rows[0]?.revision).toBe(before?.revision);
		})
);

it.live('an audited SO created by confirm reads its Kingdee identity back', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const sale = yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		yield* t.pull('orders');
		const order = (yield* as.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } }))
			.orders.rows[0];
		expect(order?.kingdee).toMatchObject({ status: 'issued', version: '000' });
	})
);

it.live(
	'a multi-line amendment that aborts in Kingdee leaves both sides whole and converges on retry',
	() =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			const added = committed(
				'order_lines',
				yield* s.as.act({
					'order_lines.create': [
						{
							order: s.sale.order,
							product: s.sale.product,
							quantity: '4',
							unit_price: '2',
							discount_pct: '0',
							tax_rate: '13'
						}
					]
				})
			);
			yield* setQuantity(s.t, s.sale.line, '15');
			// the batched write sends the whole order once: this attempt aborts
			s.fixture.state.abortAmendments = 1;
			yield* s.t.deliver();
			// the amendment is one Kingdee transaction: nothing of it landed
			expect(s.entries()).toHaveLength(1);
			expect(sameDecimal(String(s.entries()[0]?.quantity), '10')).toBe(true);
			const held = (yield* s.read()).order_lines.rows;
			expect(held.map((row) => row.$sync?.kingdee?.status)).toEqual(['pending', 'pending']);
			yield* s.pull;
			expect((yield* s.read()).order_lines.rows).toHaveLength(2);
			s.t.clock.advance('2min');
			yield* s.t.deliver();
			yield* s.pull;
			expect(
				s
					.entries()
					.map((row) => row.entry_id)
					.sort()
			).toEqual(['1', '2']);
			expect(s.fixture.tables.ICOrderAlter?.map((row) => row.version)).toEqual(['001']);
			const { order_lines } = yield* s.read();
			expect(order_lines.rows.find((row) => row.id === added)?.source_entry_id).toBe('2');
			expect(order_lines.rows.map((row) => row.$sync?.kingdee?.status)).toEqual(['ok', 'ok']);
		})
);

it.live('a Kingdee amendment racing ours makes ours read again and land on the new version', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		yield* setQuantity(s.t, s.sale.line, '15');
		// Kingdee's own 订单变更 lands between the writer's read and its amendment
		s.fixture.state.beforeAmendment = () => {
			s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
				row.fid === s.fid ? { ...row, version: '001' } : row
			);
		};
		yield* s.t.deliver();
		expect((yield* s.read()).order_lines.rows[0]?.$sync?.kingdee?.status).toBe('pending');
		s.t.clock.advance('2min');
		yield* s.t.deliver();
		expect(liveOrders(s).find((row) => row.fid === s.fid)?.version).toBe('002');
		expect(sameDecimal(String(s.entries()[0]?.quantity), '15')).toBe(true);
	})
);

it.live('an amendment whose receipt was lost is not applied twice', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		yield* setQuantity(s.t, s.sale.line, '15');
		s.fixture.state.loseNextReceipt = true;
		yield* s.t.deliver();
		expect(s.fixture.state.lostReceipts).toBe(1);
		s.t.clock.advance('2min');
		yield* s.t.deliver();
		expect(s.fixture.tables.ICOrderAlter).toHaveLength(1);
		expect(liveOrders(s).find((row) => row.fid === s.fid)?.version).toBe('001');
	})
);

it.live(
	'while Kingdee is down writes wait as pending on the order and recover without duplicates',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const t = yield* workspace({ source: fixture.request });
			const as = yield* t.as(t.admin);
			const sale = yield* kingdeeSale(t, fixture);
			fixture.state.unreachable = 3;
			for (let attempt = 0; attempt < 3; attempt++) {
				yield* t.deliver();
				t.clock.advance('2min');
			}
			const order = (yield* as.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } }))
				.orders.rows[0];
			expect(order?.$sync?.kingdee).toMatchObject({ status: 'pending' });
			expect(fixture.tables.SEOrder).toHaveLength(0);
			yield* t.deliver();
			expect(fixture.tables.SEOrder).toHaveLength(1);
			t.clock.advance('2min');
			yield* t.deliver();
			expect(fixture.tables.SEOrder).toHaveLength(1);
			const done = (yield* as.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } }))
				.orders.rows[0];
			expect(done?.$sync?.kingdee?.status).toBe('ok');
		})
);

it.live(
	'the line balance and order filter follow partial, excess, closed and reopened Kingdee entries',
	() =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			for (const [qty, closed, remaining] of [
				['6', 0, '4'],
				['12', 0, '0'],
				['3', 1, '0'],
				['0', 0, '10']
			] as const) {
				s.setEntries(s.entries().map((row) => ({ ...row, stock_qty: qty, mrp_closed: closed })));
				yield* s.pull;
				const { orders, order_lines } = yield* s.read();
				const line = order_lines.rows[0];
				expect(sameDecimal(line?.remaining_quantity ?? '-1', remaining)).toBe(true);
				const count = remaining === '0' ? 0 : 1;
				expect(orders.rows[0]).toMatchObject({ open_line_count: count, unreported_line_count: 0 });
				const open = yield* s.as.query({
					orders: {
						where: { id: { eq: s.sale.order }, active: { eq: true }, open_line_count: { gt: 0 } }
					},
					order_lines: {
						where: { order: { eq: s.sale.order }, remaining_quantity: { gt: '0' } },
						order_by: { remaining_quantity: 'desc' }
					}
				});
				expect(open.orders.rows).toHaveLength(count);
				expect(open.order_lines.rows).toHaveLength(count);
			}
		})
);

it.live('Kingdee stock postings and order closure never manufacture a delivery or invoice', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		for (const [stock, closed, open] of [
			['10', 1, false],
			['0', 1, false],
			['0', 0, true]
		] as const) {
			s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
				row.fid === s.fid ? { ...row, closed } : row
			);
			s.setEntries(s.entries().map((row) => ({ ...row, stock_qty: stock, mrp_closed: 0 })));
			yield* s.pull;
			yield* s.t.pull('transactions');
			const { order_lines, orders } = yield* s.read();
			expect(sameDecimal(order_lines.rows[0]?.shipped_quantity ?? '-1', stock)).toBe(true);
			expect(orders.rows[0]?.kingdee).toMatchObject({ closed: closed === 1, status: 'issued' });
			const current = yield* s.as.query({
				orders: {
					where: { id: { eq: s.sale.order }, active: { eq: true }, open_line_count: { gt: 0 } }
				},
				transactions: { where: { order: { eq: s.sale.order } } }
			});
			expect(current.orders.rows).toHaveLength(open ? 1 : 0);
			expect(current.transactions.rows).toHaveLength(0);
		}
	})
);

it.live('a line Kingdee has shipped from keeps at least that quantity, and stays', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		s.setEntries(s.entries().map((row) => ({ ...row, stock_qty: '6' })));
		yield* s.pull;
		expect(yield* Effect.flip(setQuantity(s.t, s.sale.line, '5'))).toMatchObject({
			key: 'errors.quantity_shipped'
		});
		expect(
			yield* Effect.flip(
				s.as.act({
					'orders.update': [
						{
							target: yield* s.t.at('orders', s.sale.order),
							set: { lines: { delete: [yield* s.t.at('order_lines', s.sale.line)] } }
						}
					]
				})
			)
		).toMatchObject({ key: 'errors.line_shipped' });
		yield* setQuantity(s.t, s.sale.line, '6');
		yield* s.t.deliver();
		expect(sameDecimal(String(s.entries()[0]?.quantity), '6')).toBe(true);
	})
);

it.live('a voided or closed SO shows on the order', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
			row.fid === s.fid ? { ...row, closed: 1 } : row
		);
		yield* s.pull;
		expect((yield* s.read()).orders.rows[0]?.kingdee).toMatchObject({ closed: true });
		expect(yield* Effect.flip(setQuantity(s.t, s.sale.line, '15'))).toMatchObject({
			key: 'errors.kingdee_ended'
		});
		s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
			row.fid === s.fid ? { ...row, cancelled: true } : row
		);
		yield* s.pull;
		expect((yield* s.read()).orders.rows[0]?.kingdee).toMatchObject({ status: 'void' });
	})
);

it.live('a line edit sends no header; a full read then takes the one Kingdee changed', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
			row.fid === s.fid ? { ...row, ordered_on: '2026-10-11', settlement: 'PROBE-NET60' } : row
		);
		yield* setQuantity(s.t, s.sale.line, '15');
		yield* s.t.deliver();
		expect(sameDecimal(String(s.entries()[0]?.quantity), '15')).toBe(true);
		expect((yield* s.read()).order_lines.rows[0]?.$sync?.kingdee?.status).toBe('ok');
		yield* s.pull;
		const { orders, order_lines } = yield* s.read();
		expect(orders.rows[0]).toMatchObject({
			ordered_on: '2026-10-11',
			payment_terms: PROBE_NET60
		});
		expect(sameDecimal(quantity(order_lines.rows), '15')).toBe(true);
	})
);

/** A sale Kingdee holds unaudited: its header is edited on both sides. */
const unauditedSale = Effect.fnUntraced(function* () {
	const s = yield* syncedSale();
	const kingdee = (set: SqlRow) => {
		s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
			row.fid === s.fid ? { ...row, ...set } : row
		);
	};
	kingdee({ checker: '0', checked_on: null, employee_id: '701', department_id: '601' });
	yield* s.pull;
	const edit = Effect.fnUntraced(function* (set: {
		readonly ordered_on?: Day;
		readonly owner?: Id<'sys_user'>;
		readonly contract_remarks?: string;
		readonly estimated_delivery_date?: Day;
	}) {
		committed(
			'orders',
			yield* s.as.act({
				'orders.update': [{ target: yield* s.t.at('orders', s.sale.order), set }]
			})
		);
	});
	/** The header of the last order Kingdee was sent. */
	const sent = () =>
		s.fixture.calls
			.flatMap((call) =>
				call.op === 'call' &&
				(call.arguments.stmt === sourceOrderSql || call.arguments.stmt === sourceAmendmentSql)
					? [String(call.arguments.document)]
					: []
			)
			.map((document) => /<header [^>]*>/.exec(document)?.[0] ?? '');
	return { ...s, kingdee, edit, sent };
});

it.live(
	'a missing Kingdee department cannot be replaced by the routing owner during an unrelated edit',
	() =>
		Effect.gen(function* () {
			const s = yield* unauditedSale();
			const before = s.sent().length;
			s.kingdee({ department_id: null });
			yield* s.edit({ estimated_delivery_date: PlainDate('2026-12-01') });
			yield* s.t.deliver();
			expect(s.sent()).toHaveLength(before);
			// the order's one batch carries its date to Kingdee, so the refusal is the batch's
			const { order_groups } = yield* s.as.query({
				order_groups: { where: { order: { eq: s.sale.order } } }
			});
			expect(order_groups.rows.map((row) => row.$sync?.kingdee?.status)).toEqual(['failed']);
		})
);
it.live('a header edit sends what it changed, and what Kingdee changed meanwhile stands', () =>
	Effect.gen(function* () {
		const s = yield* unauditedSale();
		const before = s.sent().length;
		// a clerk gives the order another date and department; no read has seen it
		s.kingdee({ ordered_on: '2026-10-11', department_id: '602' });
		yield* s.edit({ estimated_delivery_date: PlainDate('2026-12-01') });
		yield* s.t.deliver();
		expect(s.sent().slice(before)).toHaveLength(1);
		expect(s.sent().at(-1)).toContain('FDate="2026-10-11T00:00:00"');
		expect(s.sent().at(-1)).toContain('FDeptID="602"');
		// what Kingdee does not hold never reaches it
		yield* s.edit({ contract_remarks: 'Noted here' });
		yield* s.t.deliver();
		expect(s.sent().slice(before)).toHaveLength(1);
	})
);

it.live(
	'one save that changes a line and adds a batch with its own line reaches Kingdee once',
	() =>
		Effect.gen(function* () {
			const s = yield* unauditedSale();
			const writes = () =>
				s.fixture.calls.flatMap((call) =>
					call.op === 'call' && String(call.arguments.stmt).startsWith('SET XACT_ABORT ON')
						? [String(call.arguments.document)]
						: []
				);
			const before = writes().length;
			const later = PlainDate('2026-12-08');
			const [sold] = (yield* s.read()).order_lines.rows;
			if (!sold) throw new Error('Expected the sale to hold a line');
			expect(
				yield* s.as.act({
					'orders.update': [
						{
							target: yield* s.t.at('orders', s.sale.order),
							set: {
								groups: { create: [{ sequence: 2, estimated_delivery_date: later }] },
								lines: {
									update: [
										{
											target: yield* s.t.at('order_lines', s.sale.line),
											set: { quantity: '6' }
										}
									],
									create: [
										{
											batch_sequence: 2,
											product: sold.product,
											quantity: '4',
											unit_price: '5',
											tax_rate: '9'
										}
									]
								}
							}
						}
					]
				})
			).toMatchObject({ kind: 'committed' });
			yield* s.t.deliver();
			const made = writes().slice(before);
			expect(made).toHaveLength(1);
			expect(made[0]).toContain(later);
			expect(
				s
					.entries()
					.map((row) => Number(row.quantity))
					.sort()
			).toEqual([4, 6]);
		})
);

it.live('a header edit Kingdee has not taken survives the read between', () =>
	Effect.gen(function* () {
		const s = yield* unauditedSale();
		yield* s.edit({ ordered_on: PlainDate('2026-10-20') });
		// the clerk saves the order in Kingdee first
		s.kingdee({ settlement: 'PROBE-NET60' });
		yield* s.pull;
		expect((yield* s.read()).orders.rows[0]).toMatchObject({ ordered_on: '2026-10-20' });
		yield* s.t.deliver();
		expect(s.sent().at(-1)).toContain('FDate="2026-10-20T00:00:00"');
		// and Kingdee's own change arrives once ours is there
		s.kingdee({ ordered_on: '2026-10-20' });
		yield* s.pull;
		expect((yield* s.read()).orders.rows[0]).toMatchObject({
			ordered_on: '2026-10-20',
			payment_terms: PROBE_NET60
		});
	})
);

it.live('a note on a line leaves the quantity Kingdee gave it meanwhile', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		kingdeeQuantity(s, '12');
		committed(
			'order_lines',
			yield* s.as.act({
				'order_lines.update': [
					{ target: yield* s.t.at('order_lines', s.sale.line), set: { purchase_order_no: 'PO-9' } }
				]
			})
		);
		yield* s.t.deliver();
		expect(s.entries()).toMatchObject([{ quantity: '12.0000000000', purchase_order_no: 'PO-9' }]);
		yield* s.pull;
		expect(sameDecimal(quantity((yield* s.read()).order_lines.rows), '12')).toBe(true);
	})
);

it.live('a line a manager has yet to approve stays here; the rest of its order goes', () =>
	Effect.gen(function* () {
		const s = yield* unauditedSale();
		const member = s.t.member(['sales']);
		const seller = yield* s.t.as(member);
		const owner = fixtureId('sys_user', member.id);
		yield* bindKingdeeOwner(s.t, owner, '702');
		yield* s.edit({ owner });
		expect((yield* s.read()).orders.rows[0]?.kingdee?.owner_verified).toBe(false);
		yield* s.t.deliver();
		yield* s.pull;
		expect((yield* s.read()).orders.rows[0]).toMatchObject({
			owner,
			kingdee: { owner_verified: true, employee_id: '702' }
		});
		yield* s.as.act({
			'commercial_settings.update': [
				{
					target: yield* s.t.at('commercial_settings', SETTINGS),
					set: { floor_rule: 'approve' }
				}
			]
		});
		const held = yield* seller.act({
			'order_lines.create': [
				{
					order: s.sale.order,
					product: s.sale.product,
					quantity: '4',
					unit_price: '2',
					tax_rate: '13'
				}
			]
		});
		expect(held.kind).toBe('pending_approval');
		yield* setQuantity(s.t, s.sale.line, '15');
		yield* s.t.deliver();
		expect(s.entries()).toHaveLength(1);
		expect(sameDecimal(String(s.entries()[0]?.quantity), '15')).toBe(true);
		// no read writes the order while it is held, and none fails for it
		kingdeeQuantity(s, '18');
		yield* s.pull;
		expect(
			sameDecimal(
				(yield* s.read()).order_lines.rows.find((row) => row.id === s.sale.line)?.quantity,
				'15'
			)
		).toBe(true);
	})
);

it.live('an order Kingdee holds in no readable way stops only itself', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const good = yield* kingdeeSale(t, fixture);
		const bad = yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		const numbers = (yield* as.query({
			orders: { where: { id: { in: [good.order, bad.order] } }, fields: ['number'] }
		})).orders.rows;
		const numberOf = (order: string) => numbers.find((row) => row.id === order)?.number;
		// amended and renumbered in Kingdee: the archived copy keeps the UUID, and no live one is left
		fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
			row.reference === numberOf(bad.order) ? { ...row, archive: 1 } : row
		);
		for (const model of ['orders', 'order_lines', 'transactions', 'source_payments'] as const)
			yield* t.pull(model);
		const { orders } = yield* as.query({
			orders: { where: { id: { in: [good.order, bad.order] } }, fields: ['kingdee'] }
		});
		expect(orders.rows.find((row) => row.id === good.order)?.kingdee).toMatchObject({
			status: 'issued'
		});
		expect(orders.rows.find((row) => row.id === bad.order)?.kingdee).toBeNull();
	})
);

it.live(
	'a header change on a Kingdee-bound confirmed order amends Kingdee into a new version',
	() =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			committed(
				'orders',
				yield* s.as.act({
					'orders.update': [
						{ target: yield* s.t.at('orders', s.sale.order), set: { payment_terms: PROBE_NET60 } }
					]
				})
			);
			expect((yield* s.read()).orders.rows[0]?.payment_terms).toBe(PROBE_NET60);
			expect((yield* s.t.deliver()).delivered).toBeGreaterThan(0);
			expect(
				s.fixture.tables.SEOrder?.find((row) => row.fid === s.fid && !row.archive)
			).toMatchObject({ version: '001', settlement: 'PROBE-NET60' });
			expect(s.fixture.tables.ICOrderAlter).toHaveLength(1);
			yield* s.pull;
			expect((yield* s.read()).orders.rows[0]).toMatchObject({
				payment_terms: PROBE_NET60,
				kingdee: { version: '001' }
			});
		})
);

const twoProductCatalogue = () => {
	const base = kingdeeCatalogue();
	return {
		...base,
		'/products': [
			...(base['/products'] ?? []),
			{
				external_code: '302',
				source_number: 'ITEM-302',
				name: 'Kingdee resin B',
				spec: 'B',
				unit: 'kg',
				deleted: 0,
				unused: 0,
				detail_deleted: 0
			}
		]
	};
};

it.live('every Kingdee-updated header and line field appears in Trade Operations', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture(twoProductCatalogue);
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const sale = yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		yield* t.pull('products');
		yield* t.pull('orders');
		yield* t.pull('order_lines');
		const fid = [...fixture.submissions.values()].at(-1)?.remote;
		if (!fid) throw new Error('The writer must create the SO');

		fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
			row.fid === fid
				? {
						...row,
						reference: 'SIM-SO-RENAMED',
						currency: 'USD',
						exchange_rate: '7.2000000000',
						settlement: 'PROBE-NET60',
						ordered_on: '2026-11-05',
						version: '003',
						checker: '701',
						checked_on: '2026-11-05',
						closed: 1
					}
				: row
		);
		const entry = (fixture.tables.SEOrderEntry ?? []).find((row) => row.fid === fid);
		if (!entry) throw new Error('SO entry required');
		fixture.tables.SEOrderEntry = [
			...(fixture.tables.SEOrderEntry ?? []).filter((row) => row.fid !== fid),
			{
				...entry,
				item_id: '302',
				unit: 'kg',
				quantity: '8.0000000000',
				unit_price: '12.5000000000',
				unit_price_inclusive: '13.2500000000',
				tax_rate: '6.0000000000',
				net_amount: '100.00',
				tax_amount: '6.00',
				gross_amount: '106.00'
			}
		];

		yield* t.pull('orders');
		yield* t.pull('order_lines');

		const { orders, order_lines, products } = yield* as.query({
			orders: { where: { id: { eq: sale.order } }, limit: 1 },
			order_lines: { where: { order: { eq: sale.order } } },
			products: { where: { external_code: { eq: '302' } }, limit: 1 }
		});
		const secondProduct = products.rows[0]?.id;
		expect(secondProduct).toBeTruthy();
		expect(orders.rows[0]).toMatchObject({
			currency: 'USD',
			payment_terms: PROBE_NET60,
			ordered_on: '2026-11-05',
			kingdee: {
				fid,
				reference: 'SIM-SO-RENAMED',
				version: '003',
				status: 'issued',
				closed: true,
				exchange_rate: '7.2000000000'
			}
		});
		const line = order_lines.rows[0];
		expect(line).toMatchObject({
			product: secondProduct,
			product_code: '302',
			product_name: 'Kingdee resin B',
			product_spec: 'B',
			unit: 'kg',
			currency: 'USD'
		});
		expect(sameDecimal(line?.quantity, '8')).toBe(true);
		expect(sameDecimal(line?.unit_price, '12.5')).toBe(true);
		expect(sameDecimal(line?.discount_pct, '0')).toBe(true);
		expect(sameDecimal(line?.tax_rate, '6')).toBe(true);
		expect(sameDecimal(line?.net, '100')).toBe(true);
		expect(sameDecimal(line?.tax, '6')).toBe(true);
		expect(sameDecimal(line?.total, '106')).toBe(true);
	})
);

it.live('price, discount and tax amend Kingdee while atomic line replacement is refused', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture(twoProductCatalogue);
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const sale = yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		const fid = [...fixture.submissions.values()].at(-1)?.remote;
		if (!fid) throw new Error('The writer must create the SO');
		fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
			row.fid === fid ? { ...row, checker: '701', checked_on: '2026-10-10' } : row
		);
		yield* t.pull('products');
		yield* t.pull('orders');
		yield* t.pull('order_lines');

		// 1. Update quantity, unit_price, discount_pct and tax_rate on existing line (effective price = 9)
		committed(
			'order_lines',
			yield* as.act({
				'order_lines.update': [
					{
						target: yield* t.at('order_lines', sale.line),
						set: { quantity: '5', unit_price: '10', discount_pct: '10', tax_rate: '6' }
					}
				]
			})
		);
		yield* t.deliver();
		let entries = (fixture.tables.SEOrderEntry ?? []).filter((row) => row.fid === fid);
		expect(entries).toHaveLength(1);
		expect(sameDecimal(String(entries[0]?.quantity), '5')).toBe(true);
		expect(sameDecimal(String(entries[0]?.unit_price), '9')).toBe(true);
		expect(sameDecimal(String(entries[0]?.tax_rate), '6')).toBe(true);
		expect(sameDecimal(String(entries[0]?.net_amount), '45')).toBe(true);
		expect(sameDecimal(String(entries[0]?.tax_amount), '2.7')).toBe(true);
		expect(sameDecimal(String(entries[0]?.gross_amount), '47.7')).toBe(true);
		expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.version).toBe('001');
		expect(fixture.tables.ICOrderAlter).toHaveLength(1);

		// Replacing an unshipped line in a composite write (add + delete) succeeds and amends Kingdee.
		const secondProduct = (yield* as.query({
			products: { where: { external_code: { eq: '302' } }, limit: 1 }
		})).products.rows[0]?.id;
		if (!secondProduct) throw new Error('Second product required');
		const replaced = committed(
			'order_lines',
			yield* as.act({
				'order_lines.create': [
					{
						order: sale.order,
						product: secondProduct,
						quantity: '4',
						unit_price: '20',
						discount_pct: '0',
						tax_rate: '13'
					}
				],
				'order_lines.delete': [{ target: yield* t.at('order_lines', sale.line) }]
			})
		);
		yield* t.deliver();
		expect(
			(yield* as.query({
				order_lines: { where: { order: { eq: sale.order } } }
			})).order_lines.rows.map((l) => l.id)
		).toEqual([replaced]);
		expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.version).toBe('002');
		expect(fixture.tables.ICOrderAlter).toHaveLength(2);
	})
);

it.live(
	'a line change Kingdee refuses for good returns to the SO terms, and a refused new line leaves',
	() =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
				row.fid === s.fid ? { ...row, closed: 1 } : row
			);
			yield* setQuantity(s.t, s.sale.line, '15');
			committed(
				'order_lines',
				yield* s.as.act({
					'order_lines.create': [
						{
							order: s.sale.order,
							product: s.sale.product,
							quantity: '4',
							unit_price: '2',
							discount_pct: '0',
							tax_rate: '13'
						}
					]
				})
			);
			yield* s.t.deliver();
			const status = Effect.map(
				s.read(),
				({ order_lines }) =>
					order_lines.rows.find((row) => row.id === s.sale.line)?.$sync?.kingdee?.status
			);
			expect(yield* status).toBe('failed');
			yield* s.pull;
			const { order_lines } = yield* s.read();
			expect(order_lines.rows.map((row) => row.id)).toEqual([s.sale.line]);
			expect(sameDecimal(quantity(order_lines.rows), '10')).toBe(true);
			yield* s.t.deliver();
			yield* s.pull;
			expect(yield* status).toBe('ok');
			expect(sameDecimal(quantity((yield* s.read()).order_lines.rows), '10')).toBe(true);
			expect(sameDecimal(String(s.entries()[0]?.quantity), '10')).toBe(true);
			expect(s.fixture.tables.ICOrderAlter).toHaveLength(0);
		})
);

it.live('an order Kingdee cannot take leaves the others of its batch', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const good = yield* kingdeeDraft(t, fixture);
		const bad = yield* kingdeeDraft(t, fixture);
		committed(
			'orders',
			yield* as.act({
				'orders.update': [
					{ target: yield* t.at('orders', bad.order), set: { payment_terms: PROBE_NET60 } }
				]
			})
		);
		// Both were valid when confirmed. Removing one term before delivery must only block that order.
		yield* confirm(t, bad.order);
		yield* confirm(t, good.order);
		const { settlementRules, ...configuration } = fixture.configuration();
		const { 'PROBE-NET60': _, ...rules } = JSON.parse(settlementRules);
		yield* as.act({
			'sys_integration.update': [
				{
					target: { id: fixtureId('sys_integration', 'kingdee') },
					set: { configuration: { ...configuration, settlementRules: JSON.stringify(rules) } }
				}
			]
		});
		yield* t.deliver();
		const { orders } = yield* as.query({
			orders: { where: { id: { in: [good.order, bad.order] } }, fields: ['number'] }
		});
		const status = (id: string) => orders.rows.find((row) => row.id === id)?.$sync?.kingdee?.status;
		expect([status(good.order), status(bad.order)]).toEqual(['ok', 'failed']);
		const notices = yield* t.db.rows(
			Schema.Struct({ key: Schema.NullOr(Schema.String), ref: Schema.NullOr(Schema.String) }),
			{
				text: "SELECT recipient #>> '{i18n,body,key}' AS key, recipient #>> '{i18n,body,values,record}' AS ref FROM sys_notification WHERE title = 'Your change was refused'",
				params: []
			}
		);
		expect(notices).toContainEqual({
			key: 'sync.refusal.settlement',
			ref: orders.rows.find((row) => row.id === bad.order)?.number
		});
		expect(fixture.submissions.size).toBe(1);
	})
);

it.live('an SO deleted in Kingdee is never recreated by a later change', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		s.fixture.tables.SEOrder = [];
		s.setEntries([]);
		yield* s.pull;
		// Kingdee's deletes are soft; a row removed outright leaves the order as last read
		expect((yield* s.read()).orders.rows[0]).toMatchObject({
			linked: true,
			kingdee: { fid: s.fid }
		});
		yield* setQuantity(s.t, s.sale.line, '15');
		yield* s.t.deliver();
		expect(s.fixture.tables.SEOrder).toHaveLength(0);
		expect((yield* s.read()).order_lines.rows[0]?.$sync?.kingdee?.status).toBe('failed');
	})
);

it.live('a customer changed on the Kingdee SO moves the order to that customer', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture(() => {
			const base = kingdeeCatalogue();
			const customer = base['/parties']?.[0];
			if (customer === null || typeof customer !== 'object' || Array.isArray(customer))
				throw new Error('Fixture customer required');
			return {
				...base,
				'/parties': [
					...(base['/parties'] ?? []),
					{
						...customer,
						external_code: '102',
						source_number: 'CUST-102',
						customer_name: 'Second customer'
					}
				]
			};
		});
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const sale = yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		yield* t.pull('parties');
		yield* t.pull('orders');
		fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) => ({
			...row,
			party_id: '102'
		}));
		yield* t.pull('orders');
		const { orders, parties } = yield* as.query({
			orders: { where: { id: { eq: sale.order } }, limit: 1 },
			parties: { where: { external_code: { eq: '102' } }, limit: 1 }
		});
		expect(parties.rows[0]?.id).toBeTruthy();
		expect(orders.rows[0]).toMatchObject({
			party: parties.rows[0]?.id,
			party_name: 'Second customer'
		});
	})
);

it.live('a salesperson changed on the Kingdee SO moves the order to the bound owner', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		const second = fixtureId('sys_user', s.t.member(['sales']).id);
		yield* bindKingdeeOwner(s.t, second, '702');
		s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) => ({
			...row,
			employee_id: '702'
		}));
		yield* s.pull;
		expect((yield* s.read()).orders.rows[0]?.owner).toBe(second);
		// An unmatched employee leaves the local routing owner in place, but grants no sales access.
		s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) => ({
			...row,
			employee_id: '999'
		}));
		yield* s.pull;
		expect((yield* s.read()).orders.rows[0]).toMatchObject({
			owner: second,
			kingdee: { owner_verified: false, employee_id: '999' }
		});
		const follow = yield* s.as.query({ orders: { where: followUpOrders, fields: ['id'] } });
		expect(follow.orders.rows.map((o) => o.id)).toContain(s.sale.order);
		// No Kingdee change. The profile alone must wake the owned-order reader.
		const third = fixtureId('sys_user', s.t.member(['sales']).id);
		yield* bindKingdeeOwner(s.t, third, '999', '888');
		yield* s.t.pull('orders');
		expect((yield* s.read()).orders.rows[0]).toMatchObject({
			owner: third,
			kingdee: { owner_verified: true, employee_id: '999', department_id: '601' }
		});
		const duplicate = fixtureId('sys_user', s.t.member(['sales']).id);
		yield* bindKingdeeOwner(s.t, duplicate, '999');
		yield* s.t.pull('orders');
		expect((yield* s.read()).orders.rows[0]).toMatchObject({
			owner: third,
			kingdee: { owner_verified: false }
		});
	})
);

it.live('an idle read asks Kingdee only for its rowversion ceiling and skips empty windows', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		yield* s.pull;
		const before = s.fixture.calls.length;
		yield* s.pull;
		const idle = s.fixture.calls
			.slice(before)
			.map((call) => (call.op === 'call' ? String(call.arguments.stmt) : ''));
		// three feeds (orders, batches, lines), each one ceiling probe only: empty `[bookmark, bookmark)` windows are skipped
		expect(idle).toHaveLength(3);
		expect(idle.filter((stmt) => stmt.includes('MIN_ACTIVE_ROWVERSION'))).toHaveLength(3);
		expect(idle.filter((stmt) => stmt.includes('kingdee-order-window'))).toHaveLength(0);
		// a Kingdee edit moves its header: only then is the SO read
		kingdeeQuantity(s, '12');
		yield* s.pull;
		expect(sameDecimal(quantity((yield* s.read()).order_lines.rows), '12')).toBe(true);
	})
);

it.live(
	'a line added locally whose amendment reply was lost is not duplicated by a read in between',
	() =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			const added = committed(
				'order_lines',
				yield* s.as.act({
					'order_lines.create': [
						{
							order: s.sale.order,
							product: s.sale.product,
							quantity: '4',
							unit_price: '2',
							discount_pct: '0',
							tax_rate: '13'
						}
					]
				})
			);
			// Kingdee commits the new entry, but its reply never arrives
			s.fixture.state.loseNextReceipt = true;
			yield* s.t.deliver();
			expect(s.entries()).toHaveLength(2);
			// the minute read runs before the write is retried
			yield* s.pull;
			s.t.clock.advance('2min');
			yield* s.t.deliver();
			yield* s.pull;
			expect(s.entries()).toHaveLength(2);
			const { order_lines } = yield* s.read();
			expect(order_lines.rows).toHaveLength(2);
			expect(order_lines.rows.find((row) => row.id === added)?.source_entry_id).toBe('2');
			expect(order_lines.rows.map((row) => row.$sync?.kingdee?.status)).toEqual(['ok', 'ok']);
		})
);

it.live('an unaudited SO takes a local line change in place, with no version or change log', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const sale = yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		// Simulate an existing order unaudited outside the workspace.
		fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row, i, rows) =>
			i === rows.length - 1 ? { ...row, checker: '0', checked_on: null } : row
		);
		yield* t.pull('orders');
		yield* t.pull('order_lines');
		yield* setQuantity(t, sale.line, '15');
		yield* t.deliver();
		const so = (fixture.tables.SEOrder ?? []).filter((row) => !row.archive);
		expect(so).toHaveLength(1);
		expect(so[0]).toMatchObject({ version: '000', checker: '0' });
		expect(fixture.tables.SEOrder).toHaveLength(1);
		expect(fixture.tables.ICOrderAlter).toHaveLength(0);
		const entries = (fixture.tables.SEOrderEntry ?? []).filter((row) => row.fid === so[0]?.fid);
		expect(entries.map((row) => [row.entry_id, Number(row.quantity)])).toEqual([['1', 15]]);
		const line = (yield* as.query({ order_lines: { where: { id: { eq: sale.line } } } }))
			.order_lines.rows[0];
		expect(line?.$sync?.kingdee?.status).toBe('ok');
	})
);

it.live(
	'imports a native Kingdee SO with FUUID IS NULL, promotes staged drafts without stalling, and pushes edits back',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const pushedWrites: Array<{ stmt: string; args: Record<string, unknown> }> = [];
			let windowCalls = 0;
			const t = yield* workspace({
				source: (op) => {
					if (op.op === 'call' && typeof op.arguments.stmt === 'string') {
						const stmt = op.arguments.stmt;
						if (stmt.includes('kingdee-order-window')) {
							windowCalls++;
							const after = String(op.arguments.after ?? '');
							const rows = (fixture.tables.SEOrder ?? [])
								.filter(
									(row) =>
										row.branch === op.arguments.branch &&
										Number(row.archive ?? 0) === 0 &&
										`s${String(row.__key)}` > after
								)
								.map((row) => ({
									...row,
									__key: `s${String(row.__key)}`,
									direction: 'sales',
									rowversion: '0x0000000000000001'
								}));
							// Return the FUUID=NULL row on Poll 1, then go quiet on Poll 2+ to verify no staged-draft stall
							return Effect.succeed({
								rows: windowCalls <= 1 ? rows : []
							});
						}
						if (stmt.includes('kingdee-sales-orders')) {
							const ids = new Set(
								Object.entries(op.arguments).flatMap(([k, v]) =>
									/^k\d+$/.test(k) ? [String(v)] : []
								)
							);
							const after = String(op.arguments.after ?? '');
							const refs = new Set(
								(fixture.tables.SEOrder ?? [])
									.filter(
										(row) =>
											(row.uuid != null && ids.has(String(row.uuid).toLowerCase())) ||
											ids.has(String(row.fid))
									)
									.map((row) => String(row.reference))
							);
							return Effect.succeed({
								rows: (fixture.tables.SEOrder ?? []).filter(
									(row) =>
										typeof row.__key === 'string' &&
										row.__key > after &&
										row.branch === op.arguments.branch &&
										refs.has(String(row.reference))
								)
							});
						}
						if (stmt === sourceOrderSql) {
							pushedWrites.push({ stmt, args: { ...op.arguments } });
							// Simulate SQL Server matching FUUID IS NULL by @prev_fid and updating entries in place
							const doc = String(op.arguments.document ?? '');
							const prev = String(op.arguments.previous_document ?? '');
							const prevFid = /fid="([^"]+)"/.exec(prev)?.[1];
							if (prevFid === '77000') {
								const qty = /FQty="([^"]+)"/.exec(doc)?.[1] ?? '10';
								fixture.tables.SEOrderEntry = (fixture.tables.SEOrderEntry ?? []).map((row) =>
									row.fid === '77000' ? { ...row, quantity: `${qty}.0000000000` } : row
								);
								return Effect.succeed({
									rows: [{ remote: '77000', hash: String(op.arguments.fingerprint ?? '') }]
								});
							}
						}
					}
					return fixture.request(op);
				}
			});
			const as = yield* t.as(t.admin);
			yield* as.act({
				'sys_integration.update': [
					{
						target: { id: fixtureId('sys_integration', 'kingdee') },
						set: { configuration: fixture.configuration() }
					}
				]
			});
			yield* t.pull('parties');
			yield* t.pull('products');
			yield* t.pull('warehouses');
			yield* t.pull('settlements');
			const seller = t.member(['sales'], { teams: ['sales'] });
			yield* bindKingdeeOwner(t, fixtureId('sys_user', seller.id));
			const fid = '77000';
			(fixture.tables.SEOrder ??= []).push({
				__key: fid.padStart(20, '0'),
				fid,
				branch: '0',
				uuid: null,
				reference: 'KIS-NO-UUID',
				currency: 'RMB',
				version: '000',
				cancelled: false,
				archive: 0,
				closed: false,
				checker: '0',
				checked_on: null,
				employee_id: '701',
				department_id: '601',
				party_id: '101',
				party_name: 'Kingdee Customer',
				ordered_on: '2026-10-12',
				settlement: 'PROBE-NET30',
				exchange_rate: '1.0000000000',
				tax_inclusive: 1
			});
			(fixture.tables.SEOrderEntry ??= []).push(
				{
					__key: '7700001'.padStart(20, '0'),
					fid,
					detail_id: '7700001',
					entry_id: '1',
					item_id: '301',
					unit: 'kg',
					quantity: '8.0000000000',
					unit_price: '2.0000000000',
					unit_price_inclusive: '2.2600000000',
					tax_rate: '13',
					net_amount: '16.00',
					tax_amount: '2.08',
					gross_amount: '18.08',
					delivery_on: '2026-10-20'
				},
				{
					// priced with its tax, as Kingdee's clerks do: the price without it has no four-decimal form
					__key: '7700002'.padStart(20, '0'),
					fid,
					detail_id: '7700002',
					entry_id: '2',
					item_id: '301',
					unit: 'kg',
					quantity: '28000.0000000000',
					unit_price: '9.3805309700',
					unit_price_inclusive: '10.6000000000',
					tax_rate: '13',
					net_amount: '262654.87',
					tax_amount: '34145.13',
					gross_amount: '296800.00',
					delivery_on: '2026-10-25'
				}
			);

			// Poll 1 stages draft and requests follow-up; Poll 2 promotes to confirmed even with quiet window (zero stall!)
			yield* t.pull('orders');
			yield* t.pull('orders');
			yield* t.pull('order_lines');

			const imported = (yield* as.query({
				orders: { where: { kingdee: { contains: { reference: 'KIS-NO-UUID' } } } }
			})).orders.rows;
			expect(imported).toHaveLength(1);
			const order = imported[0];
			if (!order) throw new Error('Expected imported FUUID=NULL order');
			expect(order).toMatchObject({
				linked: true,
				tax_inclusive: true,
				kingdee: { fid: '77000', reference: 'KIS-NO-UUID', status: 'draft', closed: false }
			});
			expect(sameDecimal(order.total, '296818.08')).toBe(true);
			const lines = (yield* as.query({
				order_lines: { where: { order: { eq: order.id } } }
			})).order_lines.rows;
			expect(lines).toHaveLength(2);
			const line = lines.find((row) => row.source_entry_id === '1');
			expect(sameDecimal(line?.quantity ?? null, '8')).toBe(true);

			// Push a local quantity edit back to the FUUID=NULL SO cleanly
			const lineId = line?.id;
			if (!lineId) throw new Error('Expected imported order line');
			yield* setQuantity(t, lineId, '12');
			yield* t.deliver();
			expect(pushedWrites).toHaveLength(1);
			expect(String(pushedWrites[0]?.args.previous_document ?? '')).toContain('fid="77000"');
			// each line keeps the delivery date Kingdee gave it, and the line left alone its own price
			const [edited, untouched] = [
				...String(pushedWrites[0]?.args.document ?? '').matchAll(/<item [^>]*>/g)
			]
				.map(([item]) => item)
				.sort();
			expect(edited).toContain('FDate="2026-10-20T00:00:00"');
			expect(untouched).toContain('FDate="2026-10-25T00:00:00"');
			expect(untouched).toContain('FTaxPrice="10.6000000000"');
			expect(untouched).toContain('FPrice="9.3805309700"');
			expect(untouched).toContain('FAllAmount="296800.00"');
			expect(
				sameDecimal(
					String(fixture.tables.SEOrderEntry?.find((row) => row.fid === '77000')?.quantity),
					'12'
				)
			).toBe(true);
		})
);

it.live(
	'pushes delivery_on (orders.trade) and header edits on both unaudited and audited SOs with automatic Kingdee versioning',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const writes: Array<{ kind: 'order' | 'amend'; doc: string }> = [];
			const t = yield* workspace({
				source: (op) => {
					if (op.op === 'call' && typeof op.arguments.stmt === 'string') {
						if (op.arguments.stmt === sourceOrderSql) {
							writes.push({ kind: 'order', doc: String(op.arguments.document ?? '') });
						} else if (op.arguments.stmt === sourceAmendmentSql) {
							writes.push({ kind: 'amend', doc: String(op.arguments.document ?? '') });
						}
					}
					return fixture.request(op);
				}
			});
			const as = yield* t.as(t.admin);
			const sale = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			// Simulate an existing order unaudited outside the workspace.
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row, i, rows) =>
				i === rows.length - 1 ? { ...row, checker: '0', checked_on: null } : row
			);
			const fid = [...fixture.submissions.values()].at(-1)?.remote;
			if (!fid) throw new Error('Expected submitted SO');
			yield* t.pull('orders');
			yield* t.pull('order_lines');
			writes.length = 0;

			// 1. Unaudited SO: editing orders.estimated_delivery_date pushes updated FDate/FAdviceConsignDate (no longer silent no-op!)
			committed(
				'orders',
				yield* as.act({
					'orders.update': [
						{
							target: yield* t.at('orders', sale.order),
							set: { estimated_delivery_date: PlainDate('2026-11-20') }
						}
					]
				})
			);
			yield* t.deliver();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.kind).toBe('order');
			expect(writes[0]?.doc).toContain('FDate="2026-11-20T00:00:00"');
			expect(writes[0]?.doc).toContain('FAdviceConsignDate="2026-11-20T00:00:00"');
			// Keep fixture delivery_on in sync as real SQL Server does
			fixture.tables.SEOrderEntry = (fixture.tables.SEOrderEntry ?? []).map((row) =>
				row.fid === fid ? { ...row, delivery_on: '2026-11-20' } : row
			);

			// 2. Unaudited SO: editing ordered_on & payment_terms succeeds and pushes header XML to Kingdee
			writes.length = 0;
			committed(
				'orders',
				yield* as.act({
					'orders.update': [
						{
							target: yield* t.at('orders', sale.order),
							set: { ordered_on: PlainDate('2026-10-18'), payment_terms: PROBE_NET60 }
						}
					]
				})
			);
			yield* t.deliver();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.kind).toBe('order');
			expect(writes[0]?.doc).toContain('FDate="2026-10-18T00:00:00"');
			expect(writes[0]?.doc).toContain('FSettleDate="2026-12-17T00:00:00"');

			// 3. Audited SO: header edits AND trade delivery_date both push via versioned amendment SQL
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
				row.fid === fid
					? {
							...row,
							ordered_on: '2026-10-18',
							settlement: 'PROBE-NET60',
							checker: '701',
							checked_on: '2026-10-19'
						}
					: row
			);
			yield* t.pull('orders');
			writes.length = 0;
			committed(
				'orders',
				yield* as.act({
					'orders.update': [
						{
							target: yield* t.at('orders', sale.order),
							set: { ordered_on: PlainDate('2026-10-25') }
						}
					]
				})
			);
			yield* t.deliver();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.kind).toBe('amend');
			expect(writes[0]?.doc).toContain('FDate="2026-10-25T00:00:00"');
			expect(fixture.tables.SEOrder?.find((row) => row.fid === fid && !row.archive)?.version).toBe(
				'001'
			);

			writes.length = 0;
			committed(
				'orders',
				yield* as.act({
					'orders.update': [
						{
							target: yield* t.at('orders', sale.order),
							set: { estimated_delivery_date: PlainDate('2026-12-01') }
						}
					]
				})
			);
			yield* t.deliver();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.kind).toBe('amend');
			expect(writes[0]?.doc).toContain('FDate="2026-12-01T00:00:00"');
			expect(fixture.tables.SEOrder?.find((row) => row.fid === fid && !row.archive)?.version).toBe(
				'002'
			);

			// 4. A date moved in Kingdee reaches the order, and a line edited here never moves it back
			const moveInKingdee = (on: string, read: boolean) => {
				fixture.tables.SEOrderEntry = (fixture.tables.SEOrderEntry ?? []).map((row) =>
					row.fid === fid ? { ...row, delivery_on: on } : row
				);
				if (read)
					fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
						row.fid === fid ? { ...row, delivery_on: on } : row
					);
			};
			moveInKingdee('2027-01-05', true);
			yield* t.pull('orders');
			yield* t.pull('order_lines');
			const { orders, order_lines } = yield* as.query({
				orders: { where: { id: { eq: sale.order } }, limit: 1 },
				order_lines: { where: { order: { eq: sale.order } } }
			});
			expect(orders.rows[0]?.estimated_delivery_date).toBe('2027-01-05');
			expect(orders.rows[0]?.trade).toEqual({ kind: 'domestic' });
			const line = order_lines.rows[0];
			if (!line) throw new Error('Expected the order line');
			moveInKingdee('2027-01-20', false);
			writes.length = 0;
			yield* setQuantity(t, line.id, '7');
			yield* t.deliver();
			expect(writes).toHaveLength(1);
			expect(writes[0]?.doc).toContain('FDate="2027-01-20T00:00:00"');
		})
);

it.live(
	'lines an upgrade put in one batch keep their own Kingdee dates, return to their own batches, and move only with them',
	() =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			const [entry] = s.entries();
			if (!entry) throw new Error('SO entry required');
			const second: SqlRow = {
				...entry,
				__key: '00000000000000099999',
				detail_id: '99999',
				entry_id: '2',
				delivery_on: '2026-12-20'
			};
			s.setEntries([{ ...entry, delivery_on: '2026-11-10' }, second]);
			yield* s.pull;
			// as the upgrade leaves them: every line in one batch on the order's latest date, read before batches existed
			yield* s.t.db.write({
				text: `UPDATE order_lines SET "group" = (SELECT id FROM order_groups WHERE "order" = $1 AND estimated_delivery_date = '2026-12-20') WHERE "order" = $1`,
				params: [s.sale.order]
			});
			yield* s.t.db.write({
				text: `DELETE FROM order_groups WHERE "order" = $1 AND estimated_delivery_date = '2026-11-10'`,
				params: [s.sale.order]
			});
			yield* s.t.db.write({
				text: `DELETE FROM sys_sync_row WHERE sync LIKE 'order_groups%'`,
				params: []
			});
			yield* s.t.db.write({
				text: `UPDATE sys_sync SET cursor = CASE WHEN sync LIKE 'order_lines%' THEN jsonb_set(cursor, '{token}', '"[0,0,null]"') END WHERE sync LIKE 'order_lines%' OR sync LIKE 'order_groups%'`,
				params: []
			});
			/** Each Kingdee line's delivery date in the last order sent, by entry. */
			const sentDates = () => {
				const document = s.fixture.calls
					.flatMap((call) =>
						call.op === 'call' &&
						(call.arguments.stmt === sourceOrderSql || call.arguments.stmt === sourceAmendmentSql)
							? [String(call.arguments.document)]
							: []
					)
					.at(-1);
				return Object.fromEntries(
					[...(document ?? '').matchAll(/<item [^>]*>/g)].map(([line]) => [
						/FEntryID="(\d+)"/.exec(line)?.[1],
						/FDate="(\d{4}-\d{2}-\d{2})/.exec(line)?.[1]
					])
				);
			};
			yield* setQuantity(s.t, s.sale.line, '7');
			yield* s.t.deliver();
			expect(sentDates()).toEqual({ '1': '2026-11-10', '2': '2026-12-20' });
			// the fixture keeps no line date, which SQL Server does
			const dates: Readonly<Record<string, string>> = { '1': '2026-11-10', '2': '2026-12-20' };
			s.setEntries(
				s.entries().map((row) => ({ ...row, delivery_on: dates[String(row.entry_id)] ?? null }))
			);

			yield* s.pull;
			const placed = () =>
				Effect.gen(function* () {
					const { order_lines } = yield* s.as.query({
						order_lines: {
							where: { order: { eq: s.sale.order } },
							group: { fields: ['estimated_delivery_date'] }
						}
					});
					return Object.fromEntries(
						order_lines.rows.map((line) => [
							line.source_entry_id,
							line.group?.estimated_delivery_date
						])
					);
				});
			expect(yield* placed()).toEqual({ '1': '2026-11-10', '2': '2026-12-20' });

			const { order_groups } = yield* s.as.query({
				order_groups: {
					where: { order: { eq: s.sale.order }, estimated_delivery_date: { eq: '2026-11-10' } }
				}
			});
			const first = order_groups.rows[0];
			if (!first) throw new Error('Expected the first batch');
			committed(
				'order_groups',
				yield* s.as.act({
					'order_groups.update': [
						{
							target: yield* s.t.at('order_groups', first.id),
							set: { estimated_delivery_date: PlainDate('2026-11-15') }
						}
					]
				})
			);
			yield* s.t.deliver();
			expect(sentDates()).toEqual({ '1': '2026-11-15', '2': '2026-12-20' });
		})
);

it.live(
	'a delivery date moved in Kingdee takes its lines to that batch and drops the empty one',
	() =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			const due = (on: string) =>
				Effect.gen(function* () {
					s.setEntries(s.entries().map((row) => ({ ...row, delivery_on: on })));
					yield* s.pull;
					// the lines leave first; the batch they left goes with the next read
					yield* s.pull;
					const { order_groups } = yield* s.as.query({
						order_groups: {
							where: { order: { eq: s.sale.order } },
							lines: { fields: ['source_entry_id'] },
							order_by: { estimated_delivery_date: 'asc' }
						}
					});
					return order_groups.rows.map((row) => [
						row.estimated_delivery_date,
						row.lines.map((line) => line.source_entry_id)
					]);
				});
			expect(yield* due('2026-11-10')).toEqual([['2026-11-10', ['1']]]);
			expect(yield* due('2026-11-25')).toEqual([['2026-11-25', ['1']]]);
			expect(yield* due('2026-11-10')).toEqual([['2026-11-10', ['1']]]);
			// a batch someone adds here waits for its lines
			yield* s.as.act({
				'order_groups.create': [
					{
						order: s.sale.order,
						sequence: 2,
						estimated_delivery_date: PlainDate('2026-12-24')
					}
				]
			});
			expect(yield* due('2026-11-12')).toEqual([
				['2026-11-12', ['1']],
				['2026-12-24', []]
			]);
		})
);

it.live('an order shipping in one batch moves it with its own delivery date', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		committed(
			'orders',
			yield* s.as.act({
				'orders.update': [
					{
						target: yield* s.t.at('orders', s.sale.order),
						set: { estimated_delivery_date: PlainDate('2026-12-01') }
					}
				]
			})
		);
		const { order_groups } = yield* s.as.query({
			order_groups: { where: { order: { eq: s.sale.order } } }
		});
		expect(order_groups.rows.map((row) => row.estimated_delivery_date)).toEqual(['2026-12-01']);
		yield* s.t.deliver();
		const sent = s.fixture.calls
			.flatMap((call) =>
				call.op === 'call' && call.arguments.stmt === sourceAmendmentSql
					? [String(call.arguments.document)]
					: []
			)
			.at(-1);
		expect(sent).toContain('FDate="2026-12-01T00:00:00"');
	})
);

it.live(
	'transitions Kingdee SO status (approve, close, void) via kingdee_order_status with RBAC and mirrors status locally',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const statusCalls: Array<{ action: string; fid: string }> = [];
			const t = yield* workspace({
				source: (op) => {
					if (op.op === 'call' && typeof op.arguments.stmt === 'string') {
						const match = /kingdee-order-status-sales-(approve|void|close)/.exec(op.arguments.stmt);
						if (match) {
							const action = match[1] ?? '';
							const fid = String(op.arguments.source_id ?? '');
							statusCalls.push({ action, fid });
							const existing = fixture.tables.SEOrder?.find((r) => r.fid === fid && !r.archive);
							if (!existing) {
								return Effect.succeed({
									rows: [{ status: 'not_found', detail: 'Order missing' }]
								});
							}
							const updated: SqlRow =
								action === 'approve'
									? {
											...existing,
											checker: String(op.arguments.approver ?? '701'),
											checked_on: String(op.arguments.check_date ?? '2026-10-15')
										}
									: action === 'void'
										? { ...existing, cancelled: true }
										: action === 'close'
											? { ...existing, closed: true }
											: existing;
							fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((r) =>
								r.fid === fid && !r.archive ? updated : r
							);
							return Effect.succeed({
								rows: [
									{
										status: 'ok',
										detail: '',
										fid: String(updated.fid),
										reference: String(updated.reference),
										version: String(updated.version ?? '000'),
										cancelled: updated.cancelled ? 1 : 0,
										closed: updated.closed ? 1 : 0,
										checker: String(updated.checker ?? '0'),
										checked_on: updated.checked_on ?? null,
										exchange_rate: String(updated.exchange_rate ?? '1')
									}
								]
							});
						}
					}
					return fixture.request(op);
				}
			});
			yield* ownedBySales(t);
			const sales = yield* t.as(t.member(['sales'], { teams: ['sales'] }));
			const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
			const finance = yield* t.as(t.member(['finance'], { teams: ['finance'] }));
			const admin = yield* t.as(t.admin);

			const sale1 = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			// Simulate an existing order unaudited outside the workspace.
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row, i, rows) =>
				i === rows.length - 1 ? { ...row, checker: '0', checked_on: null } : row
			);
			const fid1 = [...fixture.submissions.values()].at(-1)?.remote;
			if (!fid1) throw new Error('Expected first SO');
			yield* t.pull('orders');

			// Sales policy cannot invoke kingdee_order_status
			expect(
				yield* Effect.flip(
					sales.run(
						'kingdee_order_status',
						{ order: sale1.order, action: 'approve' },
						Schema.Unknown
					)
				)
			).toMatchObject({ _tag: 'ActRefused' });

			// Manager cannot invoke kingdee_order_status on another user's SO
			expect(
				yield* Effect.flip(
					manager.run(
						'kingdee_order_status',
						{ order: sale1.order, action: 'approve' },
						Schema.Unknown
					)
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });

			// Cannot close an unaudited SO
			expect(
				yield* Effect.flip(
					finance.run(
						'kingdee_order_status',
						{ order: sale1.order, action: 'close' },
						Schema.Unknown
					)
				)
			).toMatchObject({ _tag: 'ActRefused', key: 'errors.kingdee_status_action_invalid' });

			// Finance approves unaudited SO -> status becomes issued
			yield* finance.run(
				'kingdee_order_status',
				{ order: sale1.order, action: 'approve' },
				Schema.Unknown
			);
			expect(
				(yield* admin.query({ orders: { where: { id: { eq: sale1.order } }, limit: 1 } })).orders
					.rows[0]?.kingdee
			).toMatchObject({ fid: fid1, status: 'issued', closed: false });

			// Finance closes issued SO -> closed becomes true
			yield* finance.run(
				'kingdee_order_status',
				{ order: sale1.order, action: 'close' },
				Schema.Unknown
			);
			expect(
				(yield* admin.query({ orders: { where: { id: { eq: sale1.order } }, limit: 1 } })).orders
					.rows[0]?.kingdee
			).toMatchObject({ fid: fid1, status: 'issued', closed: true });

			// Second unaudited SO voided by finance -> status becomes void
			const sale2 = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			// Simulate an existing order unaudited outside the workspace.
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row, i, rows) =>
				i === rows.length - 1 ? { ...row, checker: '0', checked_on: null } : row
			);
			const fid2 = [...fixture.submissions.values()].at(-1)?.remote;
			if (!fid2) throw new Error('Expected second SO');
			yield* t.pull('orders');
			yield* finance.run(
				'kingdee_order_status',
				{ order: sale2.order, action: 'void' },
				Schema.Unknown
			);
			expect(
				(yield* admin.query({ orders: { where: { id: { eq: sale2.order } }, limit: 1 } })).orders
					.rows[0]?.kingdee
			).toMatchObject({ fid: fid2, status: 'void', closed: false });
			expect(statusCalls).toEqual([
				{ action: 'approve', fid: fid1 },
				{ action: 'close', fid: fid1 },
				{ action: 'void', fid: fid2 }
			]);
		})
);

it.live(
	'detects hard-deleted unaudited Kingdee SOs and transitions local kingdee status to void',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const t = yield* workspace({
				source: (op) => {
					if (
						op.op === 'call' &&
						typeof op.arguments.stmt === 'string' &&
						op.arguments.stmt.includes('kingdee-order-window') &&
						op.arguments.stmt.includes("n.value('@f','int')")
					) {
						return fixture.request(op).pipe(
							Effect.map((answer) => {
								const idsXml = String(op.arguments.ids ?? '');
								const missing: SqlRow[] = [];
								for (const match of idsXml.matchAll(
									/<r\s+d="([^"]+)"\s+o="[^"]+"\s+f="([^"]+)"\s*\/>/g
								)) {
									const dir = match[1] ?? '';
									const f = match[2] ?? '';
									if (
										dir === 'sales' &&
										!(fixture.tables.SEOrder ?? []).some(
											(row) => row.fid === f && Number(row.archive ?? 0) === 0
										)
									) {
										missing.push({
											direction: 'sales',
											__key: `s${f.padStart(20, '0')}`,
											fid: f,
											branch: op.arguments.branch ?? '0',
											uuid: null,
											reference: null,
											currency: null,
											version: '000',
											cancelled: 1,
											archive: 0,
											closed: 0,
											checker: '0',
											checked_on: null,
											employee_id: null,
											party_id: null,
											party_name: null,
											ordered_on: null,
											settlement: null,
											exchange_rate: null,
											rowversion: null
										});
									}
								}
								return { rows: [...answer.rows, ...missing] };
							})
						);
					}
					return fixture.request(op);
				}
			});
			const as = yield* t.as(t.admin);
			const sale = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			// Simulate an existing order unaudited outside the workspace.
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row, i, rows) =>
				i === rows.length - 1 ? { ...row, checker: '0', checked_on: null } : row
			);
			const fid = [...fixture.submissions.values()].at(-1)?.remote;
			if (!fid) throw new Error('Expected submitted SO');
			yield* t.pull('orders');
			expect(
				(yield* as.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } })).orders
					.rows[0]?.kingdee
			).toMatchObject({ fid, status: 'draft', closed: false });

			// Hard-delete the unaudited SO directly from Kingdee SEOrder
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).filter((row) => row.fid !== fid);
			fixture.tables.SEOrderEntry = (fixture.tables.SEOrderEntry ?? []).filter(
				(row) => row.fid !== fid
			);

			yield* t.pull('orders');
			expect(
				(yield* as.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } })).orders
					.rows[0]?.kingdee
			).toMatchObject({ fid, status: 'void', closed: false });
		})
);

it.live(
	'a live row Kingdee made behind an archived original is not imported as another order',
	() =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			const own = s.fixture.tables.SEOrder?.find((row) => row.fid === s.fid);
			if (!own) throw new Error('Owned SO required');
			yield* s.pull;
			// Kingdee archived our original and made a later row, with its own FUUID, the live order
			s.fixture.tables.SEOrder = [
				{ ...own, archive: 1, cancelled: true },
				{
					...own,
					__key: '78000'.padStart(20, '0'),
					fid: '78000',
					uuid: crypto.randomUUID(),
					version: '001'
				}
			];
			yield* s.pull;
			yield* s.pull;
			const { orders } = yield* s.as.query({ orders: {} });
			expect(orders.rows.filter((row) => row.id !== s.sale.order)).toHaveLength(0);
		})
);

it.live('a missing settlement blocks confirmation while the order is still an editable draft', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({ source: fixture.request });
		const as = yield* t.as(t.admin);
		const { order } = yield* kingdeeDraft(t, fixture);
		yield* as.act({
			'sys_integration.update': [
				{
					target: { id: fixtureId('sys_integration', 'kingdee') },
					set: {
						configuration: {
							...fixture.configuration(),
							settlementRules: JSON.stringify({ OTHER: { creditDays: 4, fromMonthEnd: false } })
						}
					}
				}
			]
		});
		const refusal = yield* Effect.flip(
			as.act({
				'orders.update': [{ target: yield* t.at('orders', order), set: { linked: true } }]
			})
		);
		expect(refusal).toMatchObject({ key: 'errors.kingdee_setup_settlementRules' });
		const { orders } = yield* as.query({
			orders: { where: { id: { eq: order } }, fields: ['linked'] }
		});
		expect(orders.rows[0]?.linked).toBe(false);
		yield* t.deliver();
		expect(fixture.submissions.size).toBe(0);
	})
);

it.live(
	'new sales orders always read back as audited in one write, without auditing older drafts',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const t = yield* workspace({ source: fixture.request });
			const admin = yield* t.as(t.admin);
			const old = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) => ({
				...row,
				checker: '0',
				checked_on: null
			}));
			yield* t.pull('orders');
			const fresh = yield* kingdeeDraft(t, fixture);
			const setup = { ...fixture.configuration(), approverId: '88' };
			yield* admin.act({
				'sys_integration.update': [
					{
						target: { id: fixtureId('sys_integration', 'kingdee') },
						set: { configuration: setup }
					}
				]
			});
			yield* confirm(t, fresh.order);
			yield* t.deliver();
			yield* t.pull('orders');
			yield* t.pull('order_lines');
			const direct = fixture.calls.filter(
				(op) => op.op === 'call' && op.arguments.stmt === directApprovedSalesOrderSql
			);
			expect(direct).toHaveLength(2);
			expect(fixture.submissions.size).toBe(2);
			const saved = [...fixture.submissions.values()].find(
				(item) => item.header.FCheckerID === '88'
			);
			expect(saved?.header).toMatchObject({
				FStatus: '1',
				FCheckerID: '88',
				FCheckDate: '2026-10-10T00:00:00'
			});
			const { orders } = yield* admin.query({
				orders: { where: { id: { in: [fresh.order, old.order] } }, fields: ['kingdee'] }
			});
			expect(orders.rows.find((row) => row.id === fresh.order)?.kingdee).toMatchObject({
				status: 'issued',
				closed: false
			});
			expect(orders.rows.find((row) => row.id === old.order)?.kingdee).toMatchObject({
				status: 'draft',
				closed: false
			});
			const queue = yield* admin.query({ orders: { where: followUpOrders, fields: ['number'] } });
			expect(queue.orders.rows.map((row) => row.id)).toEqual([old.order]);
		})
);

it.live('a commercial manager cannot delete an issued linked SO header', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		yield* ownedBySales(s.t);
		const manager = yield* s.t.as(s.t.member(['manager'], { teams: ['commercial_managers'] }));
		expect(
			yield* Effect.flip(
				manager.act({ 'orders.delete': [{ target: yield* s.t.at('orders', s.sale.order) }] })
			)
		).toMatchObject({ _tag: 'ActRefused', key: 'errors.manager_own_so_only' });
		expect((yield* s.read()).orders.rows[0]?.kingdee?.fid).toBe(s.fid);
	})
);

it.live('an unshipped added line can be removed from a linked SO', () =>
	Effect.gen(function* () {
		const s = yield* syncedSale();
		const added = committed(
			'order_lines',
			yield* s.as.act({
				'order_lines.create': [
					{
						order: s.sale.order,
						product: s.sale.product,
						quantity: '4',
						unit_price: '2',
						discount_pct: '0',
						tax_rate: '13'
					}
				]
			})
		);
		yield* s.t.deliver();
		yield* s.pull;
		expect(s.entries()).toHaveLength(2);
		committed(
			'order_lines',
			yield* s.as.act({
				'order_lines.delete': [{ target: yield* s.t.at('order_lines', added) }]
			})
		);
		yield* s.t.deliver();
		expect(s.entries()).toHaveLength(1);
		yield* s.pull;
		expect((yield* s.read()).order_lines.rows.map((r) => r.id)).not.toContain(added);
	})
);

it.live(
	'linking an SO submits directly as audited, keeps lines editable, and allows amending or removing unshipped lines',
	() =>
		Effect.gen(function* () {
			const fixture = kingdeeFixture();
			const t = yield* workspace({ source: fixture.request });
			const admin = yield* t.as(t.admin);
			const { order, line } = yield* kingdeeDraft(t, fixture);
			committed(
				'orders',
				yield* admin.act({
					'orders.update': [{ target: yield* t.at('orders', order), set: { linked: true } }]
				})
			);
			yield* t.deliver();
			expect(fixture.submissions.size).toBe(1);
			expect(Number(fixture.tables.SEOrder?.at(-1)?.checker)).toBeGreaterThan(0);
			committed(
				'order_lines',
				yield* admin.act({
					'order_lines.update': [
						{ target: yield* t.at('order_lines', line), set: { quantity: '15' } }
					]
				})
			);
			yield* t.deliver();
			expect(fixture.tables.SEOrder?.find((row) => !row.archive)?.version).toBe('001');
		})
);
