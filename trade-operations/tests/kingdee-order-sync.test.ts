import type { Id } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import { PlainDate } from '../src/integration/kingdee/polling.js';
import { PROBE_NET30, PROBE_NET60 } from './kit.js';
import {
	Ledger,
	kingdeeDraft,
	kingdeeQuantity,
	kingdeeSale,
	ledger,
	refusal,
	setQuantity,
	syncedSale,
	type SyncedSale
} from './kingdee-fixture.js';
import { sameDecimal } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

// One workspace and one scripted Kingdee for the file: each test makes its own sale and reads only its own SO
layer(ledger(), { excludeTestServices: true })('a sale and its Kingdee SO', (it) => {
	const quantity = (rows: readonly { readonly quantity: string }[], index = 0) =>
		rows[index]?.quantity;
	const liveOrders = (s: SyncedSale) =>
		(s.fixture.tables.SEOrder ?? []).filter((row) => !row.archive);
	/** The order's batches by date, each with the Kingdee entries of its lines and where its own write stands. */
	const batches = Effect.fnUntraced(function* (s: SyncedSale) {
		const { order_groups } = yield* s.as.query({
			order_groups: {
				where: { order: { eq: s.sale.order } },
				lines: { fields: ['source_entry_id'] },
				order_by: { estimated_delivery_date: 'asc' }
			}
		});
		return order_groups.rows.map((row) => ({
			id: row.id,
			on: String(row.estimated_delivery_date),
			entries: row.lines.map((line) => line.source_entry_id),
			status: row.$sync?.kingdee?.status
		}));
	});
	const moveBatch = Effect.fnUntraced(function* (
		s: SyncedSale,
		id: Id<'order_groups'> | undefined,
		on: string
	) {
		if (id === undefined) throw new Error('Expected a batch');
		committed(
			yield* s.as.act({
				'order_groups.update': [
					{
						target: yield* s.t.target('order_groups', id),
						set: { estimated_delivery_date: PlainDate(on) }
					}
				]
			})
		).of('order_groups');
	});
	/** The delivery date Kingdee holds on each entry of the SO. */
	const kingdeeDates = (s: SyncedSale) =>
		Object.fromEntries(s.entries().map((row) => [String(row.entry_id), row.delivery_on]));
	/** Kingdee refuses the next amendment, as the trigger of an audited SO with deliveries does. */
	const refuseNext = (s: SyncedSale) => {
		s.fixture.state.beforeAmendment = () => {
			throw refusal(
				'[locked] Kingdee cannot change party or currency after deliveries or invoices exist'
			);
		};
	};
	/** The sale with a second line, each in the batch of its own Kingdee date. */
	const twoBatches = Effect.fnUntraced(function* (first: string, second: string) {
		const s = yield* syncedSale();
		const [entry] = s.entries();
		if (!entry) throw new Error('SO entry required');
		const detail = String(Number(entry.detail_id) + 500);
		s.setEntries([
			{ ...entry, delivery_on: first },
			{
				...entry,
				__key: detail.padStart(20, '0'),
				detail_id: detail,
				entry_id: '2',
				delivery_on: second
			}
		]);
		yield* s.pull;
		// the lines leave the order's first batch; it goes with the next read
		yield* s.pull;
		return s;
	});

	it.effect(
		'a confirmed order writes its SO and reads its Kingdee state and line entries back',
		() =>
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

	it.effect('a Kingdee change to the SO lines updates, adds and removes the order lines', () =>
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

	it.effect('a local edit leaves what Kingdee changed on the order meanwhile', () =>
		Effect.gen(function* () {
			const { t, as, sale, fixture, fid, pull, read, entries, setEntries } = yield* syncedSale();
			committed(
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
			).of('order_lines');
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
				yield* as.act({
					'order_lines.update': [
						{ target: yield* t.target('order_lines', sale.line), set: { quantity: '12' } }
					]
				})
			).of('order_lines');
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
				yield* as.act({
					'order_lines.delete': [{ target: yield* t.target('order_lines', gone.id) }]
				})
			).of('order_lines');
			yield* t.deliver();
			expect(entries()).toHaveLength(2);
			expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.version).toBe('003');
		})
	);

	it.effect('a local line change amends the SO, and the next read keeps it', () =>
		Effect.gen(function* () {
			const { t, as, sale, fixture, fid, pull, read, entries, alters } = yield* syncedSale();
			committed(
				yield* as.act({
					'order_lines.update': [
						{ target: yield* t.target('order_lines', sale.line), set: { quantity: '15' } }
					]
				})
			).of('order_lines');
			// a read before the write lands leaves the unsent change in place
			yield* pull;
			expect(sameDecimal((yield* read()).order_lines.rows[0]?.quantity, '15')).toBe(true);
			yield* t.deliver();
			expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.version).toBe('001');
			expect(alters()).toHaveLength(1);
			expect(entries().map((row) => row.entry_id)).toEqual(['1']);
			expect(sameDecimal(String(entries()[0]?.quantity), '15')).toBe(true);
			yield* pull;
			const { orders, order_lines } = yield* read();
			expect(orders.rows[0]?.kingdee).toMatchObject({ fid, version: '001' });
			expect(order_lines.rows).toMatchObject([{ id: sale.line, source_entry_id: '1' }]);
			expect(sameDecimal(order_lines.rows[0]?.quantity, '15')).toBe(true);
		})
	);

	it.effect('packaging and order numbers sync both ways, with no new version', () =>
		Effect.gen(function* () {
			const { t, as, sale, fixture, fid, pull, read, entries, setEntries, alters } =
				yield* syncedSale();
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
					yield* as.act({
						'order_lines.update': [{ target: yield* t.target('order_lines', sale.line), set }]
					})
				).of('order_lines');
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
			expect(alters()).toHaveLength(0);
			yield* pull;
			// another field's edit here leaves what Kingdee noted meanwhile
			note('2720', 'PO-3');
			yield* edit({ quantity: '15' });
			expect(noted()).toEqual([['2720', 'PO-3']]);
			// a line added here takes its own
			committed(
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
			).of('order_lines');
			yield* t.deliver();
			expect(noted()).toEqual([
				['2720', 'PO-3'],
				['2722', 'PO-4']
			]);
			// so does the customer's own number for the order, and its removal
			const numbered = (party_order_no: string | null) => {
				fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
					row.fid === fid ? { ...row, party_order_no } : row
				);
			};
			numbered('CUST-1');
			yield* pull;
			expect((yield* read()).orders.rows[0]?.party_order_no).toBe('CUST-1');
			numbered(null);
			yield* pull;
			expect((yield* read()).orders.rows[0]?.party_order_no).toBeNull();
			for (const party_order_no of ['CUST-2', null]) {
				committed(
					yield* as.act({
						'orders.update': [
							{ target: yield* t.target('orders', sale.order), set: { party_order_no } }
						]
					})
				).of('orders');
				yield* t.deliver();
				expect(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.party_order_no).toBe(
					party_order_no ?? '-'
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
							{
								target: yield* t.target('order_lines', sale.line),
								set: { purchase_order_no: 'PO-5' }
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused' });
		})
	);

	it.effect(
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
					expect(s.alters()).toHaveLength(1);
				}
			})
	);

	it.effect('a Kingdee edit to a line with no local change wins locally', () =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			kingdeeQuantity(s, '12');
			yield* s.pull;
			expect(sameDecimal(quantity((yield* s.read()).order_lines.rows), '12')).toBe(true);
			expect((yield* s.t.deliver()).delivered).toBe(0);
			expect(s.alters()).toHaveLength(0);
		})
	);

	it.effect(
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
				expect(s.alters()).toHaveLength(1);
				const { orders, order_lines } = yield* s.read();
				expect(orders.rows[0]?.kingdee?.version).toBe('001');
				expect(order_lines.rows[0]?.revision).toBe(before?.revision);
			})
	);

	it.effect('an audited SO created by confirm reads its Kingdee identity back', () =>
		Effect.gen(function* () {
			const { t, fixture } = yield* Ledger;
			const as = yield* t.as(t.admin);
			const sale = yield* kingdeeSale(t, fixture);
			yield* t.deliver();
			yield* t.pull('orders');
			const order = (yield* as.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } }))
				.orders.rows[0];
			expect(order?.kingdee).toMatchObject({ status: 'issued', version: '000' });
		})
	);

	it.effect(
		'a multi-line amendment that aborts in Kingdee leaves both sides whole and converges on retry',
		() =>
			Effect.gen(function* () {
				const s = yield* syncedSale();
				const added = committed(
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
				).of('order_lines').id;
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
				expect(s.alters().map((row) => row.version)).toEqual(['001']);
				const { order_lines } = yield* s.read();
				expect(order_lines.rows.find((row) => row.id === added)?.source_entry_id).toBe('2');
				expect(order_lines.rows.map((row) => row.$sync?.kingdee?.status)).toEqual(['ok', 'ok']);
			})
	);

	it.effect(
		'a Kingdee amendment racing ours makes ours read again and land on the new version',
		() =>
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

	it.effect('an amendment whose receipt was lost is not applied twice', () =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			yield* setQuantity(s.t, s.sale.line, '15');
			const lost = s.fixture.state.lostReceipts;
			s.fixture.state.loseNextReceipt = true;
			yield* s.t.deliver();
			expect(s.fixture.state.lostReceipts).toBe(lost + 1);
			s.t.clock.advance('2min');
			yield* s.t.deliver();
			expect(s.alters()).toHaveLength(1);
			expect(liveOrders(s).find((row) => row.fid === s.fid)?.version).toBe('001');
		})
	);

	it.effect(
		'while Kingdee is down writes wait as pending on the order and recover without duplicates',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const as = yield* t.as(t.admin);
				const sale = yield* kingdeeSale(t, fixture);
				const bills = () => fixture.tables.SEOrder?.length ?? 0;
				const before = bills();
				fixture.state.unreachable = 3;
				for (let attempt = 0; attempt < 3; attempt++) {
					yield* t.deliver();
					t.clock.advance('2min');
				}
				const order = (yield* as.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } }))
					.orders.rows[0];
				expect(order?.$sync?.kingdee).toMatchObject({ status: 'pending' });
				expect(bills()).toBe(before);
				yield* t.deliver();
				expect(bills()).toBe(before + 1);
				t.clock.advance('2min');
				yield* t.deliver();
				expect(bills()).toBe(before + 1);
				const done = (yield* as.query({ orders: { where: { id: { eq: sale.order } }, limit: 1 } }))
					.orders.rows[0];
				expect(done?.$sync?.kingdee?.status).toBe('ok');
			})
	);

	it.effect(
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
					expect(orders.rows[0]).toMatchObject({
						open_line_count: count,
						unreported_line_count: 0
					});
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

	it.effect(
		'Kingdee stock postings and order closure never manufacture a delivery or invoice',
		() =>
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

	it.effect('a line Kingdee has shipped from keeps at least that quantity, and stays', () =>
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
								target: yield* s.t.target('orders', s.sale.order),
								set: { lines: { delete: [yield* s.t.target('order_lines', s.sale.line)] } }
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

	it.effect('a voided or closed SO shows on the order', () =>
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

	it.effect('a line edit sends no header; a full read then takes the one Kingdee changed', () =>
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

	it.effect('a note on a line leaves the quantity Kingdee gave it meanwhile', () =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			kingdeeQuantity(s, '12');
			committed(
				yield* s.as.act({
					'order_lines.update': [
						{
							target: yield* s.t.target('order_lines', s.sale.line),
							set: { purchase_order_no: 'PO-9' }
						}
					]
				})
			).of('order_lines');
			yield* s.t.deliver();
			expect(s.entries()).toMatchObject([{ quantity: '12.0000000000', purchase_order_no: 'PO-9' }]);
			yield* s.pull;
			expect(sameDecimal(quantity((yield* s.read()).order_lines.rows), '12')).toBe(true);
		})
	);

	it.effect(
		'a header change on a Kingdee-bound confirmed order amends Kingdee into a new version',
		() =>
			Effect.gen(function* () {
				const s = yield* syncedSale();
				committed(
					yield* s.as.act({
						'orders.update': [
							{
								target: yield* s.t.target('orders', s.sale.order),
								set: { payment_terms: PROBE_NET60 }
							}
						]
					})
				).of('orders');
				expect((yield* s.read()).orders.rows[0]?.payment_terms).toBe(PROBE_NET60);
				expect((yield* s.t.deliver()).delivered).toBeGreaterThan(0);
				expect(
					s.fixture.tables.SEOrder?.find((row) => row.fid === s.fid && !row.archive)
				).toMatchObject({ version: '001', settlement: 'PROBE-NET60' });
				expect(s.alters()).toHaveLength(1);
				yield* s.pull;
				expect((yield* s.read()).orders.rows[0]).toMatchObject({
					payment_terms: PROBE_NET60,
					kingdee: { version: '001' }
				});
			})
	);

	it.effect(
		'a line change Kingdee refuses for good returns to the SO terms, and a refused new line leaves',
		() =>
			Effect.gen(function* () {
				const s = yield* syncedSale();
				s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).map((row) =>
					row.fid === s.fid ? { ...row, closed: 1 } : row
				);
				yield* setQuantity(s.t, s.sale.line, '15');
				committed(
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
				).of('order_lines');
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
				expect(s.alters()).toHaveLength(0);
			})
	);

	it.effect(
		"a header change Kingdee refuses on an audited SO returns to the SO's terms, and no later save calls it sent",
		() =>
			Effect.gen(function* () {
				const s = yield* syncedSale();
				committed(
					yield* s.as.act({
						'orders.update': [
							{
								target: yield* s.t.target('orders', s.sale.order),
								set: { payment_terms: PROBE_NET60 }
							}
						]
					})
				).of('orders');
				refuseNext(s);
				yield* s.t.deliver();
				// the person reads why, without the code the raise carries
				const [refused] = (yield* s.read()).orders.rows;
				expect(refused?.$sync?.kingdee).toEqual({
					status: 'failed',
					message: `${refused?.number}: Kingdee cannot change party or currency after deliveries or invoices exist`
				});
				// Kingdee's header never moved
				yield* s.pull;
				expect((yield* s.read()).orders.rows[0]?.payment_terms).toBe(PROBE_NET30);
				yield* setQuantity(s.t, s.sale.line, '12');
				yield* s.t.deliver();
				yield* s.pull;
				expect((yield* s.read()).orders.rows[0]).toMatchObject({
					payment_terms: PROBE_NET30,
					$sync: { kingdee: { status: 'ok' } }
				});
				expect(liveOrders(s).find((row) => row.fid === s.fid)).toMatchObject({
					settlement: 'PROBE-NET30',
					version: '001'
				});
			})
	);

	it.effect(
		'a batch date edited here outlasts a read of the order, reaches Kingdee, and the next read finds the batch',
		() =>
			Effect.gen(function* () {
				const s = yield* syncedSale();
				const [batch] = yield* batches(s);
				yield* moveBatch(s, batch?.id, '2026-11-10');
				// a clerk saves the order in Kingdee before our date goes out
				kingdeeQuantity(s, '12');
				yield* s.pull;
				expect(yield* batches(s)).toEqual([
					{ id: batch?.id, on: '2026-11-10', entries: ['1'], status: 'pending' }
				]);
				yield* s.t.deliver();
				expect(kingdeeDates(s)).toEqual({ '1': '2026-11-10' });
				yield* s.pull;
				yield* s.pull;
				expect(yield* batches(s)).toEqual([
					{ id: batch?.id, on: '2026-11-10', entries: ['1'], status: 'ok' }
				]);
				expect(sameDecimal(quantity((yield* s.read()).order_lines.rows), '12')).toBe(true);
				expect(sameDecimal(String(s.entries()[0]?.quantity), '12')).toBe(true);
			})
	);

	it.effect("a batch date Kingdee refuses goes back to the SO's own", () =>
		Effect.gen(function* () {
			const s = yield* twoBatches('2026-11-10', '2026-11-17');
			const before = yield* batches(s);
			yield* moveBatch(s, before[0]?.id, '2026-12-01');
			refuseNext(s);
			yield* s.t.deliver();
			expect((yield* batches(s)).map(({ on, status }) => [on, status])).toContainEqual([
				'2026-12-01',
				'failed'
			]);
			yield* s.pull;
			expect((yield* batches(s)).map(({ id, on, entries }) => ({ id, on, entries }))).toEqual(
				before.map(({ id, on, entries }) => ({ id, on, entries }))
			);
			yield* s.t.deliver();
			yield* s.pull;
			expect((yield* batches(s))[0]?.status).toBe('ok');
			expect(kingdeeDates(s)).toEqual({ '1': '2026-11-10', '2': '2026-11-17' });
			expect(s.alters()).toHaveLength(0);
		})
	);

	it.effect(
		'batches moved onto the dates others left stay themselves, here and when Kingdee moves one back',
		() =>
			Effect.gen(function* () {
				const s = yield* twoBatches('2026-11-10', '2026-11-17');
				const [first, second] = yield* batches(s);
				yield* moveBatch(s, second?.id, '2026-11-24');
				yield* moveBatch(s, first?.id, '2026-11-17');
				yield* s.t.deliver();
				expect(kingdeeDates(s)).toEqual({ '1': '2026-11-17', '2': '2026-11-24' });
				expect(s.alters()).toHaveLength(1);
				yield* s.pull;
				yield* s.pull;
				expect(yield* batches(s)).toEqual([
					{ id: first?.id, on: '2026-11-17', entries: ['1'], status: 'ok' },
					{ id: second?.id, on: '2026-11-24', entries: ['2'], status: 'ok' }
				]);
				s.setEntries(
					s
						.entries()
						.map((row) => (row.entry_id === '1' ? { ...row, delivery_on: '2026-11-10' } : row))
				);
				yield* s.pull;
				yield* s.pull;
				expect((yield* batches(s)).map(({ on, entries }) => [on, entries])).toEqual([
					['2026-11-10', ['1']],
					['2026-11-24', ['2']]
				]);
			})
	);

	it.effect('one save of terms, a quantity and a delivery date makes one Kingdee version', () =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			committed(
				yield* s.as.act({
					'orders.update': [
						{
							target: yield* s.t.target('orders', s.sale.order),
							set: {
								payment_terms: PROBE_NET60,
								estimated_delivery_date: PlainDate('2026-12-01'),
								lines: {
									update: [
										{
											target: yield* s.t.target('order_lines', s.sale.line),
											set: { quantity: '6' }
										}
									]
								}
							}
						}
					]
				})
			).of('orders');
			yield* s.t.deliver();
			expect(s.alters()).toHaveLength(1);
			expect(liveOrders(s).find((row) => row.fid === s.fid)).toMatchObject({
				settlement: 'PROBE-NET60',
				version: '001'
			});
			expect(kingdeeDates(s)).toEqual({ '1': '2026-12-01' });
			expect(sameDecimal(String(s.entries()[0]?.quantity), '6')).toBe(true);
			yield* s.pull;
			yield* s.t.deliver();
			expect(s.alters()).toHaveLength(1);
			const { orders, order_lines } = yield* s.read();
			expect(orders.rows[0]?.$sync?.kingdee?.status).toBe('ok');
			expect(order_lines.rows[0]?.$sync?.kingdee?.status).toBe('ok');
			expect((yield* batches(s)).map(({ on, status }) => [on, status])).toEqual([
				['2026-12-01', 'ok']
			]);
		})
	);

	it.effect('an SO deleted in Kingdee is never recreated by a later change', () =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			s.fixture.tables.SEOrder = (s.fixture.tables.SEOrder ?? []).filter(
				(row) => row.fid !== s.fid
			);
			s.setEntries([]);
			const left = s.fixture.tables.SEOrder.length;
			yield* s.pull;
			// Kingdee's deletes are soft; a row removed outright leaves the order as last read
			expect((yield* s.read()).orders.rows[0]).toMatchObject({
				linked: true,
				kingdee: { fid: s.fid }
			});
			yield* setQuantity(s.t, s.sale.line, '15');
			yield* s.t.deliver();
			expect(s.fixture.tables.SEOrder).toHaveLength(left);
			expect((yield* s.read()).order_lines.rows[0]?.$sync?.kingdee?.status).toBe('failed');
		})
	);

	it.effect(
		'an idle read asks Kingdee only for its rowversion ceiling and skips empty windows',
		() =>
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

	it.effect(
		'a line added locally whose amendment reply was lost is not duplicated by a read in between',
		() =>
			Effect.gen(function* () {
				const s = yield* syncedSale();
				const added = committed(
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
				).of('order_lines').id;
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

	it.effect(
		'an unaudited SO takes a local line change in place, with no version or change log',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const as = yield* t.as(t.admin);
				const sale = yield* kingdeeSale(t, fixture);
				yield* t.deliver();
				const fid = fixture.tables.SEOrder?.at(-1)?.fid;
				// Simulate an existing order unaudited outside the workspace.
				fixture.tables.SEOrder = (fixture.tables.SEOrder ?? []).map((row) =>
					row.fid === fid ? { ...row, checker: '0', checked_on: null } : row
				);
				const bills = fixture.tables.SEOrder.length;
				yield* t.pull('orders');
				yield* t.pull('order_lines');
				yield* setQuantity(t, sale.line, '15');
				yield* t.deliver();
				// changed in place: no other live SO, no archived version
				expect(fixture.tables.SEOrder).toHaveLength(bills);
				expect(fixture.tables.SEOrder.find((row) => row.fid === fid)).toMatchObject({
					version: '000',
					checker: '0'
				});
				expect((fixture.tables.ICOrderAlter ?? []).filter((row) => row.fid === fid)).toHaveLength(
					0
				);
				const entries = (fixture.tables.SEOrderEntry ?? []).filter((row) => row.fid === fid);
				expect(entries.map((row) => [row.entry_id, Number(row.quantity)])).toEqual([['1', 15]]);
				const line = (yield* as.query({ order_lines: { where: { id: { eq: sale.line } } } }))
					.order_lines.rows[0];
				expect(line?.$sync?.kingdee?.status).toBe('ok');
			})
	);

	it.effect('an unshipped added line can be removed from a linked SO', () =>
		Effect.gen(function* () {
			const s = yield* syncedSale();
			const added = committed(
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
			).of('order_lines').id;
			yield* s.t.deliver();
			yield* s.pull;
			expect(s.entries()).toHaveLength(2);
			committed(
				yield* s.as.act({
					'order_lines.delete': [{ target: yield* s.t.target('order_lines', added) }]
				})
			).of('order_lines');
			yield* s.t.deliver();
			expect(s.entries()).toHaveLength(1);
			yield* s.pull;
			expect((yield* s.read()).order_lines.rows.map((r) => r.id)).not.toContain(added);
		})
	);

	it.effect(
		'linking an SO submits directly as audited, keeps lines editable, and allows amending or removing unshipped lines',
		() =>
			Effect.gen(function* () {
				const { t, fixture } = yield* Ledger;
				const admin = yield* t.as(t.admin);
				const { order, line } = yield* kingdeeDraft(t, fixture);
				const known = new Set(fixture.submissions.keys());
				committed(
					yield* admin.act({
						'orders.update': [{ target: yield* t.target('orders', order), set: { linked: true } }]
					})
				).of('orders');
				yield* t.deliver();
				const made = [...fixture.submissions].filter(([correlation]) => !known.has(correlation));
				expect(made).toHaveLength(1);
				const fid = made[0]?.[1].remote;
				expect(
					Number(fixture.tables.SEOrder?.find((row) => row.fid === fid)?.checker)
				).toBeGreaterThan(0);
				committed(
					yield* admin.act({
						'order_lines.update': [
							{ target: yield* t.target('order_lines', line), set: { quantity: '15' } }
						]
					})
				).of('order_lines');
				yield* t.deliver();
				expect(
					fixture.tables.SEOrder?.find((row) => row.fid === fid && !row.archive)?.version
				).toBe('001');
			})
	);
});
