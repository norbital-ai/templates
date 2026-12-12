import { Effect } from 'effect';
import { expect, it } from '@effect/vitest';
import { workspace } from './kit.js';
import { kingdeeFixture, kingdeePurchase, kingdeeSale } from './kingdee-fixture.js';
import {
	directApprovedPurchaseOrderSql,
	directApprovedSalesOrderSql
} from '../src/integration/kingdee/submission.js';

// Lose the actual adapter response, after the fake ledger has persisted the bill.
// The outbox, retry clock, readers, correlation keys and merge are the workspace's.
for (const direction of ['sales', 'purchasing'] as const) {
	const sales = direction === 'sales';
	const table = sales ? 'SEOrder' : 'POOrder';
	const sql = sales ? directApprovedSalesOrderSql : directApprovedPurchaseOrderSql;
	for (const fault of [
		'before send',
		'after commit',
		'after commit with intervening read',
		'two lost replies'
	] as const) {
		it.live(`${direction} create with direct approval recovers exactly once after ${fault}`, () =>
			Effect.gen(function* () {
				const base = kingdeeFixture();
				const fixture = {
					...base,
					configuration: (purchasing = false) => ({
						...base.configuration(purchasing),
						directApproveOrders: sales,
						directApprovePurchaseOrders: !sales,
						approverId: '88'
					})
				};
				const t = yield* workspace({ source: fixture.request });
				const as = yield* t.as(t.admin);
				const order = sales ? yield* kingdeeSale(t, fixture) : yield* kingdeePurchase(t, fixture);
				const pull = Effect.gen(function* () {
					yield* t.pull('orders');
					yield* t.pull('order_lines');
				});
				const send = () =>
					fixture.calls.flatMap((op) =>
						op.op === 'call' && op.arguments.stmt === sql ? [op.arguments] : []
					);
				if (fault === 'before send') fixture.state.unreachable = 1;
				else fixture.state.loseNextReceipt = true;
				yield* t.deliver();
				expect(fixture.submissions.size).toBe(fault === 'before send' ? 0 : 1);
				expect(fixture.state.lostReceipts).toBe(fault === 'before send' ? 0 : 1);
				const first = fixture.tables[table]?.[0]?.fid;
				if (fault === 'after commit with intervening read') yield* pull;
				if (fault === 'two lost replies') {
					fixture.state.loseNextReceipt = true;
					t.clock.advance('2min');
					yield* t.deliver();
					expect(fixture.state.lostReceipts).toBe(2);
					expect(fixture.tables[table]).toHaveLength(1);
				}
				t.clock.advance('10min');
				yield* t.deliver();
				yield* pull;
				expect(fixture.submissions.size).toBe(1);
				expect(fixture.tables[table]).toHaveLength(1);
				expect(fixture.tables[table + 'Entry']).toHaveLength(1);
				const saved = fixture.tables[table]?.[0];
				expect(saved?.checker).toBe('88');
				expect(saved?.checked_on).toBeTruthy();
				if (first !== undefined) expect(saved?.fid).toBe(first);
				const writes = send();
				expect(writes.length).toBeGreaterThanOrEqual(
					fault === 'two lost replies' ? 3 : fault === 'after commit' ? 2 : 1
				);
				expect(new Set(writes.map((w) => w.correlation)).size).toBe(1);
				expect(new Set(writes.map((w) => w.fingerprint)).size).toBe(1);
				expect([...fixture.submissions.values()][0]?.header).toMatchObject({
					FStatus: '1',
					FCheckerID: '88'
				});
				const { orders, order_lines } = yield* as.query({
					orders: { where: { id: { eq: order.order } } },
					order_lines: { where: { order: { eq: order.order } } }
				});
				expect(orders.rows[0]?.kingdee).toMatchObject({
					fid: saved?.fid,
					status: 'issued',
					closed: false
				});
				expect(orders.rows[0]?.$sync?.kingdee?.status).toBe('ok');
				expect(order_lines.rows).toHaveLength(1);
				expect(order_lines.rows[0]?.source_entry_id).toBe('1');
				expect((yield* t.deliver()).delivered).toBe(0);
			})
		);
	}
}

it.live('a preexisting sales-only approval setting leaves new purchase orders unaudited', () =>
	Effect.gen(function* () {
		const base = kingdeeFixture();
		const fixture = {
			...base,
			configuration: (purchasing = false) => ({
				...base.configuration(purchasing),
				directApproveOrders: true,
				approverId: '88'
			})
		};
		const t = yield* workspace({ source: fixture.request });
		yield* kingdeePurchase(t, fixture);
		yield* t.deliver();
		expect(fixture.tables.POOrder).toHaveLength(1);
		expect(fixture.tables.POOrder?.[0]?.checker).toBe('0');
		expect(fixture.tables.POOrder?.[0]?.checked_on).toBeNull();
	})
);
