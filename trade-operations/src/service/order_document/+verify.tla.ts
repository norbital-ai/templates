// Direct-import formal verification of `./+service.ts` (`templateKind`, `selectPublishedTemplate`, `printAmounts`, `batchDates`, `renderPrintLayoutHtml`, `buildPrintValues`, `prepareOrderDocument`).
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import type { FileRef } from '@norbital-ai/fuselage';
import type { Terms } from '../commercial/+service.js';
import {
	batchDates,
	buildPrintValues,
	formatPaymentMethod,
	prepareOrderDocument,
	printAmounts,
	renderPrintLayoutHtml,
	selectPublishedTemplate,
	templateKind,
	type OrderPreviewMode
} from './+service.ts';

type Direction = 'sales' | 'purchasing';
type UnitCase = 'kg' | 't' | 'box';
type Locale = 'en' | 'zh';
type LayoutCase = 'valid' | 'unknown_field' | 'nested_block';

let direction: Direction = 'sales';
let mode: OrderPreviewMode = 'contract';
let unitCase: UnitCase = 'kg';
let taxInclusive = false;
let locale: Locale = 'en';
let layoutCase: LayoutCase = 'valid';

export function setPricingCase(u: UnitCase, inc: boolean, l: Locale) {
	direction = 'sales';
	mode = 'contract';
	unitCase = u;
	taxInclusive = inc;
	locale = l;
	layoutCase = 'valid';
}

export function setDocumentModeCase(dir: Direction, m: OrderPreviewMode, lc: LayoutCase) {
	direction = dir;
	mode = m;
	unitCase = 'kg';
	taxInclusive = false;
	locale = 'en';
	layoutCase = lc;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

const isTestFileRef = (raw: {
	readonly id: Id<'sys_file'>;
	readonly name: string;
	readonly mime: string;
}): raw is FileRef => raw.id.length > 0 && raw.name.length > 0 && raw.mime.length > 0;
const testFileRef = (id: string, name: string, mime: string): FileRef => {
	const ref = { id: testId<'sys_file'>(id), name, mime };
	if (!isTestFileRef(ref)) throw new RangeError('Empty test file ref');
	return ref;
};

/** Print amount conversions, tax grossing, batch dates, mustache block validation, and document selection/stamping stay exact. */
export function orderDocumentRulesSound() {
	const kind = templateKind(direction, mode);
	const expectedKind =
		mode === 'quotation'
			? 'quotation'
			: direction === 'purchasing'
				? 'purchase_contract'
				: 'sales_contract';
	if (kind !== expectedKind) return false;

	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const l2 = testId<'order_lines'>('l2');
	const p1 = testId<'products'>('p1');
	const pt1 = testId<'parties'>('pt1');
	const u1 = testId<'sys_user'>('u1');
	const g1 = testId<'order_groups'>('g1');
	const g2 = testId<'order_groups'>('g2');
	const tplId = testId<'document_templates'>('tpl1');
	const stampFile = testFileRef('stamp1', 'stamp.png', 'image/png');
	const layoutFile = testFileRef('layout1', 'layout.html', 'text/html');
	const orderedOn = PlainDate.make('2026-06-15');
	const delivery1 = PlainDate.make('2026-06-20');
	const delivery2 = PlainDate.make('2026-06-25');
	const created1 = Instant.make('2026-06-15T08:00:00.000Z');
	const created2 = Instant.make('2026-06-15T09:00:00.000Z');

	const templates = [
		{
			id: tplId,
			kind,
			locale: 'zh' as const,
			status: 'published' as const,
			version: '2',
			title: 'Contract',
			body: '{reference}\n{agreement}',
			print_layout: layoutFile,
			letterhead: null,
			contract_stamp: stampFile
		}
	];

	// Foreign trade requests 'en', which falls back to published 'zh' template when 'en' is absent.
	const trade = locale === 'en' ? ({ kind: 'foreign' } as const) : ({ kind: 'domestic' } as const);
	const picked = selectPublishedTemplate(templates, direction, trade, mode);
	if (!picked || picked.template.id !== tplId || picked.kind !== kind) return false;

	const unit = unitCase === 'kg' ? 'kg' : unitCase === 't' ? '吨' : 'box';
	const quantity = unitCase === 'kg' ? '1500' : unitCase === 't' ? '1.5' : '10';
	const unitPrice = unitCase === 'kg' ? '10.00' : '10000.00';

	const seal: Terms = {
		order_id: o1,
		warehouse: '',
		party_code: 'C01',
		party_name: 'Acme',
		direction,
		currency: 'CNY',
		tax_inclusive: taxInclusive,
		valid_until: PlainDate.make('2026-09-15'),
		payment_terms: 'Net 30',
		payment_time: '',
		shipping_terms: '',
		packaging: 'Bag',
		delivery_on: delivery1,
		contact: { name: 'Bob', phone: '123', email: 'b@x.test' },
		party_order_no: 'PO-9',
		delivery_address: 'Port',
		contract_remarks: '',
		contract_version: '2',
		lines: [
			{
				id: l1,
				product: p1,
				product_code: 'SKU-1',
				product_name: 'Resin A',
				unit,
				quantity,
				unit_price: unitPrice,
				discount_pct: '0',
				tax_rate: '13',
				net: '15000.00',
				tax: '1950.00',
				total: '16950.00',
				floor_net: ''
			}
		],
		net: '15000.00',
		tax: '1950.00',
		total: '16950.00'
	};

	const amounts = printAmounts(seal, locale, '¥');
	const firstLine = amounts.lines[0];
	if (!firstLine) return false;
	if (amounts.fields.currency_symbol !== '¥') return false;
	if (amounts.fields.total_grouped !== '16,950.00') return false;
	if (amounts.fields.total_cny_words !== '壹万陆仟玖佰伍拾元整') return false;
	if (unitCase === 'kg') {
		if (amounts.fields.quantity_tonnes !== '1.500') return false;
		if (firstLine.quantity_display !== '1.5') return false;
		if (firstLine.unit_export !== 'KGS') return false;
		if (firstLine.unit_display !== (locale === 'zh' ? '吨' : 'MT')) return false;
		if (firstLine.unit_price_display !== '10,000.00') return false;
		const expectedGross = taxInclusive ? '10.00' : '11.30';
		const expectedGrossPerTonne = taxInclusive ? '10,000.00' : '11,300.00';
		if (
			firstLine.gross_unit_price !== expectedGross ||
			firstLine.gross_unit_price_per_tonne !== expectedGrossPerTonne
		)
			return false;
	} else if (unitCase === 't') {
		if (amounts.fields.quantity_tonnes !== '1.500' || firstLine.unit_export !== 'MT') return false;
		if (firstLine.unit_display !== (locale === 'zh' ? '吨' : 'MT')) return false;
	} else {
		if (amounts.fields.quantity_tonnes !== '' || firstLine.gross_unit_price_per_tonne !== '')
			return false;
	}

	const singleBatch = batchDates(
		[{ id: g1, estimated_delivery_date: delivery1 }],
		[{ group: g1, quantity: '1500', unit: 'kg' }],
		locale
	);
	if (singleBatch !== null) return false;
	const multiBatch = batchDates(
		[
			{ id: g1, estimated_delivery_date: delivery1 },
			{ id: g2, estimated_delivery_date: delivery2 }
		],
		[
			{ group: g1, quantity: '1500', unit: 'kg' },
			{ group: g2, quantity: '2000', unit: 'kg' }
		],
		locale
	);
	if (multiBatch === null || !multiBatch.includes('1.5') || !multiBatch.includes('2')) return false;

	const layoutSource =
		layoutCase === 'valid'
			? '<p>{{reference}}</p>{{#lines}}<span>{{product}}</span>{{/lines}}'
			: layoutCase === 'unknown_field'
				? '<p>{{nonexistent}}</p>'
				: '{{#lines}}{{#lines}}x{{/lines}}{{/lines}}';
	const rendered = renderPrintLayoutHtml(layoutSource, { reference: 'SO-1' }, [
		{ product: 'Resin <A>' }
	]);
	if (layoutCase === 'valid') {
		if (!rendered.ok || rendered.html !== '<p>SO-1</p><span>Resin &lt;A&gt;</span>') return false;
	} else if (rendered.ok) {
		return false;
	}

	if (
		formatPaymentMethod('wire_transfer', 'zh') !== '电汇' ||
		formatPaymentMethod('wire_or_acceptance', 'en') !== 'Wire transfer or acceptance' ||
		formatPaymentMethod(null, 'zh') !== ''
	)
		return false;
	const prepared = prepareOrderDocument(
		{
			orders: {
				rows: [
					{
						id: o1,
						revision: 1,
						number: 'SO-1',
						direction,
						party: {
							id: pt1,
							revision: 1,
							name: 'Acme',
							external_code: 'EXT-C1',
							source_number: 'C01',
							address: 'Port',
							phone: '555'
						},
						warehouse: null,
						currency: 'CNY',
						ordered_on: orderedOn,
						estimated_delivery_date: delivery1,
						tax_inclusive: taxInclusive,
						payment_method: 'wire_transfer',
						order_source: 'sales_contract',
						trade,
						party_order_no: 'PO-9',
						delivery_address: 'Port',
						payment_time: null,
						contract_remarks: null,
						owner: u1,
						logistics_handler: null,
						payment_terms: { id: testId<'settlements'>('st1'), revision: 1, name: 'Net 30' },
						contact: {
							id: testId<'contacts'>('ct1'),
							revision: 1,
							name: 'Bob',
							phone: '123',
							email: 'b@x.test'
						},
						groups: [
							{ id: g2, revision: 1, estimated_delivery_date: delivery2 },
							{ id: g1, revision: 1, estimated_delivery_date: delivery1 }
						],
						lines: [
							{
								id: l2,
								revision: 1,
								order: o1,
								group: g2,
								batch_sequence: null,
								line_key: 'k2',
								currency: 'CNY',
								product: {
									id: p1,
									revision: 1,
									source_number: 'SKU-1',
									brand: { id: testId<'brands'>('b1'), revision: 1, name: 'BrandA' },
									brand_en: 'BrandA',
									producing_area: 'SG'
								},
								packaging: { id: testId<'packagings'>('pk1'), revision: 1, name: 'Bag' },
								source_entry_id: null,
								product_code: 'KD-INTERNAL',
								product_name: 'Resin A',
								product_spec: null,
								unit,
								quantity,
								shipped_quantity: '0',
								line_closed: false,
								open_qty: quantity,
								remaining_quantity: quantity,
								reserved: '0',
								unit_price: unitPrice,
								discount_pct: '0',
								tax_rate: '13',
								net: '15000.00',
								tax: '1950.00',
								total: '16950.00',
								floor_net: null,
								floor_on: null,
								purchase_order: null,
								purchase_order_line: null,
								purchase_order_no: null,
								created_at: created2,
								created_by: null,
								updated_at: created2,
								updated_by: null
							},
							{
								id: l1,
								revision: 1,
								order: o1,
								group: g1,
								batch_sequence: null,
								line_key: 'k1',
								currency: 'CNY',
								product: {
									id: p1,
									revision: 1,
									source_number: 'SKU-1',
									brand: { id: testId<'brands'>('b1'), revision: 1, name: 'BrandA' },
									brand_en: 'BrandA',
									producing_area: 'SG'
								},
								packaging: { id: testId<'packagings'>('pk1'), revision: 1, name: 'Bag' },
								source_entry_id: null,
								product_code: 'KD-INTERNAL',
								product_name: 'Resin A',
								product_spec: null,
								unit,
								quantity,
								shipped_quantity: '0',
								line_closed: false,
								open_qty: quantity,
								remaining_quantity: quantity,
								reserved: '0',
								unit_price: unitPrice,
								discount_pct: '0',
								tax_rate: '13',
								net: '15000.00',
								tax: '1950.00',
								total: '16950.00',
								floor_net: null,
								floor_on: null,
								purchase_order: null,
								purchase_order_line: null,
								purchase_order_no: null,
								created_at: created1,
								created_by: null,
								updated_at: created1,
								updated_by: null
							}
						]
					}
				]
			},
			document_templates: { rows: templates },
			commercial_settings: { rows: [{ validity_months: 3 }] },
			sys_user: { rows: [{ id: u1, name: 'Alice' }] }
		},
		o1,
		mode
	);
	if (!prepared.ok) return false;
	// Purchase contract never carries the seller's stamp; sales/quotation carries it.
	if ((prepared.stamp === null) !== (kind === 'purchase_contract')) return false;
	// Lines are sorted deterministically by created_at (l1 before l2), and SKU uses source_number.
	if (prepared.terms.lines[0]?.id !== l1 || prepared.terms.lines[0]?.product_code !== 'SKU-1')
		return false;

	const built = buildPrintValues(
		prepared.template,
		prepared.terms,
		prepared.reference,
		prepared.orderedOn,
		'agreement',
		'terms',
		prepared.context,
		'¥'
	);
	const builtCustom = buildPrintValues(
		prepared.template,
		{ ...prepared.terms, payment_time: '2026-12-30' },
		prepared.reference,
		prepared.orderedOn,
		'agreement',
		'terms',
		prepared.context,
		'¥'
	);
	return (
		built !== null &&
		built.fields.owner === 'Alice' &&
		built.fields.payment_time === '' &&
		builtCustom?.fields.payment_time === '2026-12-30' &&
		built.lines.length === 2 &&
		built.lines[0]?.brand === 'BrandA'
	);
}
