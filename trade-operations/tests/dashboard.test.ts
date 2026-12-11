import { Effect, Schema } from 'effect';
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

const OverdueOutput = Schema.Struct({
	totals: Schema.Array(
		Schema.Struct({
			currency: Schema.String,
			customers: Schema.Number,
			overdue: Schema.String
		})
	)
});

test.effect(
	'overdue_receivables computes workspace overdue totals server-side for manager/finance/admin and refuses sales/procurement/logistics',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			yield* t.syncs.write('source_receivables.sync.kingdee', [
				{
					source: 'kingdee',
					shard: 0,
					currency: 'CNY',
					observed_at: '2026-11-20T00:00:00Z',
					entries: [
						{
							contact_id: '101',
							kind: 'invoice',
							customer_id: 'CUST-A',
							customer: 'Customer A',
							reference: 'INV-A1',
							order_number: null,
							business_on: '2026-09-01',
							due_on: '2026-10-01',
							remaining: '100.50',
							settlements: []
						},
						{
							contact_id: '102',
							kind: 'invoice',
							customer_id: 'CUST-B',
							customer: 'Customer B',
							reference: 'INV-B1',
							order_number: null,
							business_on: '2026-11-01',
							due_on: '2026-12-15',
							remaining: '250.00',
							settlements: []
						},
						{
							contact_id: '103',
							kind: 'invoice',
							customer_id: 'CUST-C',
							customer: 'Customer C',
							reference: 'INV-C1',
							order_number: null,
							business_on: '2026-08-01',
							due_on: '2026-09-01',
							remaining: '49.50',
							settlements: []
						}
					]
				},
				{
					source: 'kingdee',
					shard: 1,
					currency: 'USD',
					observed_at: '2026-11-20T00:00:00Z',
					entries: [
						{
							contact_id: '201',
							kind: 'invoice',
							customer_id: 'CUST-D',
							customer: 'Customer D',
							reference: 'INV-D1',
							order_number: null,
							business_on: '2026-09-15',
							due_on: '2026-10-15',
							remaining: '25.00',
							settlements: []
						}
					]
				}
			]);

			const expected = {
				totals: [
					{ currency: 'CNY', customers: 2, overdue: '150' },
					{ currency: 'USD', customers: 1, overdue: '25' }
				]
			};
			for (const role of [t.admin, t.member(['manager']), t.member(['finance'])]) {
				const as = yield* t.as(role);
				const answer = yield* as.run(
					'overdue_receivables',
					{ as_of: PlainDate.make('2026-11-20') },
					OverdueOutput
				);
				expect(answer).toEqual(expected);
			}
			for (const denied of [
				t.member(['sales']),
				t.member(['procurement']),
				t.member(['logistics'])
			]) {
				const as = yield* t.as(denied);
				const exit = yield* Effect.exit(
					as.run('overdue_receivables', { as_of: PlainDate.make('2026-11-20') }, OverdueOutput)
				);
				expect(exit._tag).toBe('Failure');
			}

			// receivables_aging & payables_aging automations compute full aging server-side for manager/finance/admin and refuse sales/procurement/logistics
			yield* t.syncs.write('source_payables.sync.kingdee', [
				{
					source: 'kingdee',
					shard: 0,
					currency: 'CNY',
					observed_at: '2026-11-20T00:00:00Z',
					accruals: [{ period: '2026-11', amount: '80.00' }],
					entries: [
						{
							contact_id: '301',
							kind: 'invoice',
							supplier_id: 'SUP-A',
							supplier: 'Supplier A',
							reference: 'PINV-1',
							order_number: null,
							business_on: '2026-10-01',
							due_on: '2026-10-31',
							remaining: '60.00',
							settlements: []
						}
					]
				}
			]);
			const AgingOutput = Schema.Struct({
				heads: Schema.Array(Schema.Unknown),
				rows: Schema.NullOr(Schema.Array(Schema.Unknown)),
				related_keys: Schema.Array(Schema.String)
			});
			const PayablesOutput = Schema.Struct({
				heads: Schema.Array(Schema.Unknown),
				accruals: Schema.Array(Schema.Unknown),
				rows: Schema.NullOr(Schema.Array(Schema.Unknown)),
				related_keys: Schema.Array(Schema.String)
			});
			for (const role of [t.admin, t.member(['manager']), t.member(['finance'])]) {
				const as = yield* t.as(role);
				const ar = yield* as.run(
					'receivables_aging',
					{ as_of: PlainDate.make('2026-11-20') },
					AgingOutput
				);
				expect(ar.heads.length).toBe(2);
				expect(ar.rows?.length).toBe(4);
				const ap = yield* as.run(
					'payables_aging',
					{ as_of: PlainDate.make('2026-11-20') },
					PayablesOutput
				);
				expect(ap.heads.length).toBe(1);
				expect(ap.accruals.length).toBe(1);
				expect(ap.rows?.length).toBe(1);
			}
			for (const denied of [
				t.member(['sales']),
				t.member(['procurement']),
				t.member(['logistics'])
			]) {
				const as = yield* t.as(denied);
				const arExit = yield* Effect.exit(
					as.run('receivables_aging', { as_of: PlainDate.make('2026-11-20') }, AgingOutput)
				);
				expect(arExit._tag).toBe('Failure');
				const apExit = yield* Effect.exit(
					as.run('payables_aging', { as_of: PlainDate.make('2026-11-20') }, PayablesOutput)
				);
				expect(apExit._tag).toBe('Failure');
			}
		})
);
