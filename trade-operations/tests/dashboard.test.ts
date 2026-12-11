import { Effect } from 'effect';
import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { confirm, draft, workspace } from './kit.js';
import { kingdeeFixture, kingdeeSale } from './kingdee-fixture.js';
import { fixtureId } from './test-runtime.js';
import { failedOrders, followUpOrders } from '../src/app/operations/dashboard/kingdee-follow-up.js';
import { agingSummary, overdueTotals, type AgingOpenItem } from '../src/lib/reports.js';

test('overdue receivables total per currency, never across currencies', () => {
	const ledger = fixtureId('sys_integration', 'kingdee');
	const entry = (fields: Partial<AgingOpenItem>): AgingOpenItem => ({
		kind: 'open_item',
		contact_id: null,
		order: null,
		order_number: '',
		invoice: null,
		ledger,
		ledger_name: 'Primary',
		party: 'a',
		party_name: 'Customer A',
		reference: 'INV',
		currency: 'CNY',
		issued_on: PlainDate.make('2026-09-01'),
		due_on: PlainDate.make('2026-10-01'),
		settlement: null,
		delivered_on: null,
		as_of: PlainDate.make('2026-11-20'),
		bucket: '31_60',
		balance: '10',
		unapplied: '0',
		overpaid: '0',
		credit: '0',
		...fields
	});
	expect(
		overdueTotals(
			agingSummary([
				entry({}),
				entry({ bucket: 'over_90', balance: '5' }),
				entry({
					party: 'b',
					bucket: 'not_due',
					due_on: PlainDate.make('2026-12-01'),
					balance: '7'
				}),
				entry({ party: 'c', currency: 'USD', bucket: '1_30', balance: '3' })
			])
		)
	).toEqual([
		{ currency: 'CNY', customers: 1, overdue: '15' },
		{ currency: 'USD', customers: 1, overdue: '3' }
	]);
});

test.live('Kingdee follow-up counts every failed and unaudited order, for logistics too', () =>
	Effect.gen(function* () {
		const fixture = kingdeeFixture();
		const t = yield* workspace({ source: fixture.request });
		const admin = yield* t.as(t.admin);
		yield* kingdeeSale(t, fixture);
		yield* t.deliver();
		// Kingdee takes no order whose owner, bound as it was linked, is bound to none of its employees by now
		yield* confirm(t, (yield* draft(t)).order);
		const { user_profiles } = yield* admin.query({
			user_profiles: { fields: ['revision'], limit: 1 }
		});
		yield* admin.act({
			'user_profiles.update': user_profiles.rows.map((target) => ({
				target,
				set: { kingdee_employee_id: null }
			}))
		});
		yield* t.deliver();
		yield* draft(t);
		const manager = yield* t.as(t.member(['manager']));
		const logistics = yield* t.as(t.member(['logistics']));
		for (const read of [
			manager.query({ orders: { where: followUpOrders, fields: ['number'], limit: 1 } }),
			logistics.query({
				orders: { output: 'logistics', where: followUpOrders, fields: ['number'], limit: 1 }
			})
		])
			expect((yield* read).orders.total).toBe(2);
		for (const read of [
			manager.query({ orders: { where: failedOrders, fields: ['number'], limit: 1 } }),
			logistics.query({
				orders: { output: 'logistics', where: failedOrders, fields: ['number'], limit: 1 }
			})
		])
			expect((yield* read).orders.total).toBe(1);
	})
);
