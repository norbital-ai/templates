import { Effect, Schema } from 'effect';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { confirm, draft, ownedBySales, workspace } from './kit.js';
import { kingdeeDraft, kingdeeFixture, kingdeeSale } from './kingdee-fixture.js';
import { fixtureId } from './test-runtime.js';
import { failedOrders, followUpOrders } from '../src/app/operations/dashboard/kingdee-follow-up.js';
import { projectRecentEntries, recentMirrorCutoff } from '../src/lib/receivables.js';
import {
	agingSummary,
	overdueTotals,
	recentSnapshots,
	recentPayablesRead,
	recentReceivablesRead,
	type AgingOpenItem
} from '../src/lib/reports.js';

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
		yield* confirm(t, (yield* kingdeeDraft(t, fixture)).order);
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
		yield* ownedBySales(t);
		const manager = yield* t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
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
					shard_count: 2,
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
					shard_count: 2,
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

test.effect(
	'source_receivables and source_payables recent_entries mirrors serve recent cutoffs and fall back to full entries for historical cutoffs',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const observed = Instant.make('2026-12-12T00:00:00Z');
			const arRecentSince = recentMirrorCutoff(observed);
			expect(arRecentSince).toBe(PlainDate.make('2026-10-01'));
			const arEntries = [
				{
					contact_id: '501',
					kind: 'invoice' as const,
					customer_id: 'CUST-OPEN',
					customer: 'Open Customer',
					reference: 'INV-OPEN',
					order_number: null,
					business_on: PlainDate.make('2026-09-01'),
					due_on: PlainDate.make('2026-10-01'),
					remaining: '100.00',
					settlements: [
						{ on: PlainDate.make('2026-09-15'), amount: '50.00' },
						{ on: PlainDate.make('2026-12-05'), amount: '20.00' }
					]
				},
				{
					contact_id: '502',
					kind: 'invoice' as const,
					customer_id: 'CUST-RECENT',
					customer: 'Recently Settled Customer',
					reference: 'INV-RECENT',
					order_number: null,
					business_on: PlainDate.make('2026-10-15'),
					due_on: PlainDate.make('2026-11-15'),
					remaining: '0.00',
					settlements: [{ on: PlainDate.make('2026-12-05'), amount: '75.00' }]
				},
				{
					contact_id: '503',
					kind: 'invoice' as const,
					customer_id: 'CUST-OLD',
					customer: 'Old Settled Customer',
					reference: 'INV-OLD',
					order_number: null,
					business_on: PlainDate.make('2025-05-01'),
					due_on: PlainDate.make('2025-06-01'),
					remaining: '0.00',
					settlements: [{ on: PlainDate.make('2025-07-01'), amount: '500.00' }]
				}
			];
			const arRecent = projectRecentEntries(arEntries, arRecentSince);
			yield* t.syncs.write('source_receivables.sync.kingdee', [
				{
					source: 'kingdee',
					shard: 0,
					currency: 'CNY',
					observed_at: '2026-12-12T00:00:00Z',
					entries: arEntries,
					recent_since: arRecentSince,
					recent_entries: arRecent
				}
			]);
			const admin = yield* t.as(t.admin);
			const mirror = (yield* admin.query(recentReceivablesRead)).source_receivables.rows;
			expect(mirror).toHaveLength(1);
			expect(mirror[0]?.recent_since).toBe(PlainDate.make('2026-10-01'));
			// Old settled 2025 entry is excluded from recent_entries, and 2026-09-15 settlement is trimmed
			expect(mirror[0]?.recent_entries?.map((e) => e.contact_id)).toEqual(['501', '502']);
			expect(mirror[0]?.recent_entries?.[0]?.settlements).toEqual([
				{ on: PlainDate.make('2026-12-05'), amount: '20.00' }
			]);

			// Recent cutoff (2026-11-30 >= 2026-10-01) uses recent_entries and rolls back 2026-12-05 settlements exactly
			const AgingOutput = Schema.Struct({
				heads: Schema.Array(Schema.Unknown),
				rows: Schema.NullOr(
					Schema.Array(
						Schema.Struct({
							party: Schema.String,
							balance: Schema.String
						})
					)
				),
				related_keys: Schema.Array(Schema.String)
			});
			const recentAr = yield* admin.run(
				'receivables_aging',
				{ as_of: PlainDate.make('2026-11-30') },
				AgingOutput
			);
			expect(recentAr.rows).toEqual([
				expect.objectContaining({ party: 'CUST-OPEN', balance: '120.00' }),
				expect.objectContaining({ party: 'CUST-RECENT', balance: '75.00' })
			]);

			// Historical cutoff (2025-06-15 < 2026-10-01) transparently falls back to full `entries`
			const oldAr = yield* admin.run(
				'receivables_aging',
				{ as_of: PlainDate.make('2025-06-15') },
				AgingOutput
			);
			expect(oldAr.rows).toEqual([
				expect.objectContaining({ party: 'CUST-OLD', balance: '500.00' })
			]);

			// Verify source_payables recent_entries mirror too
			const apEntries = [
				{
					contact_id: '601',
					kind: 'invoice' as const,
					supplier_id: 'SUP-OPEN',
					supplier: 'Open Supplier',
					reference: 'PINV-OPEN',
					order_number: null,
					business_on: PlainDate.make('2026-11-01'),
					due_on: PlainDate.make('2026-12-01'),
					remaining: '88.00',
					settlements: []
				},
				{
					contact_id: '602',
					kind: 'invoice' as const,
					supplier_id: 'SUP-OLD',
					supplier: 'Old Supplier',
					reference: 'PINV-OLD',
					order_number: null,
					business_on: PlainDate.make('2025-03-01'),
					due_on: PlainDate.make('2025-04-01'),
					remaining: '0.00',
					settlements: [{ on: PlainDate.make('2025-04-10'), amount: '90.00' }]
				}
			];
			yield* t.syncs.write('source_payables.sync.kingdee', [
				{
					source: 'kingdee',
					shard: 0,
					currency: 'CNY',
					observed_at: '2026-12-12T00:00:00Z',
					accruals: [],
					entries: apEntries,
					recent_since: arRecentSince,
					recent_entries: projectRecentEntries(apEntries, arRecentSince)
				}
			]);
			const apMirror = (yield* admin.query(recentPayablesRead)).source_payables.rows;
			expect(apMirror[0]?.recent_since).toBe(PlainDate.make('2026-10-01'));
			expect(apMirror[0]?.recent_entries?.map((e) => e.contact_id)).toEqual(['601']);
		})
);

test('compact aging checks every shard and cutoff per ledger, even when the missing one is last', () => {
	const source = { id: fixtureId('sys_integration', 'generated'), name: 'Generated' };
	const recent_since = PlainDate.make('2026-10-01');
	for (let size = 1; size <= 16; size++) {
		const rows = Array.from({ length: size }, (_, shard) => ({
			source,
			shard,
			shard_count: size,
			recent_since,
			recent_entries: [{ amount: shard + 1 }]
		})).reverse();
		const read = (parts: typeof rows, cutoff = recent_since) =>
			recentSnapshots(parts, [source.id], cutoff);
		expect(read(rows, PlainDate.make('2026-09-30'))).toBeNull();
		for (const day of [recent_since, PlainDate.make('2026-10-02')]) {
			const total = read(rows, day)
				?.flatMap((r) => r.entries)
				.reduce((sum, entry) => sum + entry.amount, 0);
			expect(total).toBe((size * (size + 1)) / 2);
		}
		for (const row of rows) {
			expect(read(rows.filter((one) => one !== row))).toBeNull();
			expect(read([...rows, row])).toBeNull();
			expect(
				read([
					...rows.filter((one) => one !== row),
					{ ...row, recent_since: PlainDate.make('2026-10-02') }
				])
			).toBeNull();
		}
	}
});
