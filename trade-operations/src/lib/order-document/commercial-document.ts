import { Schema } from 'effect';
import type { Row } from '@norbital-ai/fuselage';
import type { Terms } from '../../service/commercial/+service.js';
import { escape, paragraphs } from '../../service/document/+service.js';
import { currencyDigits } from '../../service/quantities/+service.js';

/** Decimal text as the numeric literal `Intl.NumberFormat` formats at full precision; anything else throws. */
export const numeric = Schema.decodeUnknownSync(Schema.TemplateLiteral([Schema.Number]));
export { escape, paragraphs };

type Locale = Row<'document_templates'>['locale'];

const labels = {
	en: {
		reference: 'Reference',
		date: 'Order date',
		delivery: 'Estimated delivery date',
		customer: 'Customer',
		supplier: 'Supplier',
		currency: 'Currency',
		inclusive: 'Unit prices include VAT',
		exclusive: 'Unit prices exclude VAT',
		validity: 'Valid until',
		payment: 'Payment terms',
		paymentMethod: 'Payment method',
		shipping: 'Shipping terms',
		remarks: 'Contract remarks',
		product: 'Product',
		quantity: 'Quantity',
		unitPrice: 'Unit price',
		discount: 'Discount',
		vat: 'VAT rate',
		amount: 'Line total',
		net: 'Subtotal before VAT',
		tax: 'VAT',
		total: 'Total including VAT'
	},
	zh: {
		reference: '单据编号',
		date: '订单日期',
		delivery: '预计交货日期',
		customer: '客户',
		supplier: '供应商',
		currency: '币种',
		inclusive: '单价含税',
		exclusive: '单价未税',
		validity: '有效期至',
		payment: '付款条件',
		paymentMethod: '付款方式',
		shipping: '贸易条款',
		remarks: '合同备注',
		product: '产品',
		quantity: '数量',
		unitPrice: '单价',
		discount: '折扣',
		vat: '税率',
		amount: '价税合计',
		net: '未税合计',
		tax: '税额',
		total: '价税合计'
	}
} as const;

/** The published table layout projects only customer-facing order terms. */
export function commercialDocument(
	seal: Terms,
	locale: Locale,
	reference: string,
	date: string,
	paymentMethod?: string
) {
	const label = labels[locale];
	const parties = seal.direction === 'purchasing' ? label.supplier : label.customer;
	const estimatedDelivery = seal.delivery_on
		? locale === 'zh'
			? `${seal.delivery_on} 左右`
			: `Approx. ${seal.delivery_on}`
		: '';
	const terms = [
		[label.reference, reference],
		[label.date, date],
		[label.delivery, estimatedDelivery],
		[parties, seal.party_name],
		[label.currency, seal.currency],
		[label.validity, seal.valid_until],
		[label.payment, seal.payment_terms],
		[label.paymentMethod, paymentMethod],
		[label.shipping, seal.shipping_terms],
		[label.remarks, seal.contract_remarks]
	].filter(([, value]) => value);
	const taxBasis = seal.tax_inclusive ? label.inclusive : label.exclusive;
	const columns = [
		label.product,
		label.quantity,
		label.unitPrice,
		label.discount,
		label.vat,
		label.amount
	];
	// fuselage-check:allow intl-per-call -- once per document: its places follow its currency
	const amount = new Intl.NumberFormat('en', {
		useGrouping: false,
		minimumFractionDigits: currencyDigits(seal.currency),
		maximumFractionDigits: 100
	});
	const lines = seal.lines.map((line) => ({
		product: [line.product_name, line.product_code, line.product_spec].filter(Boolean).join(' · '),
		numeric: [
			`${line.quantity} ${line.unit}`,
			amount.format(numeric(line.unit_price)),
			`${line.discount_pct}%`,
			`${line.tax_rate}%`,
			amount.format(numeric(line.total))
		]
	}));
	const totals = [
		[label.net, amount.format(numeric(seal.net))],
		[label.tax, amount.format(numeric(seal.tax))],
		[label.total, `${amount.format(numeric(seal.total))} ${seal.currency}`]
	];
	const text = [
		...terms.map(([key, value]) => `${key}: ${value}`),
		taxBasis,
		columns.join(' | '),
		...lines.map(({ product, numeric }) => [product, ...numeric].join(' | ')),
		...totals.map(([key, value]) => `${key}: ${value}`)
	].join('\n');
	const html = `
		<div class="terms">${terms.map(([key, value]) => `<p><strong>${key}:</strong> ${escape(value ?? '')}</p>`).join('')}</div>
		<p class="tax-basis">${taxBasis}</p>
		<table class="items" cellspacing="0" cellpadding="5">
			<colgroup><col style="width:36%"><col style="width:13%"><col style="width:14%"><col style="width:11%"><col style="width:11%"><col style="width:15%"></colgroup>
			<thead><tr>${columns.map((column, index) => `<th scope="col" class="${index ? 'number' : ''}">${column}</th>`).join('')}</tr></thead>
			<tbody>${lines.map(({ product, numeric }) => `<tr><td>${escape(product)}</td>${numeric.map((value) => `<td class="number">${escape(value)}</td>`).join('')}</tr>`).join('')}</tbody>
		</table>
		<table class="totals" cellspacing="0" cellpadding="5">
			<tbody>${totals.map(([key, value]) => `<tr><th scope="row">${key}</th><td class="number">${escape(value ?? '')}</td></tr>`).join('')}</tbody>
		</table>`;
	return { text, html };
}
