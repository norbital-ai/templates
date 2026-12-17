import { describe, expect, test } from 'vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { fixtureId } from './test-runtime.js';
import {
	buildOrderFinancialLedger,
	isCommercialAmendmentField
} from '../src/data/model/orders/order-history.js';

const TX_INV = fixtureId('transactions', 'tx-inv-1');
const TX_CN = fixtureId('transactions', 'tx-cn-1');
const TX_VOID = fixtureId('transactions', 'tx-void-1');
const TX_JPY = fixtureId('transactions', 'tx-jpy-1');
const PAY_RCP = fixtureId('source_payments', 'pay-rcp-1');
const PAY_OFF_INV = fixtureId('source_payments', 'pay-off-inv-1');
const PAY_OFF_CN = fixtureId('source_payments', 'pay-off-cn-1');
const PAY_VOID = fixtureId('source_payments', 'pay-void-1');
const PAY_JPY = fixtureId('source_payments', 'pay-jpy-1');

describe('Kingdee amendment fields & order ledger', () => {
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
