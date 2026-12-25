import { randomUUID } from 'node:crypto';
import type { Id } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, it, layer } from '@effect/vitest';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { workspace, PROBE_NET60 } from './kit.js';
import {
	Ledger,
	kingdeeCatalogue,
	kingdeeFixture,
	kingdeePurchase,
	ledger
} from './kingdee-fixture.js';
import { fallbackOrderUuid } from '../src/integration/kingdee/order-identity.js';
import { sameDecimal } from './test-runtime.js';
import type { SqlRow } from '../src/integration/kingdee/polling.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

/** A confirmed PO and its Kingdee PO, with the reads that mirror it back. */
const syncedPurchase = Effect.fnUntraced(function* (legacyDraft = false) {
	const { t, fixture } = yield* Ledger;
	const as = yield* t.as(t.admin);
	const purchase = yield* kingdeePurchase(t, fixture);
	const known = new Set(fixture.submissions.keys());
	const bills = (table: 'POOrder' | 'SEOrder') => fixture.tables[table]?.length ?? 0;
	const before = { POOrder: bills('POOrder'), SEOrder: bills('SEOrder') };
	yield* t.deliver();
	const fid = [...fixture.submissions].find(([correlation]) => !known.has(correlation))?.[1].remote;
	if (!fid) throw new Error('The writer must create the PO');
	if (legacyDraft)
		fixture.tables.POOrder = (fixture.tables.POOrder ?? []).map((row) =>
			row.fid === fid ? { ...row, checker: '0', checked_on: null } : row
		);
	const pull = Effect.gen(function* () {
		yield* t.pull('orders');
		yield* t.pull('order_lines');
	});
	yield* pull;
	const read = () =>
		Effect.all(
			{
				orders: as.query.orders({ name: 'row', where: { id: { eq: purchase.order } }, limit: 1 }),
				order_lines: as.query.order_lines({ name: 'row', where: { order: { eq: purchase.order } } })
			},
			{ concurrency: 'unbounded' }
		);
	/** The bills Kingdee holds in `table` that it did not before this PO was confirmed. */
	const made = (table: 'POOrder' | 'SEOrder') => bills(table) - before[table];
	const entries = () => (fixture.tables.POOrderEntry ?? []).filter((row) => row.fid === fid);
	const setEntries = (rows: readonly SqlRow[]) => {
		fixture.tables.POOrderEntry = [
			...(fixture.tables.POOrderEntry ?? []).filter((row) => row.fid !== fid),
			...rows
		];
	};
	const setHeader = (change: SqlRow) => {
		fixture.tables.POOrder = (fixture.tables.POOrder ?? []).map((row) =>
			row.fid === fid ? { ...row, ...change } : row
		);
	};
	const setQuantity = (line: Id<'order_lines'>, quantity: string) =>
		Effect.gen(function* () {
			committed(
				yield* as.update.order_lines([
					{ target: yield* t.target('order_lines', line), set: { quantity } }
				])
			).of('order_lines');
		});
	return {
		t,
		as,
		fixture,
		purchase,
		pull,
		read,
		fid,
		made,
		entries,
		setEntries,
		setHeader,
		setQuantity
	};
});

// One workspace and one scripted Kingdee for these purchases: each test reads only its own PO
layer(ledger(), { excludeTestServices: true })('a purchase and its Kingdee PO', (it) => {
	it.effect(
		'a confirmed PO writes one audited Kingdee PO and reads its identity and lines back',
		() =>
			Effect.gen(function* () {
				const s = yield* syncedPurchase();
				expect(s.made('POOrder')).toBe(1);
				expect(s.made('SEOrder')).toBe(0);
				const submitted = [...s.fixture.submissions.values()].find((bill) => bill.remote === s.fid);
				expect(submitted?.header).toMatchObject({ FTranType: '71', FSupplyID: '201' });
				const { orders, order_lines } = yield* s.read();
				expect(orders.rows[0]?.kingdee).toMatchObject({ fid: s.fid, status: 'issued' });
				expect(order_lines.rows[0]).toMatchObject({ source_entry_id: '1' });
				expect(order_lines.rows[0]?.$sync?.kingdee?.status).toBe('ok');
				// a second pass sends nothing: what was read is what Kingdee holds
				expect((yield* s.t.deliver()).delivered).toBe(0);
			})
	);

	it.effect(
		'a PO entered in Kingdee, which gives it no UUID, arrives linked and stays in step both ways',
		() =>
			Effect.gen(function* () {
				const s = yield* syncedPurchase(true);
				const fid = '99000';
				const head = s.fixture.tables.POOrder?.find((row) => row.fid === s.fid);
				const [line] = s.entries();
				const submitted = [...s.fixture.submissions.values()].find((bill) => bill.remote === s.fid);
				if (!head || !line || !submitted) throw new Error('Fixture PO required');
				s.fixture.tables.POOrder?.push({
					...head,
					__key: fid.padStart(20, '0'),
					fid,
					uuid: '',
					reference: 'KINGDEE-PO'
				});
				s.fixture.tables.POOrderEntry?.push({
					...line,
					__key: '990001'.padStart(20, '0'),
					detail_id: '990001',
					fid
				});
				s.fixture.submissions.set(fallbackOrderUuid('purchasing', fid), {
					...submitted,
					remote: fid,
					hash: 'native-created'
				});
				// the first order read brings it in as a draft, the second confirms it
				yield* s.t.pull('orders');
				yield* s.pull;
				const read = s.as.query.orders({
					name: 'default',
					where: { kingdee: { contains: { reference: 'KINGDEE-PO' } } },
					limit: 2
				});
				const [order, ...others] = (yield* read).rows;
				expect(others).toEqual([]);
				expect(order).toMatchObject({
					direction: 'purchasing',
					linked: true,
					kingdee: { fid, status: 'draft' }
				});
				const own = order?.lines[0];
				if (!own) throw new Error('Imported line required');
				expect((yield* s.t.deliver()).delivered).toBe(0);
				yield* s.setQuantity(own.id, '12');
				yield* s.t.deliver();
				const entry = () => s.fixture.tables.POOrderEntry?.find((row) => row.fid === fid);
				expect(sameDecimal(String(entry()?.quantity), '12')).toBe(true);
				s.fixture.tables.POOrderEntry = (s.fixture.tables.POOrderEntry ?? []).map((row) =>
					row.fid === fid
						? {
								...row,
								quantity: '14',
								net_amount: '28',
								tax_amount: '3.64',
								gross_amount: '31.64'
							}
						: row
				);
				yield* s.pull;
				expect(sameDecimal((yield* read).rows[0]?.lines[0]?.quantity, '14')).toBe(true);
			})
	);

	it.effect('while Kingdee is down a confirmed PO waits as pending and lands once', () =>
		Effect.gen(function* () {
			const { t, fixture } = yield* Ledger;
			const as = yield* t.as(t.admin);
			const purchase = yield* kingdeePurchase(t, fixture);
			const bills = () => fixture.tables.POOrder?.length ?? 0;
			const before = bills();
			fixture.state.unreachable = 3;
			for (let attempt = 0; attempt < 3; attempt++) {
				yield* t.deliver();
				t.clock.advance('2min');
			}
			const status = () =>
				as.query
					.orders({ name: 'row', where: { id: { eq: purchase.order } }, limit: 1 })
					.pipe(Effect.map((orders) => orders.rows[0]?.$sync?.kingdee?.status));
			expect(yield* status()).toBe('pending');
			expect(bills()).toBe(before);
			yield* t.deliver();
			t.clock.advance('2min');
			yield* t.deliver();
			expect(bills()).toBe(before + 1);
			expect(yield* status()).toBe('ok');
		})
	);

	it.effect(
		'a PO whose create reply was lost, read before the retry, exists once with its lines bound',
		() =>
			Effect.gen(function* () {
				const { fixture } = yield* Ledger;
				const lost = fixture.state.lostReceipts;
				fixture.state.loseNextReceipt = true;
				const s = yield* syncedPurchase();
				expect(fixture.state.lostReceipts).toBe(lost + 1);
				s.t.clock.advance('2min');
				yield* s.t.deliver();
				yield* s.pull;
				expect(s.made('POOrder')).toBe(1);
				const { orders, order_lines } = yield* s.read();
				expect(orders.rows[0]?.$sync?.kingdee?.status).toBe('ok');
				expect(orders.rows[0]?.kingdee?.fid).toBe(s.fid);
				expect(order_lines.rows).toHaveLength(1);
				expect(order_lines.rows[0]?.source_entry_id).toBe('1');
			})
	);

	it.effect(
		'an unaudited PO takes local line changes in place, and an added line lands once through a lost reply',
		() =>
			Effect.gen(function* () {
				const s = yield* syncedPurchase(true);
				yield* s.setQuantity(s.purchase.line, '12');
				yield* s.t.deliver();
				expect(s.made('POOrder')).toBe(1);
				expect(s.entries().map((row) => sameDecimal(String(row.quantity), '12'))).toEqual([true]);
				const added = committed(
					yield* s.as.create.order_lines([
						{
							order: s.purchase.order,
							product: s.purchase.product,
							quantity: '4',
							unit_price: '2',
							discount_pct: '0',
							tax_rate: '13'
						}
					])
				).of('order_lines').id;
				s.fixture.state.loseNextReceipt = true;
				yield* s.t.deliver();
				expect(s.entries()).toHaveLength(2);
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

	it.effect('a Kingdee edit to an unaudited PO wins where nothing local is pending', () =>
		Effect.gen(function* () {
			const s = yield* syncedPurchase(true);
			s.setEntries(
				s.entries().map((row) => ({
					...row,
					quantity: '7',
					stock_qty: '2',
					mrp_closed: 0,
					net_amount: '14',
					tax_amount: '1.82',
					gross_amount: '15.82'
				}))
			);
			yield* s.pull;
			const { order_lines, orders } = yield* s.read();
			expect(orders.rows[0]?.open_line_count).toBe(1);
			expect(sameDecimal(order_lines.rows[0]?.remaining_quantity ?? '-1', '5')).toBe(true);
			expect(sameDecimal(order_lines.rows[0]?.quantity, '7')).toBe(true);
			expect(sameDecimal(order_lines.rows[0]?.total, '15.82')).toBe(true);
			s.setEntries(s.entries().map((row) => ({ ...row, stock_qty: '7' })));
			yield* s.pull;
			const complete = yield* s.read();
			expect(complete.orders.rows[0]?.open_line_count).toBe(0);
			expect(sameDecimal(complete.order_lines.rows[0]?.remaining_quantity ?? '-1', '0')).toBe(true);
			// the mirrored change is not sent back
			expect((yield* s.t.deliver()).delivered).toBe(0);
		})
	);

	it.effect('an audited PO amends into a new Kingdee version when a line changes', () =>
		Effect.gen(function* () {
			const s = yield* syncedPurchase(true);
			s.setHeader({ checker: '42', checked_on: '2026-10-11' });
			yield* s.pull;
			expect((yield* s.read()).orders.rows[0]?.kingdee?.status).toBe('issued');
			yield* s.setQuantity(s.purchase.line, '15');
			yield* s.t.deliver();
			expect(s.entries().map((row) => sameDecimal(String(row.quantity), '15'))).toEqual([true]);
			expect(
				s.fixture.tables.POOrder?.find((row) => row.fid === s.fid && !row.archive)?.version
			).toBe('001');
			expect((s.fixture.tables.ICOrderAlter ?? []).filter((row) => row.fid === s.fid)).toHaveLength(
				1
			);
			yield* s.pull;
			const { orders, order_lines } = yield* s.read();
			expect(orders.rows[0]?.kingdee?.version).toBe('001');
			expect(sameDecimal(order_lines.rows[0]?.quantity, '15')).toBe(true);
		})
	);

	it.effect('a PO closed or voided in Kingdee shows on the order and refuses further changes', () =>
		Effect.gen(function* () {
			const s = yield* syncedPurchase(true);
			s.setHeader({ closed: 1 });
			yield* s.pull;
			expect((yield* s.read()).orders.rows[0]?.kingdee).toMatchObject({ closed: true });
			expect(yield* Effect.flip(s.setQuantity(s.purchase.line, '15'))).toMatchObject({
				key: 'errors.kingdee_ended'
			});
			s.setHeader({ closed: 0, cancelled: true });
			yield* s.pull;
			expect((yield* s.read()).orders.rows[0]?.kingdee).toMatchObject({ status: 'void' });
		})
	);

	it.effect(
		'a commercial manager cannot delete a linked PO header, while unshipped lines can be removed',
		() =>
			Effect.gen(function* () {
				const s = yield* syncedPurchase();
				const manager = yield* s.t.as(s.t.member(['manager']));
				expect(
					yield* Effect.flip(
						manager.delete.orders([{ target: yield* s.t.target('orders', s.purchase.order) }])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.order_sealed' });
				s.setHeader({ checker: '42', checked_on: '2026-10-11' });
				yield* s.pull;
				committed(
					yield* manager.delete.order_lines([
						{ target: yield* s.t.target('order_lines', s.purchase.line) }
					])
				).of('order_lines');
			})
	);
});

it.live('a Kingdee PO edit racing ours makes ours read again and land on top of it', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		let race = false;
		const t = yield* workspace({
			source: (op) => {
				if (
					race &&
					op.op === 'call' &&
					String(op.arguments.stmt).includes('DELETE actual FROM dbo.POOrderEntry')
				) {
					race = false;
					// another Kingdee user saves the PO between our read and our write
					fixture.tables.POOrderEntry = (fixture.tables.POOrderEntry ?? []).map((row) => ({
						...row,
						quantity: '9',
						net_amount: '18'
					}));
				}
				return fixture.request(op);
			}
		});
		const as = yield* t.as(t.admin);
		const purchase = yield* kingdeePurchase(t, fixture);
		yield* t.deliver();
		fixture.tables.POOrder = (fixture.tables.POOrder ?? []).map((row) => ({
			...row,
			checker: '0',
			checked_on: null
		}));
		yield* t.pull('orders');
		yield* t.pull('order_lines');
		race = true;
		committed(
			yield* as.update.order_lines([
				{ target: yield* t.target('order_lines', purchase.line), set: { quantity: '12' } }
			])
		).of('order_lines');
		yield* t.deliver();
		expect(
			(yield* as.query.order_lines({ name: 'row', where: { id: { eq: purchase.line } } })).rows[0]
				?.$sync?.kingdee?.status
		).toBe('pending');
		t.clock.advance('2min');
		yield* t.deliver();
		expect(
			fixture.tables.POOrderEntry?.map((row) => sameDecimal(String(row.quantity), '12'))
		).toEqual([true]);
	})
);

/** The next read of Kingdee's order window drops, as a connection would mid-discovery. */
let interruptWindow = false;
// one workspace and one scripted Kingdee with a second supplier for these POs: each test reads only its own
const twoSuppliers = ledger({
	fixture: () =>
		kingdeeFixture(() => {
			const base = kingdeeCatalogue();
			const supplier = base['/parties']?.[1];
			if (supplier === null || typeof supplier !== 'object' || Array.isArray(supplier))
				throw new Error('Fixture supplier required');
			return {
				...base,
				'/parties': [
					...(base['/parties'] ?? []),
					{
						...supplier,
						external_code: '202',
						source_number: 'SUP-202',
						supplier_name: 'Second supplier'
					}
				]
			};
		}),
	source: (fixture) => (op) => {
		if (
			interruptWindow &&
			op.op === 'call' &&
			String(op.arguments.stmt).includes('kingdee-order-window')
		) {
			interruptWindow = false;
			return Effect.fail(
				new FacilityFailure({
					kind: 'upstream',
					message: 'Connection interrupted during source discovery'
				})
			);
		}
		return fixture.request(op);
	}
});
/** A PO a Kingdee user created, not submitted by any order here. */
const kingdeeCreatedPurchase = Effect.fnUntraced(function* (
	options: { readonly cancelled?: boolean } = {}
) {
	const { t, fixture } = yield* Ledger;
	const as = yield* t.as(t.admin);
	const bills = fixture.tables.POOrder?.length ?? 0;
	// our own PO first: the ledger's purchase documents are verified and its owner bound to employee 701
	yield* kingdeePurchase(t, fixture);
	const known = new Set(fixture.submissions.keys());
	yield* t.deliver();
	const own = [...fixture.submissions].find(([correlation]) => !known.has(correlation))?.[1].remote;
	if (!own) throw new Error('The writer must create the PO');
	// its own bill number and reference beside every other test's on this ledger
	const uuid = randomUUID(),
		fid = `9${own}`,
		reference = `PO-KINGDEE-${fid}`;
	fixture.tables.POOrder?.push({
		__key: fid.padStart(20, '0'),
		fid,
		branch: '0',
		uuid,
		reference,
		currency: 'CNY',
		version: '000',
		cancelled: options.cancelled ?? false,
		archive: 0,
		checker: '0',
		checked_on: null,
		closed: 0,
		employee_id: '701',
		department_id: '601',
		party_id: '201',
		party_name: 'Kingdee supplier',
		ordered_on: '2026-10-12',
		exchange_rate: '1',
		tax_inclusive: 0,
		settlement: 'PROBE-NET30',
		rowversion: '0x0000000000000001'
	});
	for (const entry of ['1', '2'])
		fixture.tables.POOrderEntry?.push({
			__key: `${fid}${entry}`.padStart(20, '0'),
			fid,
			detail_id: `${fid}${entry}`,
			entry_id: entry,
			item_id: '301',
			unit: 'kg',
			quantity: '3',
			unit_price: '2',
			unit_price_inclusive: '2.26',
			tax_rate: '13',
			net_amount: '6',
			tax_amount: '0.78',
			gross_amount: '6.78'
		});
	fixture.submissions.set(uuid, { remote: fid, hash: 'native-created', header: {}, lines: [] });
	// the first read brings it in as a draft, the second confirms it, then its lines arrive
	const pull = Effect.gen(function* () {
		yield* t.pull('orders');
		yield* t.pull('orders');
		yield* t.pull('order_lines');
	});
	const read = () =>
		as.query.orders({ name: 'default', where: { kingdee: { contains: { reference } } } });
	const setHeader = (change: SqlRow) => {
		fixture.tables.POOrder = (fixture.tables.POOrder ?? []).map((row) =>
			row.fid === fid ? { ...row, ...change } : row
		);
	};
	return {
		t,
		as,
		fixture,
		fid,
		uuid,
		reference,
		/** The POs Kingdee holds that it did not before this test. */
		made: () => (fixture.tables.POOrder?.length ?? 0) - bills,
		pull,
		read,
		setHeader,
		interrupt: () => {
			interruptWindow = true;
		}
	};
});

layer(twoSuppliers, { excludeTestServices: true })('a PO created in Kingdee', (it) => {
	it.effect(
		'a PO created in Kingdee arrives once, confirmed with its lines, and sends nothing back',
		() =>
			Effect.gen(function* () {
				const s = yield* kingdeeCreatedPurchase();
				yield* s.pull;
				const [order, ...others] = (yield* s.read()).rows;
				expect(others).toHaveLength(0);
				expect(order).toMatchObject({
					direction: 'purchasing',
					linked: true,
					ordered_on: '2026-10-12'
				});
				expect(order?.lines.map((line) => line.source_entry_id).sort()).toEqual(['1', '2']);
				yield* s.pull;
				expect((yield* s.read()).rows).toHaveLength(1);
				expect((yield* s.t.deliver()).delivered).toBe(0);
				// ours and the one a Kingdee user created, no other
				expect(s.made()).toBe(2);
			})
	);

	it.effect('Kingdee changes to a Kingdee-created PO’s lines and terms reach the order', () =>
		Effect.gen(function* () {
			const s = yield* kingdeeCreatedPurchase();
			yield* s.t.pull('parties');
			yield* s.pull;
			s.fixture.tables.POOrderEntry = (s.fixture.tables.POOrderEntry ?? []).map((row) =>
				row.fid === s.fid && row.entry_id === '2'
					? { ...row, quantity: '5', net_amount: '10', tax_amount: '1.3', gross_amount: '11.3' }
					: row
			);
			s.setHeader({ settlement: 'PROBE-NET60', ordered_on: '2026-10-13', party_id: '202' });
			yield* s.t.pull('orders');
			yield* s.t.pull('order_lines');
			const { orders, parties } = yield* Effect.all(
				{
					orders: s.as.query.orders({
						name: 'default',
						where: { kingdee: { contains: { reference: s.reference } } }
					}),
					parties: s.as.query.parties({
						name: 'default',
						where: { external_code: { eq: '202' } },
						limit: 1
					})
				},
				{ concurrency: 'unbounded' }
			);
			const order = orders.rows[0];
			expect(order).toMatchObject({
				payment_terms: { id: PROBE_NET60 },
				ordered_on: '2026-10-13',
				party: { id: parties.rows[0]?.id },
				party_name: 'Second supplier'
			});
			const line = order?.lines.find((row) => row.source_entry_id === '2');
			expect(sameDecimal(line?.quantity, '5')).toBe(true);
			expect(sameDecimal(line?.total, '11.3')).toBe(true);
			expect((yield* s.t.deliver()).delivered).toBe(0);
		})
	);

	it.effect('a local change to an unaudited Kingdee-created PO lands on that PO', () =>
		Effect.gen(function* () {
			const s = yield* kingdeeCreatedPurchase();
			yield* s.pull;
			const line = (yield* s.read()).rows[0]?.lines.find((row) => row.source_entry_id === '1');
			if (!line) throw new Error('Imported line required');
			committed(
				yield* s.as.update.order_lines([
					{ target: yield* s.t.target('order_lines', line.id), set: { quantity: '6' } }
				])
			).of('order_lines');
			yield* s.t.deliver();
			const entries = (s.fixture.tables.POOrderEntry ?? []).filter((row) => row.fid === s.fid);
			expect(
				entries
					.map((row) => [row.entry_id, Number(row.quantity)])
					.sort(([a], [b]) => String(a).localeCompare(String(b)))
			).toEqual([
				['1', 6],
				['2', 3]
			]);
			expect(s.fixture.tables.POOrder?.filter((row) => row.uuid === s.uuid)).toHaveLength(1);
		})
	);

	it.effect("the supplier's own number for a PO travels both ways", () =>
		Effect.gen(function* () {
			const s = yield* kingdeeCreatedPurchase();
			s.setHeader({ party_order_no: 'SUP-1' });
			yield* s.pull;
			const order = (yield* s.read()).rows[0];
			expect(order?.party_order_no).toBe('SUP-1');
			if (!order) throw new Error('Imported PO required');
			for (const party_order_no of ['SUP-2', null]) {
				committed(
					yield* s.as.update.orders([
						{ target: yield* s.t.target('orders', order.id), set: { party_order_no } }
					])
				).of('orders');
				yield* s.t.deliver();
				// Kingdee holds none as an empty text, where an SO holds a dash
				expect(s.fixture.tables.POOrder?.find((row) => row.fid === s.fid)?.party_order_no).toBe(
					party_order_no ?? ''
				);
			}
		})
	);

	it.effect('a PO voided before it is first seen arrives void', () =>
		Effect.gen(function* () {
			const s = yield* kingdeeCreatedPurchase({ cancelled: true });
			yield* s.pull;
			yield* s.pull;
			expect((yield* s.read()).rows.map((order) => [order.kingdee?.status, order.active])).toEqual([
				['void', false]
			]);
		})
	);

	it.effect(
		'an import interrupted mid-read commits nothing, and the next read imports one complete PO',
		() =>
			Effect.gen(function* () {
				const s = yield* kingdeeCreatedPurchase();
				s.interrupt();
				expect((yield* Effect.exit(s.t.pull('orders')))._tag).toBe('Failure');
				expect((yield* s.read()).rows).toHaveLength(0);
				yield* s.pull;
				yield* s.pull;
				const orders = (yield* s.read()).rows;
				expect(orders.map((order) => order.lines.length)).toEqual([2]);
			})
	);

	it.effect('a PO completed before it is first seen arrives closed, however old it is', () =>
		Effect.gen(function* () {
			const s = yield* kingdeeCreatedPurchase();
			s.setHeader({ closed: 1, checker: '42', checked_on: '2019-03-02', ordered_on: '2019-03-01' });
			yield* s.pull;
			yield* s.pull;
			expect(
				(yield* s.read()).rows.map((order) => [order.linked, order.kingdee?.closed, order.active])
			).toEqual([[true, true, false]]);
		})
	);
});
