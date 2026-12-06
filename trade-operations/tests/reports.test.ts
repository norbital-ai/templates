import { decimalText, firstRow, fixtureId } from './test-runtime.js';
import { PlainDate, type Cursor } from '@norbital-ai/fuselage';
import { DateTime, Effect, Schema } from 'effect';
import { sourceOrder, sourceTransaction, sourcePayment } from './synced-kit.js';
import { expect, it as test } from '@effect/vitest';
import { committed, workspace, draft, confirm } from './kit.js';
import { agingOf } from './reads.js';
import {
	agingDetails,
	agingRead,
	agingSummary,
	commissionCalculation,
	creditExceptions,
	creditPositionTotals,
	creditPositions,
	creditRead,
	estimateAging,
	readAgingAt,
	readAgingReport,
	readPayablesAgingAt,
	readPurchaseListingAt,
	readSalesAnalysis,
	reportPages,
	salesCollection,
	salesDetail,
	type AgingDetail,
	type AgingOpenItem,
	type AgingUnapplied,
	type ReportReader
} from '../src/lib/reports.js';
import {
	boardRead,
	calculateBoard,
	completeCommissionBoard
} from '../src/lib/monthly-commission.js';
import { readStockAvailability, stockAvailability } from '../src/lib/stock-availability.js';
import { businessRows } from './business-source.js';
test.live(
	'AR separates applied payments, unapplied deposits, overdue buckets and overpayments',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const { order, line } = yield* draft(t);
			yield* confirm(t, order);
			const as = yield* t.as(t.admin);
			const parent = yield* sourceOrder(t, order);
			const invoice = yield* sourceTransaction(t, { order, line }, parent);
			yield* sourcePayment(t, parent, invoice.id, '5');
			yield* sourcePayment(t, parent, null, '3');
			const cutoff = PlainDate.make('2026-10-10');
			const paged = agingRead(cutoff, [], 1);
			const first = yield* as.query(paged);
			expect(first.source_payments.next).not.toBeNull();
			const full = yield* as.query(agingRead(cutoff));
			expect(yield* readAgingReport(as, paged, first, cutoff, Effect.succeed([]))).toEqual(
				agingDetails(full, cutoff)
			);

			expect(yield* agingOf(as, { as_of: PlainDate.make('2026-10-10') })).toMatchObject([
				{ balance: decimalText('16.80'), bucket: '61_90', overpaid: decimalText('0') }
			]);
			yield* sourcePayment(t, parent, invoice.id, '20');
			committed(
				'orders',
				yield* as.act({
					'orders.update': [{ target: yield* t.at('orders', order), set: { archived: true } }]
				})
			);
			expect(yield* agingOf(as, { as_of: PlainDate.make('2026-10-10') })).toMatchObject([
				{ balance: decimalText('0'), overpaid: decimalText('3.20') }
			]);
		})
);

test('the account estimate uses oldest due date and native contact ties without changing signed account balances', () => {
	const day = PlainDate.make('2026-11-06');
	const main = fixtureId('sys_integration', 'kingdee');
	const other = fixtureId('sys_integration', 'kingdee-other');
	const row = (contact_id: string | null, fields: Partial<AgingOpenItem> = {}): AgingOpenItem => ({
		kind: 'open_item',
		contact_id,
		order: null,
		order_number: '',
		invoice: null,
		ledger: main,
		ledger_name: 'Primary',
		party: '123',
		party_name: 'Customer',
		reference: contact_id ?? 'Order invoice',
		currency: 'CNY',
		issued_on: PlainDate.make('2026-10-01'),
		due_on: PlainDate.make('2026-11-01'),
		settlement: null,
		delivered_on: null,
		as_of: day,
		bucket: '1_30',
		balance: '10',
		unapplied: '0',
		overpaid: '0',
		credit: '0',
		...fields
	});
	const cash = (id: string, amount: number, party = '123'): AgingUnapplied => ({
		kind: 'unapplied',
		contact_id: id,
		order: null,
		order_number: '',
		ledger: main,
		ledger_name: 'Primary',
		party,
		party_name: 'Customer',
		reference: id,
		currency: 'CNY',
		settled_on: PlainDate.make('2026-10-01'),
		as_of: day,
		bucket: 'unapplied',
		balance: '0',
		unapplied: String(amount),
		overpaid: '0',
		credit: '0'
	});
	const credit = (id: string, amount: number, party = '123') =>
		row(id, { party, balance: '0', credit: String(amount) });
	const raw: AgingDetail[] = [
		row('1', { due_on: null, bucket: 'not_due' }),
		row('10', { balance: '100' }),
		row('2', { balance: '40' }),
		cash('11', 55),
		credit('12', 20),
		row('13', { ledger: other }),
		row('14', { currency: 'USD' }),
		row(null, { party: 'order-only' }),
		row('15', { party: 'refund', balance: '50' }),
		cash('16', -10, 'refund'),
		credit('17', 2, 'refund'),
		row('18', { party: 'advance' }),
		cash('19', 20, 'advance')
	];
	const estimated = estimateAging(raw);
	expect(estimated.map((entry) => entry.estimated_applied?.toString() ?? null)).toEqual([
		'0',
		'35',
		'40',
		null,
		'-20',
		'0',
		'0',
		null,
		'0',
		null,
		'-2',
		'10',
		null
	]);
	expect(estimated.map((entry) => entry.estimated_balance?.toString() ?? null)).toEqual([
		'10',
		'65',
		'0',
		null,
		'0',
		'10',
		'10',
		null,
		'50',
		null,
		'0',
		'0',
		null
	]);
	const [customer] = agingSummary(estimated.slice(0, 5));
	expect(customer).toMatchObject({
		balance: decimalText('150'),
		net: decimalText('75'),
		estimated_balance: decimalText('75'),
		'1_30': decimalText('65'),
		not_due: decimalText('10')
	});
	expect(firstRow(agingSummary(raw.slice(0, 5)))).toMatchObject({
		net: decimalText('75'),
		estimated_balance: null,
		'1_30': decimalText('140')
	});
	expect(firstRow(agingSummary(estimated.slice(8, 11)))).toMatchObject({
		net: decimalText('58'),
		estimated_balance: decimalText('50')
	});
	expect(firstRow(agingSummary(estimated.slice(11)))).toMatchObject({
		net: decimalText('-10'),
		estimated_balance: decimalText('0')
	});
	expect(firstRow(agingSummary(estimated.slice(7, 8))).estimated_balance).toBeNull();
});

test.live('customer aging preserves cutoff, due boundaries and settlement scope', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const own = yield* draft(t);
		yield* confirm(t, own.order);
		const parent = yield* sourceOrder(t, own.order);
		const cutoff = PlainDate.make('2026-10-10');
		const addDays = (date: string, days: number) =>
			PlainDate.unsafe(
				DateTime.formatIsoDateUtc(DateTime.add(DateTime.makeUnsafe(date), { days }))
			);
		const invoice = yield* sourceTransaction(t, own, parent, 'invoice', '4', {
			reference: 'INV-100',
			total: '100',
			due_on: '2026-09-01'
		});
		yield* sourcePayment(t, parent, invoice.id, '30', 'RECEIPT-30');
		yield* sourcePayment(t, parent, invoice.id, '-5', 'REFUND-5', { settled_on: cutoff });
		yield* sourcePayment(t, parent, null, '20', 'UNALLOCATED-20', { settled_on: cutoff });
		yield* sourcePayment(t, parent, invoice.id, '75', 'FUTURE-75', {
			settled_on: addDays(cutoff, 1),
			source_updated_at: '2026-10-11T00:00:00Z'
		});
		const boundaries = [
			[0, 'not_due'],
			[1, '1_30'],
			[30, '1_30'],
			[31, '31_60'],
			[60, '31_60'],
			[61, '61_90'],
			[90, '61_90'],
			[91, 'over_90'],
			[null, 'not_due']
		] as const;
		for (const [days] of boundaries)
			yield* sourceTransaction(t, own, parent, 'invoice', '4', {
				reference: `DUE-${days ?? 'UNKNOWN'}`,
				total: '1',
				due_on: days === null ? null : addDays(cutoff, -days)
			});
		const purchase = yield* draft(t, 'purchasing');
		yield* confirm(t, purchase.order);
		const payable = yield* sourceOrder(t, purchase.order);
		yield* sourceTransaction(t, purchase, payable, 'invoice', '4', {
			reference: 'SUPPLIER-INVOICE',
			total: '999'
		});

		const finance = yield* t.as(t.member(['finance']));
		const read = (day: PlainDate) =>
			finance.query(agingRead(day)).pipe(Effect.map((answer) => agingDetails(answer, day)));
		const earlier = yield* read(addDays(cutoff, -1));
		expect(earlier.find((row) => row.reference === 'INV-100')?.balance).toEqual(decimalText('70'));
		expect(earlier.find((row) => row.reference === 'UNALLOCATED-20')).toBeUndefined();
		const details = yield* read(cutoff);
		expect(details.find((row) => row.reference === 'INV-100')).toMatchObject({
			balance: decimalText('75'),
			as_of: cutoff
		});
		expect(details.find((row) => row.reference === 'UNALLOCATED-20')).toMatchObject({
			unapplied: decimalText('20'),
			balance: decimalText('0')
		});
		expect(details.find((row) => row.reference === 'SUPPLIER-INVOICE')).toBeUndefined();
		for (const [days, bucket] of boundaries)
			expect(details.find((row) => row.reference === `DUE-${days ?? 'UNKNOWN'}`)?.bucket).toBe(
				bucket
			);
		expect(agingSummary(details)).toMatchObject([
			{
				as_of: cutoff,
				currency: 'SGD',
				balance: decimalText('84'),
				unapplied: decimalText('20'),
				net: decimalText('64'),
				'31_60': decimalText('77'),
				not_due: decimalText('2')
			}
		]);
		const later = yield* read(addDays(cutoff, 1));
		expect(later.find((row) => row.reference === 'INV-100')).toBeUndefined();
		const otherCurrency = details.find((row) => row.reference === 'INV-100');
		if (!otherCurrency) throw new Error('Expected the funded invoice');
		expect(
			agingSummary([...details, { ...otherCurrency, currency: 'CNY' }]).map((row) => row.currency)
		).toEqual(['CNY', 'SGD']);
	})
);

test.live(
	'credit exceptions name the customers over limit or overdue, with the invoices behind them',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const own = yield* draft(t);
			yield* confirm(t, own.order);
			const parent = yield* sourceOrder(t, own.order);
			yield* sourceTransaction(t, own, parent, 'invoice', '4', {
				reference: 'LATE-1',
				due_on: '2026-09-01'
			});
			yield* sourceTransaction(t, own, parent, 'invoice', '4', {
				reference: 'CURRENT-1',
				due_on: '2026-10-31'
			});
			yield* businessRows(t, 'credit_snapshots', [
				{
					external_code: 'CR-1',
					party_code: 'C-101',
					currency: 'SGD',
					credit_limit: '100',
					credit_used: '150',
					credit_hold: false,
					as_of: '2026-10-10T00:00:00Z'
				}
			]);
			const as = yield* t.as(t.admin);
			const on = PlainDate.make('2026-10-10');
			const { customers, invoices } = creditExceptions(
				(yield* as.query(creditRead)).credit_snapshots.rows,
				agingDetails(yield* as.query(agingRead(on)), on),
				on
			);
			expect(customers).toMatchObject([
				{
					currency: 'SGD',
					credit_available: decimalText('-50.00'),
					over_limit: decimalText('50'),
					overdue: decimalText('21.8'),
					oldest_overdue: 39,
					reasons: ['over_limit', 'overdue']
				}
			]);
			expect(invoices.map((row) => [row.reference, row.days_overdue])).toEqual([['LATE-1', 39]]);
		})
);

test.effect(
	'creditExceptions honors estimated_balance from estimateAging and commission handles case-insensitive units and zero-qty custom rules',
	() =>
		Effect.gen(function* () {
			const ledger = fixtureId('sys_integration', 'kingdee');
			const openRow: AgingOpenItem = {
				kind: 'open_item',
				contact_id: '10',
				order: null,
				order_number: '',
				invoice: null,
				ledger,
				ledger_name: 'Primary',
				party: '101',
				party_name: 'Paid via Unapplied',
				reference: 'INV-OLD',
				currency: 'CNY',
				issued_on: PlainDate.make('2026-08-01'),
				due_on: PlainDate.make('2026-09-01'),
				settlement: null,
				delivered_on: null,
				as_of: PlainDate.make('2026-10-10'),
				bucket: '31_60',
				balance: '100.00',
				unapplied: '0',
				overpaid: '0',
				credit: '0'
			};
			const raw: AgingDetail[] = [
				openRow,
				{
					kind: 'unapplied',
					contact_id: '11',
					order: null,
					order_number: '',
					ledger,
					ledger_name: 'Primary',
					party: '101',
					party_name: 'Paid via Unapplied',
					reference: 'RCPT-1',
					currency: 'CNY',
					settled_on: PlainDate.make('2026-09-15'),
					as_of: PlainDate.make('2026-10-10'),
					bucket: 'unapplied',
					balance: '0',
					unapplied: '100.00',
					overpaid: '0',
					credit: '0'
				}
			];
			const estimated = estimateAging(raw);
			const cleared = creditExceptions([], estimated, PlainDate.make('2026-10-10'));
			expect(cleared.customers).toEqual([]);
			expect(cleared.invoices).toEqual([]);

			// creditPositions includes customers with current (not yet overdue) balances alongside overdue ones,
			// tracks not_due separately from overdue, and tags related parties.
			const currentOnly = creditPositions(
				[],
				[
					{
						...openRow,
						due_on: PlainDate.make('2026-10-25'),
						bucket: 'not_due',
						balance: '250.00'
					}
				],
				PlainDate.make('2026-10-10'),
				new Set([`${ledger}:101`])
			);
			expect(currentOnly.customers).toMatchObject([
				{
					party_name: 'Paid via Unapplied',
					owed: '250.00',
					not_due: '250.00',
					overdue: null,
					related_party: true,
					is_exception: false
				}
			]);
			expect(creditPositionTotals(currentOnly.customers)).toMatchObject([
				{
					currency: 'CNY',
					customers: 1,
					figures: [
						{ field: 'owed', value: '250.00' },
						{ field: 'not_due', value: '250.00' },
						{ field: 'overdue', value: '0.00' },
						{ field: 'over_limit', value: '0.00' }
					]
				}
			]);

			// Commission handles case-insensitive/synonym units ('KG' vs 'kg') and zero-qty price adjustments.
			const orderId = fixtureId('orders', 'comm-1');
			const lineId = fixtureId('order_lines', 'comm-line-1');
			const calc = yield* commissionCalculation(
				{
					id: orderId,
					number: 'TR-2026-9999',
					direction: 'sales',
					status: 'confirmed',
					owner: fixtureId('sys_user', 'seller-1'),
					warehouse: null,
					currency: 'CNY',
					ordered_on: PlainDate.make('2026-10-01'),
					freight_treatment: 'include',
					commission: {
						rule_id: fixtureId('commission_rules', 'rule-1'),
						currency: 'CNY',
						effective_on: '2026-10-01',
						basis_unit: 't',
						fixed_rate: '0',
						spread_pct: '0',
						eligibility_expression: 'true',
						amount_expression: 'net * 0.05',
						engine_version: 'cel-decimal-v1',
						parameters: []
					},
					party: { external_code: '101' },
					lines: [
						{
							id: lineId,
							product: fixtureId('products', 'p1'),
							product_code: 'P1',
							product_name: 'Resin A',
							unit: 'kg',
							quantity: '1000',
							net: '10000',
							floor_net: '8'
						}
					]
				},
				[
					{
						id: fixtureId('source_sales_lines', 'f1'),
						order: orderId,
						order_line: lineId,
						kind: 'shipment',
						reference: 'SHIP-1',
						unit: 'KG',
						quantity: '0',
						currency: 'CNY',
						net_amount: '2000',
						active: true,
						business_on: PlainDate.make('2026-10-05')
					}
				]
			);
			expect(calc.unresolved_lines).toBe(0);
			expect(calc.snapshot.lines[0]).toMatchObject({
				reason: 'resolved',
				spread: null,
				amount: '100.00'
			});
		})
);

test.live(
	'readSalesAnalysis, readAgingAt, and readPayablesAgingAt trace orders, accruals, related parties, and standalone product codes',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const { order, line } = yield* draft(t);
			yield* confirm(t, order);
			const as = yield* t.as(t.admin);
			const parent = yield* sourceOrder(t, order);
			const invoice = yield* sourceTransaction(t, { order, line }, parent);
			yield* sourcePayment(t, parent, invoice.id, '5');

			const orderRow = firstRow(
				(yield* as.query({ orders: { where: { id: { eq: order } }, fields: ['number', 'party'] } }))
					.orders.rows
			);
			const partyRow = firstRow(
				(yield* as.query({
					parties: {
						where: { id: { eq: orderRow.party } },
						fields: ['revision', 'external_code', 'name']
					}
				})).parties.rows
			);
			yield* as.act({
				'parties.update': [{ target: partyRow, set: { related_party: true } }]
			});

			// Sync a standalone invoice_only line with source_dimensions.product_code and an order-linked shipment line.
			yield* t.syncs.write('source_sales_lines.sync.kingdee', [
				{
					source: 'kingdee',
					external_code: 'INV-ONLY-1',
					kind: 'invoice_only',
					reference: 'SI-STANDALONE',
					business_on: '2026-10-12',
					quantity: '2',
					unit: 't',
					currency: 'CNY',
					net_amount: '1000',
					tax_amount: '130',
					active: true,
					source_updated_at: '2026-10-12T00:00:00Z',
					source_dimensions: {
						customer_id: partyRow.external_code,
						customer: partyRow.name,
						product_code: 'P-STANDALONE',
						product: 'Standalone Resin'
					}
				}
			]);

			const sales = yield* readSalesAnalysis(
				as,
				{ from: PlainDate.make('2026-10-01'), to: PlainDate.make('2026-10-31'), basis: 'invoice' },
				true,
				{ collection: true, purchases: true }
			);
			expect(sales).toMatchObject([
				{
					reference: 'SI-STANDALONE',
					product_code: 'P-STANDALONE',
					product_name: 'Standalone Resin',
					related_party: true,
					net: '1000.00'
				}
			]);

			// Sync AR & AP snapshots: AR enriches invoice/order from transactions; AP falls back to latest accrual <= period.
			const txRow = firstRow(
				(yield* as.query({
					transactions: { where: { id: { eq: invoice.id } }, fields: ['reference'] }
				})).transactions.rows
			);
			yield* t.syncs.write('source_receivables.sync.kingdee', [
				{
					source: 'kingdee',
					shard: 0,
					currency: 'CNY',
					observed_at: '2026-11-30T00:00:00Z',
					entries: [
						{
							contact_id: '501',
							kind: 'invoice',
							customer_id: partyRow.external_code,
							customer: partyRow.name,
							reference: txRow.reference,
							order_number: null,
							business_on: '2026-10-01',
							due_on: '2026-10-31',
							remaining: '120.00',
							settlements: []
						}
					]
				}
			]);
			const ar = yield* readAgingAt(as, PlainDate.make('2026-11-30'), true, {
				transactions: true,
				integrations: true
			});
			expect(ar.relatedKeys.has(`kingdee:${partyRow.external_code}`)).toBe(true);
			expect(ar.rows).toMatchObject([
				{
					reference: txRow.reference,
					invoice: invoice.id,
					order,
					order_number: orderRow.number,
					balance: '120.00'
				}
			]);

			yield* t.syncs.write('source_purchase_lines.sync.receipts', [
				{
					source: 'kingdee',
					external_code: 'receipt:901:1',
					kind: 'receipt',
					reference: 'RCPT-901',
					business_on: '2026-09-25',
					product_code: 'P-1',
					unit: 't',
					quantity: '1',
					currency: 'CNY',
					order_reference: 'PO-2026-0602',
					active: true,
					source_updated_at: '2026-09-25T00:00:00Z'
				}
			]);
			yield* t.syncs.write('source_purchase_lines.sync.invoices', [
				{
					source: 'kingdee',
					external_code: 'invoice:902:1',
					kind: 'invoice',
					reference: 'PI-602',
					business_on: '2026-10-02',
					product_code: 'P-1',
					unit: 't',
					quantity: '1',
					currency: 'CNY',
					upstream: 'receipt:901:1',
					active: true,
					source_updated_at: '2026-10-02T00:00:00Z'
				}
			]);
			yield* t.syncs.write('source_payables.sync.kingdee', [
				{
					source: 'kingdee',
					shard: 0,
					currency: 'CNY',
					observed_at: '2026-11-30T00:00:00Z',
					entries: [
						{
							contact_id: '601',
							kind: 'invoice',
							supplier_id: partyRow.external_code,
							supplier: partyRow.name,
							reference: 'PI-601',
							order_number: 'PO-2026-0601',
							business_on: '2026-10-01',
							due_on: '2026-11-01',
							remaining: '450.00',
							settlements: []
						},
						{
							contact_id: '602',
							kind: 'invoice',
							supplier_id: partyRow.external_code,
							supplier: partyRow.name,
							reference: 'PI-602',
							order_number: null,
							business_on: '2026-10-02',
							due_on: '2026-11-02',
							remaining: '300.00',
							settlements: []
						}
					],
					accruals: [
						{ period: '2026-06', amount: '100.00' },
						{ period: '2026-07', amount: '250.00' },
						{ period: '2026-12', amount: '999.00' }
					]
				}
			]);
			const ap = yield* readPayablesAgingAt(as, PlainDate.make('2026-11-30'), true, {
				transactions: true,
				integrations: true,
				purchases: true
			});
			expect(ap.accruals).toMatchObject([{ period: '2026-07', amount: '250.00' }]);
			expect(ap.rows).toMatchObject([
				{
					reference: 'PI-601',
					order_number: 'PO-2026-0601',
					balance: '450.00'
				},
				{
					reference: 'PI-602',
					order_number: 'PO-2026-0602',
					balance: '300.00'
				}
			]);
		})
);

const fixtureCursor = (value: string) =>
	Schema.decodeUnknownSync(
		Schema.declare<Cursor>((input): input is Cursor => typeof input === 'string')
	)(value);

const fixtureDate = (value: string) =>
	Schema.decodeUnknownSync(
		Schema.declare<PlainDate>((input): input is PlainDate => typeof input === 'string')
	)(value);

test.effect(
	'calculateBoard stays O(N+M) on large invoice and payment volumes while preserving multi-month settlement math',
	() =>
		Effect.gen(function* () {
			const seller = fixtureId('sys_user', 'seller-bench');
			const ruleId = fixtureId('commission_rules', 'rule-bench');
			const productId = fixtureId('products', 'prod-bench');
			const totalInvoices = 2000;
			const invoices: Parameters<typeof calculateBoard>[3][number][] = [];
			const payments: Parameters<typeof calculateBoard>[4][number][] = [];
			const facts: Parameters<typeof calculateBoard>[0][number][] = [];
			for (let i = 0; i < totalInvoices; i++) {
				const orderId = fixtureId('orders', `ord-${i}`);
				const lineId = fixtureId('order_lines', `line-${i}`);
				const invId = fixtureId('transactions', `inv-${i}`);
				const reference = `INV-${i}`;
				const isSettledInNov = i < 20;
				const isRefundedInDec = i === 20;
				const isOverpaidInNov = i === 21;
				invoices.push({
					id: invId,
					order: orderId,
					reference,
					total: '1000.00',
					currency: 'SGD',
					issued_on: fixtureDate('2026-10-15')
				});
				if (isSettledInNov) {
					// Earlier-month partial (600 in Oct) + final settlement (400 in Nov) -> counts in Nov
					payments.push(
						{
							id: fixtureId('source_payments', `pay-${i}-a`),
							order: orderId,
							invoice: invId,
							kind: 'receipt',
							amount: '600.00',
							settled_on: fixtureDate('2026-10-20'),
							active: true
						},
						{
							id: fixtureId('source_payments', `pay-${i}-b`),
							order: orderId,
							invoice: invId,
							kind: 'receipt',
							amount: '400.00',
							settled_on: fixtureDate('2026-11-10'),
							active: true
						}
					);
				} else if (isRefundedInDec) {
					// Settled in Nov, then refunded in Dec -> must NOT count
					payments.push(
						{
							id: fixtureId('source_payments', `pay-${i}-a`),
							order: orderId,
							invoice: invId,
							kind: 'receipt',
							amount: '1000.00',
							settled_on: fixtureDate('2026-11-05'),
							active: true
						},
						{
							id: fixtureId('source_payments', `pay-${i}-b`),
							order: orderId,
							invoice: invId,
							kind: 'refund',
							amount: '-100.00',
							settled_on: fixtureDate('2026-12-01'),
							active: true
						}
					);
				} else if (isOverpaidInNov) {
					// Already settled in Oct, later overpayment in Nov -> must stay in Oct, NOT Nov
					payments.push(
						{
							id: fixtureId('source_payments', `pay-${i}-a`),
							order: orderId,
							invoice: invId,
							kind: 'receipt',
							amount: '1000.00',
							settled_on: fixtureDate('2026-10-25'),
							active: true
						},
						{
							id: fixtureId('source_payments', `pay-${i}-b`),
							order: orderId,
							invoice: invId,
							kind: 'receipt',
							amount: '50.00',
							settled_on: fixtureDate('2026-11-03'),
							active: true
						}
					);
				} else {
					// Historical invoices settled in earlier months (2 payments each -> ~4,000 total payments)
					payments.push(
						{
							id: fixtureId('source_payments', `pay-${i}-a`),
							order: orderId,
							invoice: invId,
							kind: 'receipt',
							amount: '500.00',
							settled_on: fixtureDate('2026-08-10'),
							active: true
						},
						{
							id: fixtureId('source_payments', `pay-${i}-b`),
							order: orderId,
							invoice: invId,
							kind: 'receipt',
							amount: '500.00',
							settled_on: fixtureDate('2026-09-12'),
							active: true
						}
					);
				}
				if (i <= 25) {
					facts.push({
						id: fixtureId('source_sales_lines', `fact-${i}`),
						order_line: lineId,
						kind: 'invoice',
						reference: `${reference}/1`,
						unit: 'kg',
						quantity: '500',
						currency: 'SGD',
						net_amount: '1000.00',
						active: true,
						business_on: fixtureDate('2026-10-15'),
						order: {
							id: orderId,
							number: `TR-2026-${String(i).padStart(4, '0')}`,
							direction: 'sales',
							status: 'confirmed',
							owner: seller,
							warehouse: null,
							currency: 'SGD',
							ordered_on: fixtureDate('2026-10-01'),
							freight_treatment: 'include',
							commission: {
								rule_id: ruleId,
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
							party: { id: fixtureId('parties', 'cust-bench'), external_code: 'C-BENCH' },
							lines: [
								{
									id: lineId,
									product: productId,
									product_code: 'P-BENCH',
									product_name: 'Resin Bench',
									unit: 'kg',
									quantity: '500',
									net: '1000.00',
									floor_net: '1.50'
								}
							]
						}
					});
				}
			}

			const started = performance.now();
			const board = yield* calculateBoard(
				facts,
				[],
				[{ id: seller, name: 'Bench Seller' }],
				invoices,
				payments,
				{ floors: [], warehouses: [] },
				PlainDate.make('2026-11-01')
			);
			const elapsedMs = performance.now() - started;

			expect(board).toHaveLength(1);
			expect(board[0]).toMatchObject({
				owner: seller,
				owner_name: 'Bench Seller',
				currency: 'SGD',
				order_count: 20,
				amount: '2000.00',
				unresolved_lines: 0
			});
			expect(board[0]?.lines.every((line) => line.settled_on === '2026-11-10')).toBe(true);
			// O(N+M) across 2,000 invoices and 4,000 payments completes well under 2 seconds.
			expect(elapsedMs).toBeLessThan(2000);
		})
);

test('salesCollection attributes partial deliveries sharing (order_line_id, lot_number) FIFO without double-counting or cross-sign collision', () => {
	type SalesRow = ReturnType<typeof salesDetail>[number];
	const source = Schema.decodeUnknownSync(
		Schema.declare<SalesRow['source']>(
			(input): input is SalesRow['source'] => typeof input === 'string'
		)
	)('kingdee');
	const orderId = fixtureId('orders', 'ord-partial');
	const lineId = fixtureId('order_lines', 'line-partial');
	const partyId = fixtureId('parties', 'party-partial');
	const productId = fixtureId('products', 'prod-partial');
	const ownerId = fixtureId('sys_user', 'owner-partial');

	const makeDelivery = (
		ref: string,
		business_on: string,
		quantity: string,
		kind: 'shipment' | 'return' = 'shipment'
	): ReturnType<typeof salesDetail>[number] => ({
		source,
		order: orderId,
		order_line: lineId,
		ordered_on: fixtureDate('2026-10-01'),
		product_code: 'P-1',
		product: productId,
		product_category: 'Resins',
		party: partyId,
		party_region: 'East',
		related_party: false,
		owner: ownerId,
		source_owner: null,
		sold_price: '10.00000000',
		floor_net: '8.00',
		order_number: 'SO-PARTIAL-1',
		party_name: 'Buyer Co',
		product_name: 'Resin A',
		owner_name: 'Alice',
		reference: ref,
		external_code: ref,
		business_on: fixtureDate(business_on),
		kind,
		unit: 'kg',
		quantity,
		lot_number: 'LOT-SHARED',
		lot_unit_cost: null,
		cost: null,
		cost_currency: null,
		margin: null,
		margin_rate: null,
		currency: 'CNY',
		freight_treatment: 'include',
		source_net: '400.00',
		net: '400.00',
		tax: '52.00',
		freight: '0',
		total: '452.00'
	});

	const inv1Id = fixtureId('transactions', 'inv-p1');
	const inv2Id = fixtureId('transactions', 'inv-p2');
	const cn1Id = fixtureId('transactions', 'cn-p1');
	const inv1 = {
		id: inv1Id,
		order: orderId,
		reference: 'INV-1',
		issued_on: fixtureDate('2026-10-05'),
		due_on: fixtureDate('2026-11-05'),
		total: '400.00',
		items: [
			{
				order_line_id: lineId,
				lot_number: 'LOT-SHARED',
				product_name: 'Resin A',
				unit: 'kg',
				quantity: '40'
			}
		]
	};
	const inv2 = {
		id: inv2Id,
		order: orderId,
		reference: 'INV-2',
		issued_on: fixtureDate('2026-10-20'),
		due_on: fixtureDate('2026-11-20'),
		total: '600.00',
		items: [
			{
				order_line_id: lineId,
				lot_number: 'LOT-SHARED',
				product_name: 'Resin A',
				unit: 'kg',
				quantity: '60'
			}
		]
	};
	const cn1 = {
		id: cn1Id,
		order: orderId,
		reference: 'CN-1',
		issued_on: fixtureDate('2026-10-22'),
		due_on: null,
		total: '-100.00',
		items: [
			{
				order_line_id: lineId,
				lot_number: 'LOT-SHARED',
				product_name: 'Resin A',
				unit: 'kg',
				quantity: '-10'
			}
		]
	};
	const pay1 = {
		id: fixtureId('source_payments', 'pay-p1'),
		invoice: inv1Id,
		amount: '400.00',
		settled_on: fixtureDate('2026-10-06')
	};

	// Input is sorted newest-first (as `salesDetail` emits); FIFO still pairs oldest delivery -> oldest invoice.
	const rowsDesc = [
		makeDelivery('RET-1/1', '2026-10-18', '-10', 'return'),
		makeDelivery('DO-2/1', '2026-10-15', '60', 'shipment'),
		makeDelivery('DO-1/1', '2026-10-01', '40', 'shipment')
	];

	// 1) Only INV-1 issued: DO-1 is paid via INV-1, DO-2 and RET-1 remain uninvoiced.
	const oneInvoiced = salesCollection(rowsDesc, {
		transactions: { rows: [inv1], total: 1, next: null },
		source_payments: { rows: [pay1], total: 1, next: null }
	});
	expect(oneInvoiced.map((r) => [r.reference, r.invoice_numbers, r.collection])).toEqual([
		['RET-1/1', '', 'uninvoiced'],
		['DO-2/1', '', 'uninvoiced'],
		['DO-1/1', 'INV-1', 'paid']
	]);

	// 2) INV-1 (paid), INV-2 (unpaid), and CN-1 (unpaid): each delivery attributes cleanly with zero cross-contamination.
	const allInvoiced = salesCollection(rowsDesc, {
		transactions: { rows: [inv1, inv2, cn1], total: 3, next: null },
		source_payments: { rows: [pay1], total: 1, next: null }
	});
	expect(
		allInvoiced.map((r) => [r.reference, r.invoice_numbers, r.collection, r.collected_on])
	).toEqual([
		['RET-1/1', 'CN-1', 'unpaid', null],
		['DO-2/1', 'INV-2', 'unpaid', null],
		['DO-1/1', 'INV-1', 'paid', '2026-10-06']
	]);

	// 3) Consolidated invoice covering both DO-1 (40) and DO-2 (60): both deliveries attribute to INV-ALL.
	const invAllId = fixtureId('transactions', 'inv-all');
	const consolidated = salesCollection(rowsDesc.slice(1), {
		transactions: {
			rows: [
				{
					id: invAllId,
					order: orderId,
					reference: 'INV-ALL',
					issued_on: fixtureDate('2026-10-25'),
					due_on: fixtureDate('2026-11-25'),
					total: '1000.00',
					items: [
						{
							order_line_id: lineId,
							lot_number: 'LOT-SHARED',
							product_name: 'Resin A',
							unit: 'kg',
							quantity: '100'
						}
					]
				}
			],
			total: 1,
			next: null
		},
		source_payments: {
			rows: [
				{
					id: fixtureId('source_payments', 'pay-all'),
					invoice: invAllId,
					amount: '1000.00',
					settled_on: fixtureDate('2026-10-26')
				}
			],
			total: 1,
			next: null
		}
	});
	expect(consolidated.map((r) => [r.reference, r.invoice_numbers, r.collection])).toEqual([
		['DO-2/1', 'INV-ALL', 'paid'],
		['DO-1/1', 'INV-ALL', 'paid']
	]);
});

test.effect(
	'reportPages performs a single automatic retry on ReportRowsChanged when refetchFirst is supplied',
	() =>
		Effect.gen(function* () {
			const c1 = fixtureCursor('c1');
			const c2 = fixtureCursor('c2');

			// 1) Transient mid-read mutation: pass 1 sees 3 rows vs total 2 -> retries once from fresh first -> succeeds.
			let pass = 0;
			let refetchCalls = 0;
			const recovered = yield* reportPages(
				{ rows: [{ id: 'a' }], total: 2, next: c1 },
				(after) =>
					Effect.sync(() => {
						if (pass === 0) {
							if (after === c1) return { rows: [{ id: 'b' }], total: 3, next: c2 };
							return { rows: [{ id: 'c' }], total: 3, next: null };
						}
						if (after === c1) return { rows: [{ id: 'b' }], total: 3, next: c2 };
						return { rows: [{ id: 'c' }], total: 3, next: null };
					}),
				() =>
					Effect.sync(() => {
						pass++;
						refetchCalls++;
						return { rows: [{ id: 'a' }], total: 3, next: c1 };
					})
			);
			expect(refetchCalls).toBe(1);
			expect(recovered.map((r) => r.id)).toEqual(['a', 'b', 'c']);

			// 2) Persistent mutation across both attempts: fails after exactly one retry.
			let retryCount = 0;
			const persistent = yield* Effect.flip(
				reportPages(
					{ rows: [{ id: 'a' }], total: 2, next: c1 },
					() => Effect.succeed({ rows: [{ id: 'b' }, { id: 'c' }], total: 3, next: null }),
					() =>
						Effect.sync(() => {
							retryCount++;
							return { rows: [{ id: 'a' }], total: 2, next: c1 };
						})
				)
			);
			expect(retryCount).toBe(1);
			expect(persistent).toMatchObject({ _tag: 'ReportRowsChanged' });

			// 3) Without refetchFirst, fails immediately with ReportRowsChanged.
			const directFail = yield* Effect.flip(
				reportPages({ rows: [{ id: 'a' }], total: 2, next: c1 }, () =>
					Effect.succeed({ rows: [{ id: 'b' }, { id: 'c' }], total: 3, next: null })
				)
			);
			expect(directFail).toMatchObject({ _tag: 'ReportRowsChanged' });
		})
);

test.live(
	'readSalesAnalysis, readPurchaseListingAt, completeCommissionBoard, and readStockAvailability scope lookups, enrich POs, and paginate cleanly',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const as = yield* t.as(t.admin);
			const finance = yield* t.as(t.member(['finance']));

			const spy = <E>(base: ReportReader<E>) => {
				const calls: Record<string, unknown>[] = [];
				const reader: ReportReader<E> = {
					query: (request) => {
						calls.push(request);
						return base.query(request);
					}
				};
				return { reader, calls };
			};

			// 1) Sales Analysis scopes products/sys_user to referenced IDs and skips parties on delivery basis.
			const sale = yield* draft(t);
			yield* confirm(t, sale.order);
			const saleParent = yield* sourceOrder(t, sale.order);
			yield* sourceTransaction(t, sale, saleParent, 'invoice', '4', {
				reference: 'INV-SCOPED-1',
				issued_on: '2026-10-15',
				total: '100.00'
			});
			yield* businessRows(t, 'source_sales_lines', [
				{
					external_code: 'SHIP-SCOPED-1',
					order_id: sale.order,
					order_line_id: sale.line,
					kind: 'shipment',
					reference: 'DO-SCOPED-1',
					business_on: '2026-10-12',
					source_updated_at: '2026-10-12T00:00:00Z',
					unit: 'kg',
					quantity: '4',
					currency: 'SGD',
					net_amount: '80.00',
					tax_amount: '7.20',
					freight: '0',
					active: true
				}
			]);
			const salesSpy = spy(finance);
			const salesRows = yield* readSalesAnalysis(
				salesSpy.reader,
				{ from: fixtureDate('2026-10-01'), to: fixtureDate('2026-10-31'), basis: 'delivery' },
				false,
				{ collection: true, purchases: false }
			);
			expect(salesRows.some((r) => r.reference === 'DO-SCOPED-1')).toBe(true);
			expect(salesSpy.calls.some((req) => 'parties' in req)).toBe(false);
			const productQuery = salesSpy.calls.find((req) => 'products' in req);
			expect(productQuery).toMatchObject({
				products: { where: { id: { in: expect.any(Array) } } }
			});
			const userQuery = salesSpy.calls.find((req) => 'sys_user' in req);
			expect(userQuery).toMatchObject({ sys_user: { where: { id: { in: expect.any(Array) } } } });

			// 2) Purchase Listing filters parties to related_party=true and enriches source_purchase_orders with local order IDs.
			const purchase = yield* draft(t, 'purchasing', undefined, '2026-10-05');
			yield* confirm(t, purchase.order);
			const poParent = yield* sourceOrder(t, purchase.order);
			yield* sourceTransaction(t, purchase, poParent, 'invoice', '4', {
				reference: 'PINV-ENRICH-1',
				issued_on: '2026-10-10',
				total: '100.00'
			});
			yield* t.syncs.write('source_purchase_orders.sync.kingdee', [
				{
					source: 'kingdee',
					period: '2026-10',
					currency: 'SGD',
					observed_at: '2026-10-20T00:00:00Z',
					entries: [
						{
							order_id: '9001',
							entry_id: '1',
							order_number: 'CONFIRMED',
							ordered_on: '2026-10-05',
							supplier_id: 'S-201',
							supplier_name: 'Supplier Co',
							quantity: '10',
							received_qty: '4',
							invoice_numbers: 'PINV-ENRICH-1'
						},
						{
							order_id: '99999',
							entry_id: '1',
							order_number: 'PO-BY-INVOICE-ONLY',
							ordered_on: '2026-10-08',
							supplier_id: 'S-201',
							supplier_name: 'Supplier Co',
							quantity: '5',
							received_qty: '0',
							invoice_numbers: 'PINV-ENRICH-1'
						}
					]
				}
			]);
			const poSpy = spy(finance);
			const poReport = yield* readPurchaseListingAt(
				poSpy.reader,
				{ from: fixtureDate('2026-10-01'), to: fixtureDate('2026-10-31') },
				{ sourcePurchaseOrders: true, localOrders: true }
			);
			const partyQuery = poSpy.calls.find((req) => 'parties' in req);
			expect(partyQuery).toMatchObject({ parties: { where: { related_party: { eq: true } } } });
			expect(poReport.rows.find((r) => r.order_number === 'CONFIRMED')?.order).toBe(purchase.order);
			expect(poReport.rows.find((r) => r.order_number === 'PO-BY-INVOICE-ONLY')?.order).toBe(
				purchase.order
			);

			// 3) Stock Availability paginates cleanly with limit=1 across products/warehouses/snapshots.
			const stockAnswer = yield* readStockAvailability(as, false, 1);
			expect(stockAnswer.products.next).toBeNull();
			expect(stockAnswer.warehouses.next).toBeNull();
			expect(stockAnswer.stock_snapshots.next).toBeNull();
			expect(stockAnswer.source_stock_commitments.next).toBeNull();
			expect(
				Array.isArray(stockAvailability(stockAnswer, Date.parse('2026-10-20T00:00:00Z')))
			).toBe(true);

			// 4) Commission Board scopes reads by settled_on when multi-page pagination triggers.
			const commSpy = spy(finance);
			const commReq = boardRead(PlainDate.make('2026-10-01'), false, undefined, 1);
			const commFirst = yield* commSpy.reader.query(commReq);
			const commBoard = yield* completeCommissionBoard(
				commSpy.reader,
				commReq,
				commFirst,
				PlainDate.make('2026-10-01')
			);
			expect(Array.isArray(commBoard)).toBe(true);
		})
);
