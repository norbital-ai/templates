import { describe, expect, test } from 'vitest';
import { BigDecimal } from 'effect';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { firstRow, fixtureId } from './test-runtime.js';
import { purchasePaymentStatus } from '../src/lib/purchase-listing.js';
import {
	agingBuckets,
	agingSummary,
	creditPositions,
	estimateAging,
	payablesDetails,
	receivablesDetails,
	type AgingDetail,
	type AgingOpenItem
} from '../src/lib/reports.js';

const LEDGER = fixtureId('sys_integration', 'ledger-synthetic-1');
const AS_OF = PlainDate.make('2026-11-22');

const inv = (contact_id: string, overrides: Partial<AgingOpenItem> = {}): AgingOpenItem => ({
	order: null,
	order_number: '',
	party: 'CUST-1',
	party_name: 'Synthetic Buyer Co',
	ledger: LEDGER,
	ledger_name: 'Synthetic Ledger',
	contact_id,
	reference: `INV-${contact_id}`,
	currency: 'CNY',
	as_of: AS_OF,
	balance: '100.00',
	overpaid: '0',
	credit: '0',
	unapplied: '0',
	kind: 'open_item',
	invoice: null,
	issued_on: PlainDate.make('2026-10-01'),
	due_on: PlainDate.make('2026-10-15'),
	settlement: null,
	delivered_on: null,
	bucket: '31_60',
	...overrides
});

const creditNote = (
	contact_id: string,
	amount: string,
	overrides: Partial<AgingOpenItem> = {}
): AgingOpenItem =>
	inv(contact_id, {
		reference: `CN-${contact_id}`,
		balance: '0',
		credit: amount,
		issued_on: PlainDate.make('2026-11-01'),
		due_on: PlainDate.make('2026-11-01'),
		bucket: '1_30',
		...overrides
	});

const unappliedCash = (contact_id: string, amount: string, party = 'CUST-1'): AgingDetail => ({
	order: null,
	order_number: '',
	party,
	party_name: 'Synthetic Buyer Co',
	ledger: LEDGER,
	ledger_name: 'Synthetic Ledger',
	contact_id,
	reference: `RCP-${contact_id}`,
	currency: 'CNY',
	as_of: AS_OF,
	balance: '0',
	overpaid: '0',
	credit: '0',
	unapplied: amount,
	kind: 'unapplied',
	settled_on: PlainDate.make('2026-11-10'),
	bucket: 'unapplied'
});

const dec = (value: string) => BigDecimal.fromStringUnsafe(value);
const eqDec = (a: string | null | undefined, b: string) =>
	a != null && BigDecimal.equals(dec(a), dec(b));

describe('Two-phase adjustment-aware aging reports', () => {
	test('linked red credit note nets against its original invoice without wiping older overdue AR', () => {
		const rows: AgingDetail[] = [
			inv('100', {
				reference: 'INV-OLD',
				issued_on: PlainDate.make('2026-08-15'),
				due_on: PlainDate.make('2026-08-30'),
				balance: '500.00',
				bucket: '61_90'
			}),
			inv('200', {
				reference: 'INV-NEW',
				issued_on: PlainDate.make('2026-11-05'),
				due_on: PlainDate.make('2026-12-05'),
				balance: '300.00',
				bucket: 'not_due'
			}),
			creditNote('201', '300.00', {
				linked_contact_id: '200',
				issued_on: PlainDate.make('2026-11-10'),
				due_on: PlainDate.make('2026-11-10'),
				bucket: '1_30'
			})
		];

		const estimated = estimateAging(rows);
		const oldRow = estimated.find((r) => r.contact_id === '100');
		const newRow = estimated.find((r) => r.contact_id === '200');
		expect(eqDec(oldRow?.estimated_balance, '500')).toBe(true);
		expect(eqDec(oldRow?.estimated_applied, '0')).toBe(true);
		expect(eqDec(newRow?.estimated_balance, '0')).toBe(true);
		expect(eqDec(newRow?.estimated_applied, '300')).toBe(true);

		const summary = firstRow(agingSummary(estimated));
		expect(eqDec(summary.net, '500')).toBe(true);
		expect(eqDec(summary['61_90'], '500')).toBe(true);
		expect(eqDec(summary.not_due, '0')).toBe(true);
		expect(eqDec(summary.unaged, '0')).toBe(true);
	});

	test('regular red credit note cancels its original invoice and is never stolen by an unrelated standalone invoice', () => {
		const rows: AgingDetail[] = [
			inv('300', {
				reference: 'INV-SEP',
				issued_on: PlainDate.make('2026-09-01'),
				due_on: PlainDate.make('2026-09-30'),
				balance: '500.00',
				bucket: '31_60'
			}),
			creditNote('301', '500.00', {
				linked_contact_id: '300',
				issued_on: PlainDate.make('2026-10-01'),
				due_on: PlainDate.make('2026-10-01'),
				bucket: '31_60'
			}),
			inv('302', {
				reference: 'INV-STAND',
				standalone: true,
				issued_on: PlainDate.make('2026-10-10'),
				due_on: PlainDate.make('2026-12-10'),
				balance: '500.00',
				bucket: 'not_due'
			})
		];

		const estimated = estimateAging(rows);
		expect(eqDec(estimated.find((r) => r.contact_id === '300')?.estimated_balance, '0')).toBe(true);
		expect(eqDec(estimated.find((r) => r.contact_id === '302')?.estimated_balance, '500')).toBe(
			true
		);
	});

	test('month-start accrual reversal nets against standalone VAT replacement, preserving original accrual age and older overdue AR', () => {
		const rows: AgingDetail[] = [
			inv('10', {
				reference: 'INV-SEP',
				issued_on: PlainDate.make('2026-09-01'),
				due_on: PlainDate.make('2026-09-01'),
				balance: '400.00',
				bucket: '61_90'
			}),
			inv('20', {
				reference: 'ACCR-OCT',
				issued_on: PlainDate.make('2026-10-31'),
				due_on: PlainDate.make('2026-10-31'),
				balance: '250.00',
				bucket: '1_30'
			}),
			creditNote('21', '250.00', {
				reference: 'REV-NOV',
				linked_contact_id: '20',
				issued_on: PlainDate.make('2026-11-01'),
				due_on: PlainDate.make('2026-11-01'),
				bucket: '1_30'
			}),
			inv('22', {
				reference: 'VAT-NOV',
				standalone: true,
				issued_on: PlainDate.make('2026-11-12'),
				due_on: PlainDate.make('2026-12-12'),
				balance: '250.00',
				bucket: 'not_due'
			})
		];

		const estimated = estimateAging(rows);
		expect(eqDec(estimated.find((r) => r.contact_id === '10')?.estimated_balance, '400')).toBe(
			true
		);
		expect(eqDec(estimated.find((r) => r.contact_id === '20')?.estimated_balance, '250')).toBe(
			true
		);
		expect(eqDec(estimated.find((r) => r.contact_id === '22')?.estimated_balance, '0')).toBe(true);

		const summary = firstRow(agingSummary(estimated));
		expect(eqDec(summary.net, '650')).toBe(true);
		expect(eqDec(summary['61_90'], '400')).toBe(true);
		expect(eqDec(summary['1_30'], '250')).toBe(true);
		expect(eqDec(summary.not_due, '0')).toBe(true);
	});

	test('standalone matching runs unique 1-to-1 passes across all reversals before split passes and skips ambiguous duplicates', () => {
		const rows: AgingDetail[] = [
			// Reversal A (already-paid accrual 901) matches split standalones 403 + 404 = 300
			// Reversal B (already-paid accrual 902) uniquely matches standalone 405 = 100
			creditNote('401', '300.00', {
				linked_contact_id: '901',
				issued_on: PlainDate.make('2026-11-01')
			}),
			creditNote('402', '100.00', {
				linked_contact_id: '902',
				issued_on: PlainDate.make('2026-11-01')
			}),
			inv('403', {
				standalone: true,
				issued_on: PlainDate.make('2026-11-05'),
				due_on: PlainDate.make('2026-12-05'),
				balance: '120.00',
				bucket: 'not_due'
			}),
			inv('404', {
				standalone: true,
				issued_on: PlainDate.make('2026-11-06'),
				due_on: PlainDate.make('2026-12-06'),
				balance: '180.00',
				bucket: 'not_due'
			}),
			inv('405', {
				standalone: true,
				issued_on: PlainDate.make('2026-11-07'),
				due_on: PlainDate.make('2026-12-07'),
				balance: '100.00',
				bucket: 'not_due'
			})
		];

		const estimated = estimateAging(rows);
		expect(eqDec(estimated.find((r) => r.contact_id === '403')?.estimated_balance, '0')).toBe(true);
		expect(eqDec(estimated.find((r) => r.contact_id === '404')?.estimated_balance, '0')).toBe(true);
		expect(eqDec(estimated.find((r) => r.contact_id === '405')?.estimated_balance, '0')).toBe(true);

		// Ambiguous duplicate standalone amounts: never guess which one — fall back to linked original accrual
		const ambiguous = estimateAging([
			inv('500', {
				issued_on: PlainDate.make('2026-10-31'),
				due_on: PlainDate.make('2026-10-31'),
				balance: '200.00',
				bucket: '1_30'
			}),
			creditNote('501', '200.00', {
				linked_contact_id: '500',
				issued_on: PlainDate.make('2026-11-01')
			}),
			inv('502', {
				standalone: true,
				issued_on: PlainDate.make('2026-11-06'),
				due_on: PlainDate.make('2026-12-06'),
				balance: '200.00',
				bucket: 'not_due'
			}),
			inv('503', {
				standalone: true,
				issued_on: PlainDate.make('2026-11-07'),
				due_on: PlainDate.make('2026-12-07'),
				balance: '200.00',
				bucket: 'not_due'
			})
		]);
		expect(eqDec(ambiguous.find((r) => r.contact_id === '500')?.estimated_balance, '0')).toBe(true);
		expect(eqDec(ambiguous.find((r) => r.contact_id === '502')?.estimated_balance, '200')).toBe(
			true
		);
		expect(eqDec(ambiguous.find((r) => r.contact_id === '503')?.estimated_balance, '200')).toBe(
			true
		);
	});

	test('multi-ticket standalone VAT split nets cleanly against a single accrual reversal', () => {
		const rows: AgingDetail[] = [
			inv('30', {
				issued_on: PlainDate.make('2026-09-05'),
				due_on: PlainDate.make('2026-09-05'),
				balance: '900.00',
				bucket: '61_90'
			}),
			inv('31', {
				issued_on: PlainDate.make('2026-10-31'),
				due_on: PlainDate.make('2026-10-31'),
				balance: '150.00',
				bucket: '1_30'
			}),
			creditNote('32', '600.00', {
				linked_contact_id: '31',
				issued_on: PlainDate.make('2026-11-01'),
				due_on: PlainDate.make('2026-11-01'),
				bucket: '1_30'
			}),
			inv('33', {
				standalone: true,
				issued_on: PlainDate.make('2026-11-06'),
				due_on: PlainDate.make('2026-12-06'),
				balance: '100.00',
				bucket: 'not_due'
			}),
			inv('34', {
				standalone: true,
				issued_on: PlainDate.make('2026-11-06'),
				due_on: PlainDate.make('2026-12-06'),
				balance: '200.00',
				bucket: 'not_due'
			}),
			inv('35', {
				standalone: true,
				issued_on: PlainDate.make('2026-11-14'),
				due_on: PlainDate.make('2026-12-14'),
				balance: '300.00',
				bucket: 'not_due'
			})
		];

		const estimated = estimateAging(rows);
		expect(eqDec(estimated.find((r) => r.contact_id === '30')?.estimated_balance, '900')).toBe(
			true
		);
		expect(eqDec(estimated.find((r) => r.contact_id === '31')?.estimated_balance, '150')).toBe(
			true
		);
		expect(eqDec(estimated.find((r) => r.contact_id === '33')?.estimated_balance, '0')).toBe(true);
		expect(eqDec(estimated.find((r) => r.contact_id === '34')?.estimated_balance, '0')).toBe(true);
		expect(eqDec(estimated.find((r) => r.contact_id === '35')?.estimated_balance, '0')).toBe(true);
	});

	test('recorded post-cutoff Kingdee offsets match exact historical targets on both AR and AP snapshots', () => {
		const cutoff = PlainDate.make('2026-10-15');
		const details = receivablesDetails(
			[
				{
					id: fixtureId('source_receivables', 'snap-synthetic-1'),
					source: { id: LEDGER, name: 'Synthetic Ledger' },
					shard: 0,
					shard_count: 1,
					currency: 'CNY',
					observed_at: Instant.make('2026-11-22T00:00:00Z'),
					entries: [
						{
							contact_id: '50',
							customer_id: 'CUST-2',
							customer: 'Buyer Two',
							reference: 'INV-50',
							kind: 'invoice',
							business_on: PlainDate.make('2026-08-01'),
							due_on: PlainDate.make('2026-08-15'),
							kingdee_due_on: PlainDate.make('2026-08-15'),
							remaining: '1000.00',
							settlements: []
						},
						{
							contact_id: '51',
							customer_id: 'CUST-2',
							customer: 'Buyer Two',
							reference: 'INV-51',
							kind: 'invoice',
							business_on: PlainDate.make('2026-10-05'),
							due_on: PlainDate.make('2026-11-05'),
							kingdee_due_on: PlainDate.make('2026-11-05'),
							remaining: '0.00',
							settlements: [{ on: PlainDate.make('2026-10-31'), amount: '120.00' }]
						},
						{
							contact_id: '52',
							customer_id: 'CUST-2',
							customer: 'Buyer Two',
							reference: 'INV-52',
							kind: 'invoice',
							business_on: PlainDate.make('2026-10-12'),
							due_on: PlainDate.make('2026-11-12'),
							kingdee_due_on: PlainDate.make('2026-11-12'),
							remaining: '0.00',
							settlements: [{ on: PlainDate.make('2026-10-31'), amount: '80.00' }]
						},
						{
							contact_id: '53',
							customer_id: 'CUST-2',
							customer: 'Buyer Two',
							reference: 'CN-53',
							kind: 'invoice',
							business_on: PlainDate.make('2026-10-01'),
							due_on: PlainDate.make('2026-10-01'),
							kingdee_due_on: PlainDate.make('2026-10-01'),
							remaining: '0.00',
							settlements: [{ on: PlainDate.make('2026-10-31'), amount: '-200.00' }],
							offsets: [
								{ on: PlainDate.make('2026-10-31'), target_contact_id: '51', amount: '120.00' },
								{ on: PlainDate.make('2026-10-31'), target_contact_id: '52', amount: '80.00' }
							]
						}
					]
				}
			],
			cutoff
		);

		const preOffset = firstRow(agingSummary(estimateAging(details)));
		const postOffset = firstRow(
			agingSummary(estimateAging(details.filter((row) => row.contact_id === '50')))
		);
		expect(eqDec(preOffset.net, postOffset.net)).toBe(true);
		for (const bucket of agingBuckets) {
			expect(eqDec(preOffset[bucket], postOffset[bucket])).toBe(true);
		}
		expect(eqDec(preOffset['61_90'], '1000')).toBe(true);

		// AP payablesDetails parity with post-cutoff offsets and sign guards
		const apDetails = payablesDetails(
			[
				{
					id: fixtureId('source_payables', 'ap-snap-1'),
					source: { id: LEDGER, name: 'Synthetic Ledger' },
					shard: 0,
					shard_count: 1,
					currency: 'CNY',
					observed_at: Instant.make('2026-11-22T00:00:00Z'),
					accruals: null,
					entries: [
						{
							contact_id: '80',
							supplier_id: 'SUP-1',
							supplier: 'Supplier One',
							reference: 'PINV-80',
							kind: 'invoice',
							business_on: PlainDate.make('2026-08-01'),
							due_on: PlainDate.make('2026-08-15'),
							kingdee_due_on: PlainDate.make('2026-08-15'),
							remaining: '500.00',
							settlements: []
						},
						{
							contact_id: '81',
							supplier_id: 'SUP-1',
							supplier: 'Supplier One',
							reference: 'PINV-81',
							kind: 'invoice',
							business_on: PlainDate.make('2026-10-05'),
							due_on: PlainDate.make('2026-11-05'),
							kingdee_due_on: PlainDate.make('2026-11-05'),
							remaining: '0.00',
							settlements: [{ on: PlainDate.make('2026-10-25'), amount: '150.00' }]
						},
						{
							contact_id: '82',
							supplier_id: 'SUP-1',
							supplier: 'Supplier One',
							reference: 'PCN-82',
							kind: 'invoice',
							business_on: PlainDate.make('2026-10-10'),
							due_on: PlainDate.make('2026-10-10'),
							kingdee_due_on: PlainDate.make('2026-10-10'),
							standalone: true, // credit row must never expose standalone: true
							remaining: '0.00',
							settlements: [{ on: PlainDate.make('2026-10-25'), amount: '-150.00' }],
							offsets: [
								{ on: PlainDate.make('2026-10-25'), target_contact_id: '81', amount: '150.00' }
							]
						}
					]
				}
			],
			cutoff
		);
		const pcn = apDetails.find((r) => r.contact_id === '82');
		expect(pcn?.kind === 'open_item' && pcn.standalone).toBeUndefined();
		const apEstimated = estimateAging(apDetails);
		expect(eqDec(apEstimated.find((r) => r.contact_id === '80')?.estimated_balance, '500')).toBe(
			true
		);
		expect(eqDec(apEstimated.find((r) => r.contact_id === '81')?.estimated_balance, '0')).toBe(
			true
		);
	});

	test('same-order red credit note nets within its own order and non-numeric contact IDs sort safely', () => {
		const rows: AgingDetail[] = [
			inv('ext-60', {
				order_number: 'SO-A',
				due_on: PlainDate.make('2026-08-01'),
				balance: '200.00',
				bucket: 'over_90'
			}),
			inv('ext-61', {
				order_number: 'SO-B',
				due_on: PlainDate.make('2026-11-30'),
				balance: '150.00',
				bucket: 'not_due'
			}),
			creditNote('ext-62', '150.00', {
				order_number: 'SO-B'
			})
		];

		const estimated = estimateAging(rows);
		expect(eqDec(estimated.find((r) => r.contact_id === 'ext-60')?.estimated_balance, '200')).toBe(
			true
		);
		expect(eqDec(estimated.find((r) => r.contact_id === 'ext-61')?.estimated_balance, '0')).toBe(
			true
		);
	});

	test('creditPositions excludes undated invoices from not_due, includes unaged balances, and deduplicates keys', () => {
		const undatedInvoice = inv('700', {
			party: 'CUST-UNDATED',
			party_name: 'Undated Buyer',
			due_on: null,
			bucket: 'undated',
			balance: '300.00'
		});
		const refundOnly = unappliedCash('701', '-75.00', 'CUST-REFUND');
		const mixedInv = inv('702', {
			party: 'CUST-MIX',
			party_name: 'Mixed Buyer',
			due_on: PlainDate.make('2026-12-01'),
			bucket: 'not_due',
			balance: '100.00'
		});
		const mixedRefund = unappliedCash('703', '-40.00', 'CUST-MIX');

		const estimated = estimateAging([undatedInvoice, refundOnly, mixedInv, mixedRefund]);
		const positions = creditPositions([], estimated, AS_OF);

		const undatedCust = positions.customers.find((c) => c.party_name === 'Undated Buyer');
		expect(undatedCust?.owed).toBe('300.00');
		expect(undatedCust?.not_due).toBeNull();
		expect(undatedCust?.overdue).toBeNull();

		const refundCust = positions.customers.find((c) =>
			c.keys.includes(`${LEDGER}:CUST-REFUND:CNY`)
		);
		expect(refundCust?.owed).toBe('75.00');
		expect(refundCust?.not_due).toBeNull();
		expect(refundCust?.overdue).toBeNull();

		const mixedCust = positions.customers.find((c) => c.party_name === 'Mixed Buyer');
		expect(mixedCust?.owed).toBe('140.00');
		expect(mixedCust?.not_due).toBe('100.00');
	});

	test('purchasePaymentStatus returns uninvoiced for 100%-reversed PO lines', () => {
		expect(purchasePaymentStatus(2, 2, 2, '0.000', '10.000', '0.00')).toBe('uninvoiced');
		expect(purchasePaymentStatus(2, 0, 2, '0.000', '10.000', '0.00')).toBe('uninvoiced');
		// Price-only credit/debit adjustment with zero qty but non-zero amount stays active
		expect(purchasePaymentStatus(1, 0, 0, '0.000', '10.000', '50.00')).toBe('unpaid');
	});

	test('universal conservation law holds across 200 randomized scenarios (credits, offsets, overpayments, negative refunds)', () => {
		let seed = 0x5eed1234;
		const nextInt = (max: number) => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed % max;
		};
		const buckets = ['not_due', '1_30', '31_60', '61_90', 'over_90', 'undated'] as const;
		const dueDates = [
			PlainDate.make('2026-12-10'),
			PlainDate.make('2026-11-05'),
			PlainDate.make('2026-10-05'),
			PlainDate.make('2026-09-05'),
			PlainDate.make('2026-07-05'),
			null
		];

		for (let trial = 0; trial < 200; trial++) {
			const rows: AgingDetail[] = [];
			const invCount = 1 + nextInt(5);
			for (let i = 0; i < invCount; i++) {
				const bi = nextInt(buckets.length);
				const bucket = buckets[bi] ?? 'undated';
				rows.push(
					inv(String(1000 + i), {
						order_number: `SO-${i % 2}`,
						standalone: nextInt(3) === 0,
						due_on: dueDates[bi] ?? null,
						bucket,
						balance: `${10 + nextInt(500)}.${String(nextInt(100)).padStart(2, '0')}`,
						overpaid: nextInt(5) === 0 ? `${nextInt(40)}.00` : '0'
					})
				);
			}
			const cnCount = nextInt(4);
			for (let j = 0; j < cnCount; j++) {
				const targetIdx = nextInt(invCount);
				const linkMode = nextInt(4);
				const amount = `${10 + nextInt(400)}.${String(nextInt(100)).padStart(2, '0')}`;
				rows.push(
					creditNote(String(2000 + j), amount, {
						...(linkMode === 1 ? { linked_contact_id: String(1000 + targetIdx) } : {}),
						...(linkMode === 2
							? {
									offsets: [
										{
											target_contact_id: String(1000 + targetIdx),
											amount: `${5 + nextInt(200)}.00`
										}
									]
								}
							: {}),
						...(linkMode === 3 ? { order_number: `SO-${j % 2}` } : {})
					})
				);
			}
			const cashCount = nextInt(3);
			for (let k = 0; k < cashCount; k++) {
				const signed = nextInt(2) === 0 ? 1 : -1;
				rows.push(unappliedCash(String(3000 + k), `${signed * (5 + nextInt(300))}.00`));
			}

			const estimated = estimateAging(rows);
			const summary = firstRow(agingSummary(estimated));

			const net = dec(summary.net);
			const owed = BigDecimal.isPositive(net) ? net : BigDecimal.fromBigInt(0n);
			const bucketSum = BigDecimal.sumAll(agingBuckets.map((b) => dec(summary[b])));
			const unaged = dec(summary.unaged);

			// Exact conservation check: sum(buckets) + unaged === owed
			expect(BigDecimal.equals(BigDecimal.sum(bucketSum, unaged), owed)).toBe(true);
			expect(BigDecimal.isNegative(bucketSum)).toBe(false);
			expect(BigDecimal.isNegative(unaged)).toBe(false);
			if (!BigDecimal.isPositive(net)) {
				expect(BigDecimal.isZero(bucketSum)).toBe(true);
				expect(BigDecimal.isZero(unaged)).toBe(true);
			}
		}
	});
});
