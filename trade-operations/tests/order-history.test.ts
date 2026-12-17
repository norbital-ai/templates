import { describe, expect, test } from 'vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { fixtureId } from './test-runtime.js';
import {
	buildOrderFinancialLedger,
	buildOrderHistory,
	isCommercialAmendmentField
} from '../src/data/model/orders/order-history.js';

const TX_DEL = fixtureId('transactions', 'tx-del-1');
const TX_RET = fixtureId('transactions', 'tx-ret-1');
const TX_INV = fixtureId('transactions', 'tx-inv-1');
const TX_CN = fixtureId('transactions', 'tx-cn-1');
const TX_VOID = fixtureId('transactions', 'tx-void-1');
const TX_JPY = fixtureId('transactions', 'tx-jpy-1');
const PAY_RCP = fixtureId('source_payments', 'pay-rcp-1');
const PAY_OFF_INV = fixtureId('source_payments', 'pay-off-inv-1');
const PAY_OFF_CN = fixtureId('source_payments', 'pay-off-cn-1');
const PAY_VOID = fixtureId('source_payments', 'pay-void-1');
const PAY_JPY = fixtureId('source_payments', 'pay-jpy-1');
const CR_1 = fixtureId('credit_releases', 'cr-1');
const CR_2 = fixtureId('credit_releases', 'cr-2');
const CR_3 = fixtureId('credit_releases', 'cr-3');
const ACT_1 = fixtureId('activities', 'act-1');
const FILE_1 = fixtureId('order_files', 'file-1');

describe('Order history & financial ledger', () => {
	test('classifies commercial vs logistics-safe Kingdee amendment fields using a strict allowlist', () => {
		// Standard monetary, terms, and unknown fields all default to commercial: true
		for (const field of [
			'含税单价',
			'税率(%)',
			'含关税单价(本位币)',
			'价税合计',
			'价税合计(本位币)',
			'含税价',
			'不含税价',
			'折后价',
			'结算方式',
			'付款条件',
			'运费',
			'毛利',
			'Unit Price',
			'total',
			'payment_terms',
			'subtotal',
			'cost',
			'custom_margin_field',
			''
		]) {
			expect(isCommercialAmendmentField(field), field).toBe(true);
		}

		// Explicitly allowlisted logistics fields are commercial: false
		for (const field of [
			'数量',
			'单位',
			'交货日期',
			'建议交货日期',
			'包装规格备注',
			'采购订单号',
			'客户订单号.',
			'仓库',
			'备注',
			'quantity',
			'delivery_date'
		]) {
			expect(isCommercialAmendmentField(field), field).toBe(false);
		}
	});

	test('builds full chronological order story, preserves all credit statuses, and enforces logistics isolation', () => {
		const baseInput = {
			order: {
				direction: 'sales' as const,
				number: 'SO-TEST-001',
				ordered_on: PlainDate.make('2026-10-01'),
				updated_at: Instant.make('2026-10-28T09:00:00Z'),
				linked: true,
				archived: false,
				currency: 'CNY',
				kingdee: {
					fid: '1001',
					reference: 'SO-TEST-001',
					version: '001',
					status: 'issued' as const,
					closed: true,
					checked_on: PlainDate.make('2026-10-02'),
					biller: 'Clerk A',
					checker: 'Approver B',
					amended_on: PlainDate.make('2026-10-05')
				}
			},
			amendments: [
				{
					id: 'am-2',
					version: '001',
					changed_on: PlainDate.make('2026-10-05'),
					changed_by: 'Clerk A',
					change_type: 'edit' as const,
					scope: 'line' as const,
					field_name: '含税单价',
					item_code: 'MAT-01',
					item_name: 'Resin A',
					line_no: '1',
					before_value: '10.00',
					after_value: '10.50',
					reason: 'Revised margin to 10.50 CNY/kg',
					commercial: true
				},
				{
					id: 'am-1',
					version: '001',
					changed_on: PlainDate.make('2026-10-05'),
					changed_by: 'Clerk A',
					change_type: 'edit' as const,
					scope: 'line' as const,
					field_name: '数量',
					item_code: 'MAT-01',
					item_name: 'Resin A',
					line_no: '1',
					before_value: '100',
					after_value: '120',
					reason: 'Revised margin to 10.50 CNY/kg',
					commercial: false
				}
			],
			transactions: [
				{
					id: TX_DEL,
					kind: 'delivery' as const,
					reference: 'DO-001',
					status: 'issued' as const,
					issued_on: PlainDate.make('2026-10-10'),
					due_on: null,
					total: null,
					currency: 'CNY',
					credit_check: 'released' as const,
					source_updated_at: Instant.make('2026-10-10T10:00:00Z'),
					items: [{ quantity: '120', unit: 'kg' }]
				},
				{
					id: TX_RET,
					kind: 'delivery' as const,
					reference: 'DO-RET-001',
					status: 'issued' as const,
					issued_on: PlainDate.make('2026-10-15'),
					due_on: null,
					total: null,
					currency: 'CNY',
					credit_check: null,
					source_updated_at: Instant.make('2026-10-15T10:00:00Z'),
					items: [{ quantity: '-20', unit: 'kg' }]
				},
				{
					id: TX_INV,
					kind: 'invoice' as const,
					reference: 'INV-001',
					status: 'issued' as const,
					issued_on: PlainDate.make('2026-10-12'),
					due_on: PlainDate.make('2026-11-12'),
					total: '1200.00',
					currency: 'CNY',
					credit_check: null,
					source_updated_at: Instant.make('2026-10-12T10:00:00Z'),
					items: [{ quantity: '120', unit: 'kg' }]
				},
				{
					id: TX_CN,
					kind: 'invoice' as const,
					reference: 'CN-001',
					status: 'issued' as const,
					issued_on: PlainDate.make('2026-10-16'),
					due_on: PlainDate.make('2026-10-16'),
					total: '-200.00',
					currency: 'CNY',
					credit_check: null,
					source_updated_at: Instant.make('2026-10-16T10:00:00Z'),
					items: [{ quantity: '-20', unit: 'kg' }]
				}
			],
			payments: [
				{
					id: PAY_RCP,
					kind: 'receipt' as const,
					reference: 'RCP-001/1',
					offset_against: null,
					settled_on: PlainDate.make('2026-10-20'),
					amount: '1000.00',
					currency: 'CNY',
					invoice: TX_INV,
					active: true
				},
				{
					id: PAY_OFF_INV,
					kind: 'offset' as const,
					reference: 'INV-001/2',
					offset_against: 'CN-001',
					settled_on: PlainDate.make('2026-10-22'),
					amount: '200.00',
					currency: 'CNY',
					invoice: TX_INV,
					active: true
				},
				{
					id: PAY_OFF_CN,
					kind: 'offset' as const,
					reference: 'CN-001/2',
					offset_against: 'INV-001',
					settled_on: PlainDate.make('2026-10-22'),
					amount: '-200.00',
					currency: 'CNY',
					invoice: TX_CN,
					active: true
				}
			],
			creditReleases: [
				{
					id: CR_1,
					bill_number: 'DO-001',
					bill_on: PlainDate.make('2026-10-09'),
					status: 'released',
					route: 'one_time' as const,
					released_by: 'CRC Officer',
					released_at: Instant.make('2026-10-10T07:00:00Z'),
					observed_at: Instant.make('2026-10-09T09:00:00Z'),
					block_reasons: ['over_limit', 'overdue']
				},
				{
					id: CR_2,
					bill_number: 'DO-002',
					bill_on: PlainDate.make('2026-10-11'),
					status: 'cleared',
					route: null,
					released_by: null,
					released_at: Instant.make('2026-10-11T15:00:00Z'),
					observed_at: Instant.make('2026-10-11T09:00:00Z'),
					block_reasons: ['overdue']
				},
				{
					id: CR_3,
					bill_number: 'DO-003',
					bill_on: PlainDate.make('2026-10-12'),
					status: 'withdrawn',
					route: 'one_time' as const,
					released_by: null,
					released_at: null,
					observed_at: Instant.make('2026-10-12T09:00:00Z'),
					block_reasons: ['over_limit']
				}
			],
			activities: [
				{
					id: ACT_1,
					title: 'Confirm warehouse pickup',
					kind: 'call' as const,
					due_on: PlainDate.make('2026-10-08'),
					done: true,
					notes: 'Carrier confirmed morning slot'
				}
			],
			files: [
				{
					id: FILE_1,
					title: 'Signed sales contract',
					created_at: Instant.make('2026-10-03T12:00:00Z')
				}
			]
		};

		const commercialAsc = buildOrderHistory({ ...baseInput, commercial: true, direction: 'asc' });
		const categories = new Set(commercialAsc.map((e) => e.category));
		expect(categories).toEqual(
			new Set([
				'lifecycle',
				'amendment',
				'fulfillment',
				'credit',
				'billing',
				'settlement',
				'activity',
				'file'
			])
		);
		const amendment = commercialAsc.find((e) => e.category === 'amendment');
		expect(amendment?.category === 'amendment' && amendment.diffs.length).toBe(2);
		const receipt = commercialAsc.find((e) => e.category === 'settlement' && e.kind === 'receipt');
		expect(receipt?.category === 'settlement' && receipt.invoiceReference).toBe('INV-001');
		const ret = commercialAsc.find((e) => e.category === 'fulfillment' && e.kind === 'return');
		expect(ret?.category === 'fulfillment' && ret.quantity).toBe('-20');
		// Order close date accounts for settlements posted after the last invoice
		const closed = commercialAsc.find(
			(e) => e.category === 'lifecycle' && e.kind === 'order_closed'
		);
		expect(closed?.date).toBe(PlainDate.make('2026-10-22'));
		// All 7 credit release statuses preserve their exact status (cleared / withdrawn never collapse to blocked)
		const creditStatuses = commercialAsc
			.filter((e) => e.category === 'credit')
			.map((e) => (e.category === 'credit' ? e.status : null));
		expect(creditStatuses).toEqual(['released', 'cleared', 'withdrawn']);

		// Logistics viewer NEVER sees billing, settlement, files, commercial diffs, or commercial reason prose
		const logisticsTransactions = [
			{
				id: TX_DEL,
				kind: 'delivery' as const,
				reference: 'DO-001',
				status: 'issued' as const,
				credit_check: 'released' as const,
				source_updated_at: Instant.make('2026-10-10T10:00:00Z')
			}
		];
		const logisticsHistory = buildOrderHistory({
			...baseInput,
			transactions: logisticsTransactions,
			commercial: false
		});
		expect(
			logisticsHistory.some(
				(e) => e.category === 'billing' || e.category === 'settlement' || e.category === 'file'
			)
		).toBe(false);
		const logisticsAmend = logisticsHistory.find((e) => e.category === 'amendment');
		expect(logisticsAmend?.category === 'amendment' && logisticsAmend.diffs.length).toBe(1);
		expect(logisticsAmend?.category === 'amendment' && logisticsAmend.diffs[0]?.field_name).toBe(
			'数量'
		);
		expect(logisticsAmend?.category === 'amendment' && logisticsAmend.diffs[0]?.reason).toBeNull();

		// Fallback header amendment milestone appears when ICOrderAlter rows have not synced yet
		const fallbackHistory = buildOrderHistory({
			...baseInput,
			amendments: [],
			commercial: true
		});
		const headerAmend = fallbackHistory.find((e) => e.category === 'amendment');
		expect(headerAmend?.category === 'amendment' && headerAmend.version).toBe('001');
		expect(headerAmend?.date).toBe(PlainDate.make('2026-10-05'));
	});

	test('reconciles order financial ledger with invoices, credit notes, voided invoices, and mixed currencies', () => {
		const { summary, rows } = buildOrderFinancialLedger({
			orderCurrency: 'CNY',
			orderTotal: '1000.00',
			transactions: [
				{
					id: TX_INV,
					kind: 'invoice',
					reference: 'INV-001',
					status: 'issued',
					issued_on: PlainDate.make('2026-10-12'),
					due_on: PlainDate.make('2026-11-12'),
					total: '1200.00',
					currency: 'CNY',
					credit_check: null,
					source_updated_at: Instant.make('2026-10-12T10:00:00Z'),
					items: null
				},
				{
					id: TX_CN,
					kind: 'invoice',
					reference: 'CN-001',
					status: 'issued',
					issued_on: PlainDate.make('2026-10-16'),
					due_on: PlainDate.make('2026-10-16'),
					total: '-200.00',
					currency: 'CNY',
					credit_check: null,
					source_updated_at: Instant.make('2026-10-16T10:00:00Z'),
					items: null
				},
				{
					id: TX_VOID,
					kind: 'invoice',
					reference: 'INV-VOID',
					status: 'void',
					issued_on: PlainDate.make('2026-10-11'),
					due_on: null,
					total: '500.00',
					currency: 'CNY',
					credit_check: null,
					source_updated_at: Instant.make('2026-10-11T10:00:00Z'),
					items: null
				}
			],
			payments: [
				{
					id: PAY_RCP,
					kind: 'receipt',
					reference: 'RCP-001/1',
					offset_against: null,
					settled_on: PlainDate.make('2026-10-20'),
					amount: '1000.00',
					currency: 'CNY',
					invoice: TX_INV,
					active: true
				},
				{
					id: PAY_OFF_INV,
					kind: 'offset',
					reference: 'INV-001/2',
					offset_against: 'CN-001',
					settled_on: PlainDate.make('2026-10-22'),
					amount: '200.00',
					currency: 'CNY',
					invoice: TX_INV,
					active: true
				},
				{
					id: PAY_OFF_CN,
					kind: 'offset',
					reference: 'CN-001/2',
					offset_against: 'INV-001',
					settled_on: PlainDate.make('2026-10-22'),
					amount: '-200.00',
					currency: 'CNY',
					invoice: TX_CN,
					active: true
				},
				{
					id: PAY_VOID,
					kind: 'receipt',
					reference: 'RCP-VOID',
					offset_against: null,
					settled_on: PlainDate.make('2026-10-12'),
					amount: '500.00',
					currency: 'CNY',
					invoice: TX_VOID,
					active: true
				}
			]
		});

		// Voided invoice and its payment are excluded from net totals
		expect(summary.hasForeignCurrency).toBe(false);
		expect(summary.invoicedGross).toBe('1200.00');
		expect(summary.creditNotes).toBe('200.00');
		expect(summary.invoicedNet).toBe('1000.00');
		expect(summary.cashSettled).toBe('1000.00');
		expect(summary.offsets).toBe('0.00');
		expect(summary.totalSettled).toBe('1000.00');
		expect(summary.openBalance).toBe('0.00');

		const invRow = rows.find((r) => r.rowKind === 'invoice' && r.reference === 'INV-001');
		const cnRow = rows.find((r) => r.rowKind === 'credit_note');
		const rcpRow = rows.find((r) => r.reference === 'RCP-001/1');
		expect(invRow?.open).toBe('0.00');
		expect(cnRow?.open).toBe('0.00');
		expect(rcpRow?.linkedInvoiceReference).toBe('INV-001');
		// an offset reads as the document it settled the invoice against
		expect(
			rows
				.filter((r) => r.rowKind === 'offset')
				.map((r) => [r.reference, r.linkedInvoiceReference, r.amount])
				.toSorted()
		).toEqual([
			['CN-001', 'INV-001', '200.00'],
			['INV-001', 'CN-001', '-200.00']
		]);

		// Mixed currencies format with their own minor units and do not pollute orderCurrency totals
		const mixed = buildOrderFinancialLedger({
			orderCurrency: 'CNY',
			orderTotal: '1000.00',
			transactions: [
				{
					id: TX_JPY,
					kind: 'invoice',
					reference: 'INV-JPY',
					status: 'issued',
					issued_on: PlainDate.make('2026-10-12'),
					due_on: null,
					total: '15000',
					currency: 'JPY',
					credit_check: null,
					source_updated_at: Instant.make('2026-10-12T10:00:00Z'),
					items: null
				}
			],
			payments: [
				{
					id: PAY_JPY,
					kind: 'receipt',
					reference: 'RCP-JPY',
					offset_against: null,
					settled_on: PlainDate.make('2026-10-14'),
					amount: '5000',
					currency: 'JPY',
					invoice: TX_JPY,
					active: true
				}
			]
		});
		expect(mixed.summary.hasForeignCurrency).toBe(true);
		expect(mixed.summary.invoicedNet).toBe('0.00');
		const jpyInv = mixed.rows.find((r) => r.reference === 'INV-JPY');
		expect(jpyInv?.amount).toBe('15000');
		expect(jpyInv?.open).toBe('10000');
	});
});
