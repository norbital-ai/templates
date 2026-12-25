import { Effect } from 'effect';
import { expect, layer } from '@effect/vitest';
import { Ledger, kingdeeFixture, kingdeePurchase, kingdeeSale, ledger } from './kingdee-fixture.js';
import {
	directApprovedPurchaseOrderSql,
	directApprovedSalesOrderSql
} from '../src/integration/kingdee/submission.js';

// Lose the actual adapter response, after the fake ledger has persisted the bill.
// The outbox, retry clock, readers, correlation keys and merge are the workspace's.
// One workspace and one scripted Kingdee approving as user 88: each test reads only the bill it made
const approving = ledger({
	fixture: () => {
		const base = kingdeeFixture();
		return {
			...base,
			configuration: (purchasing = false) => ({
				...base.configuration(purchasing),

				approverId: '88'
			})
		};
	}
});
layer(approving, { excludeTestServices: true })('orders created with direct approval', (it) => {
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
			it.effect(
				`${direction} create with direct approval recovers exactly once after ${fault}`,
				() =>
					Effect.gen(function* () {
						const { t, fixture } = yield* Ledger;
						const as = yield* t.as(t.admin);
						const order = sales
							? yield* kingdeeSale(t, fixture)
							: yield* kingdeePurchase(t, fixture);
						// what the ledger holds from the other tests: this test reads only what it adds
						const known = new Set(fixture.submissions.keys());
						const lost = fixture.state.lostReceipts;
						const calls = fixture.calls.length;
						const bills = fixture.tables[table]?.length ?? 0;
						const entries = fixture.tables[table + 'Entry']?.length ?? 0;
						const added = () => [...fixture.submissions].filter(([key]) => !known.has(key));
						const made = () => fixture.tables[table]?.slice(bills) ?? [];
						const pull = Effect.gen(function* () {
							yield* t.pull('orders');
							yield* t.pull('order_lines');
						});
						const send = () =>
							fixture.calls
								.slice(calls)
								.flatMap((op) =>
									op.op === 'call' && op.arguments.stmt === sql ? [op.arguments] : []
								);
						if (fault === 'before send') fixture.state.unreachable = 1;
						else fixture.state.loseNextReceipt = true;
						yield* t.deliver();
						expect(added()).toHaveLength(fault === 'before send' ? 0 : 1);
						expect(fixture.state.lostReceipts - lost).toBe(fault === 'before send' ? 0 : 1);
						const first = made()[0]?.fid;
						if (fault === 'after commit with intervening read') yield* pull;
						if (fault === 'two lost replies') {
							fixture.state.loseNextReceipt = true;
							t.clock.advance('2min');
							yield* t.deliver();
							expect(fixture.state.lostReceipts - lost).toBe(2);
							expect(made()).toHaveLength(1);
						}
						t.clock.advance('10min');
						yield* t.deliver();
						yield* pull;
						expect(added()).toHaveLength(1);
						expect(made()).toHaveLength(1);
						expect(fixture.tables[table + 'Entry']?.slice(entries)).toHaveLength(1);
						const saved = made()[0];
						expect(saved?.checker).toBe('88');
						expect(saved?.checked_on).toBeTruthy();
						if (first !== undefined) expect(saved?.fid).toBe(first);
						const writes = send();
						expect(writes.length).toBeGreaterThanOrEqual(
							fault === 'two lost replies' ? 3 : fault === 'after commit' ? 2 : 1
						);
						expect(new Set(writes.map((w) => w.correlation)).size).toBe(1);
						expect(new Set(writes.map((w) => w.fingerprint)).size).toBe(1);
						expect(added()[0]?.[1].header).toMatchObject({
							FStatus: '1',
							FCheckerID: '88'
						});
						const { orders, order_lines } = yield* Effect.all(
							{
								orders: as.query.orders({ name: 'row', where: { id: { eq: order.order } } }),
								order_lines: as.query.order_lines({
									name: 'row',
									where: { order: { eq: order.order } }
								})
							},
							{ concurrency: 'unbounded' }
						);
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

	it.effect('purchase orders always arrive audited even without any approval switches', () =>
		Effect.gen(function* () {
			const { t, fixture } = yield* Ledger;
			yield* kingdeePurchase(t, fixture);
			const bills = fixture.tables.POOrder?.length ?? 0;
			yield* t.deliver();
			const made = fixture.tables.POOrder?.slice(bills);
			expect(made).toHaveLength(1);
			expect(made?.[0]?.checker).toBe('88');
			expect(made?.[0]?.checked_on).toBeTruthy();
		})
	);
});
