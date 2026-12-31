// Pure zero-runtime-dep commercial document pricing, kg/tonne print conversions, batch-date aggregation, mustache layout rendering, and document-model selection service.
import {
	DECIMAL_ZERO,
	addDecimal,
	formatDecimalFixed,
	formatDecimalPlain,
	mulDecimal,
	parseDecimalUnsafe,
	roundDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { QueryRow, Row } from '@norbital-ai/fuselage';
import { snapshot, type Terms } from '../commercial/+service.js';
import {
	cnyInWords,
	contractKind,
	currentTemplate,
	documentTemplateProblem,
	escape,
	type DocumentKind
} from '../document/+service.js';
import { orderLocale } from '../order_trade/+service.js';
import { DEFAULT_VALIDITY_MONTHS, paymentTiming } from '../period/+service.js';
import {
	KILOGRAMS,
	TONNES,
	currencyDigits,
	displayUnit,
	qtyToDisplay
} from '../quantities/+service.js';

const ONE: ScaledDecimal = { value: 1n, scale: 0 };
const THOUSAND: ScaledDecimal = { value: 1000n, scale: 0 };
const MILLI: ScaledDecimal = { value: 1n, scale: 3 };
const CENTI: ScaledDecimal = { value: 1n, scale: 2 };

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A decimal string with its integer part comma-grouped and its fraction kept as written. */
const groupDigits = (value: string): string => {
	const negative = value.startsWith('-');
	const unsigned = negative ? value.slice(1) : value;
	const dot = unsigned.indexOf('.');
	const whole = dot === -1 ? unsigned : unsigned.slice(0, dot);
	const fraction = dot === -1 ? '' : unsigned.slice(dot);
	return `${negative ? '-' : ''}${whole.replace(/\B(?=(\d{3})+$)/g, ',')}${fraction}`;
};

/** Formats a decimal with no trailing fractional zeros and comma-grouped integer part. */
const formatGroupedPlain = (value: ScaledDecimal): string => groupDigits(formatDecimalPlain(value));

/** Formats a decimal with at least `minDigits` fractional places, preserving any further non-zero places. */
const formatMinDigits = (value: ScaledDecimal, minDigits: number, grouped: boolean): string => {
	const plain = formatDecimalPlain(value);
	const dot = plain.indexOf('.');
	const whole = dot === -1 ? plain : plain.slice(0, dot);
	const fraction = dot === -1 ? '' : plain.slice(dot + 1);
	const padded =
		minDigits > 0 && fraction.length < minDigits ? fraction.padEnd(minDigits, '0') : fraction;
	const shownWhole = grouped ? groupDigits(whole) : whole;
	return padded.length > 0 ? `${shownWhole}.${padded}` : shownWhole;
};

const sumDecimals = (values: readonly ScaledDecimal[]): ScaledDecimal => {
	let total: ScaledDecimal = DECIMAL_ZERO;
	for (const value of values) total = addDecimal(total, value);
	return total;
};

type DocumentTemplate = Row<'document_templates'>;

/** Which commercial document the user explicitly chose to preview (`quotation` or `contract`), untethered from Kingdee link state. */
export type OrderPreviewMode = 'quotation' | 'contract';

export type PrintFields = Readonly<Record<string, string>>;

export type PrintContext = {
	readonly owner: string;
	readonly logistics_handler: string;
	readonly party_address: string;
	readonly party_phone: string;
	readonly payment_method?: string;
	/** Each delivery date with its quantity, where the order ships in several batches. */
	readonly batch_dates: string | null;
	readonly products: ReadonlyMap<
		string,
		{ readonly brand: string; readonly brand_en: string; readonly producing_area: string }
	>;
};

const PAYMENT_METHOD_LABEL: Readonly<
	Record<NonNullable<Row<'orders'>['payment_method']>, { readonly en: string; readonly zh: string }>
> = {
	wire_transfer: { en: 'Wire transfer', zh: '电汇' },
	acceptance: { en: 'Acceptance draft', zh: '承兑' },
	wire_and_acceptance: { en: 'Wire transfer & acceptance', zh: '电汇和承兑' },
	wire_or_acceptance: { en: 'Wire transfer or acceptance', zh: '电汇或承兑' }
};

/** Formats an order's optional settlement instrument (`payment_method`) in the document template's locale. */
export const formatPaymentMethod = (
	method: Row<'orders'>['payment_method'] | null | undefined,
	locale: DocumentTemplate['locale']
): string => (method ? PAYMENT_METHOD_LABEL[method][locale] : '');

export type PrintLayoutResult =
	{ readonly ok: true; readonly html: string } | { readonly ok: false; readonly message: string };

/** Maps order direction + preview mode to its document template kind. */
export const templateKind = (
	direction: Row<'orders'>['direction'],
	mode: OrderPreviewMode
): DocumentKind => (mode === 'quotation' ? 'quotation' : contractKind(direction));

/** Picks the newest published template for the order's kind and trade locale, falling back to the alternate locale. */
export function selectPublishedTemplate<
	T extends Pick<DocumentTemplate, 'id' | 'kind' | 'locale' | 'status' | 'version'>
>(
	templates: readonly T[],
	direction: Row<'orders'>['direction'],
	trade: Row<'orders'>['trade'],
	mode: OrderPreviewMode
): { readonly kind: DocumentKind; readonly template: T } | null {
	const kind = templateKind(direction, mode);
	const locale = orderLocale(trade);
	const template =
		currentTemplate(templates, kind, locale) ??
		currentTemplate(templates, kind, locale === 'zh' ? 'en' : 'zh');
	return template ? { kind, template } : null;
}

/** Exact decimal commercial amounts, kg-to-tonne quotation conversions, tax-gross rates, and totals for print layouts. */
export function printAmounts(seal: Terms, locale: 'en' | 'zh' = 'en', currencySymbol?: string) {
	const digits = currencyDigits(seal.currency);
	const lines = seal.lines.map((line, index) => {
		const unit = line.unit.trim().toLowerCase();
		// a quotation prints a kilogram line in tonnes: its quantity in tonnes and its price per tonne
		const kilogram = KILOGRAMS.has(unit);
		const price = parseDecimalUnsafe(line.unit_price);
		const perTonne = kilogram ? THOUSAND : TONNES.has(unit) ? ONE : null;
		const exportUnit = kilogram && unit !== 'kgs' ? 'KGS' : unit === '吨' ? 'MT' : line.unit;
		const quantity =
			perTonne === null
				? null
				: roundDecimal(
						kilogram
							? mulDecimal(parseDecimalUnsafe(line.quantity), MILLI)
							: parseDecimalUnsafe(line.quantity),
						3,
						'half-from-zero'
					);
		const gross = seal.tax_inclusive
			? price
			: mulDecimal(
					price,
					addDecimal(
						roundDecimal(mulDecimal(parseDecimalUnsafe(line.tax_rate), CENTI), 4, 'half-from-zero'),
						ONE
					)
				);
		return {
			line,
			index,
			kilogram,
			shownPrice: roundDecimal(kilogram ? mulDecimal(price, THOUSAND) : price, 2, 'half-from-zero'),
			quantity,
			exportUnit,
			gross,
			grossPerTonne: perTonne === null ? null : mulDecimal(gross, perTonne)
		};
	});
	return {
		fields: {
			currency_symbol: currencySymbol ?? seal.currency,
			quantity_grouped:
				lines.length && new Set(lines.map(({ exportUnit }) => exportUnit)).size === 1
					? formatGroupedPlain(
							sumDecimals(seal.lines.map((line) => parseDecimalUnsafe(line.quantity)))
						)
					: '',
			quantity_tonnes: lines.every(({ quantity }) => quantity !== null)
				? formatDecimalFixed(
						sumDecimals(lines.flatMap(({ quantity }) => (quantity === null ? [] : [quantity]))),
						3,
						'half-from-zero'
					)
				: '',
			total_cny_words: seal.currency === 'CNY' ? (cnyInWords(seal.total) ?? '') : '',
			total_grouped: formatMinDigits(parseDecimalUnsafe(seal.total), digits, true),
			net_grouped: formatMinDigits(parseDecimalUnsafe(seal.net), digits, true),
			tax_grouped: formatMinDigits(parseDecimalUnsafe(seal.tax), digits, true)
		},
		lines: lines.map(
			({ line, index, kilogram, shownPrice, quantity, exportUnit, gross, grossPerTonne }) => ({
				line,
				line_number: String(index + 1),
				quantity_display: groupDigits(
					kilogram
						? formatDecimalPlain(mulDecimal(parseDecimalUnsafe(line.quantity), MILLI))
						: line.quantity
				),
				unit_display:
					kilogram || line.unit.trim() === '吨' ? (locale === 'zh' ? '吨' : 'MT') : line.unit,
				unit_price_display: groupDigits(formatDecimalFixed(shownPrice, 2, 'half-from-zero')),
				// as Salesbridge printed its numeric(5,2) rate: 13.00
				tax_rate_display: formatDecimalFixed(
					parseDecimalUnsafe(line.tax_rate),
					2,
					'half-from-zero'
				),
				quantity_grouped: formatGroupedPlain(parseDecimalUnsafe(line.quantity)),
				unit_export: exportUnit,
				unit_price_grouped: formatMinDigits(parseDecimalUnsafe(line.unit_price), 2, true),
				quantity_tonnes: quantity ? formatDecimalFixed(quantity, 3, 'half-from-zero') : '',
				gross_unit_price: formatDecimalFixed(gross, 2, 'half-from-zero'),
				gross_unit_price_per_tonne: grossPerTonne
					? groupDigits(formatDecimalFixed(grossPerTonne, 2, 'half-from-zero'))
					: '',
				total_grouped: formatMinDigits(parseDecimalUnsafe(line.total), digits, true),
				net_grouped: formatMinDigits(parseDecimalUnsafe(line.net), digits, true),
				tax_grouped: formatMinDigits(parseDecimalUnsafe(line.tax), digits, true)
			})
		)
	};
}

/** `2026-12-04 (1,990 MT), 2026-12-11 (5 MT)`: what ships when, or `null` where the order ships on one date. */
export function batchDates(
	groups: readonly { readonly id: string; readonly estimated_delivery_date: string }[],
	lines: readonly {
		readonly group: string | null;
		readonly quantity: string;
		readonly unit: string;
	}[],
	locale: DocumentTemplate['locale']
): string | null {
	const dated = groups.flatMap((group) => {
		const own = lines.filter((line) => line.group === group.id);
		if (own.length === 0) return [];
		const units = new Map<string, ScaledDecimal>();
		for (const line of own)
			units.set(
				line.unit,
				addDecimal(units.get(line.unit) ?? DECIMAL_ZERO, parseDecimalUnsafe(line.quantity))
			);
		const amounts = [...units].map(([unit, total]) => {
			const plain = formatDecimalPlain(total);
			const shown = qtyToDisplay(plain, unit) ?? plain;
			return `${formatGroupedPlain(parseDecimalUnsafe(shown))} ${displayUnit(unit, locale) || unit}`;
		});
		return [
			locale === 'zh'
				? `${group.estimated_delivery_date}（${amounts.join('、')}）`
				: `${group.estimated_delivery_date} (${amounts.join(', ')})`
		];
	});
	return dated.length < 2 ? null : dated.join(locale === 'zh' ? '、' : ', ');
}

/** Renders a print layout with at most one matched `{{#lines}}...{{/lines}}` block and HTML-escaped mustache fields. */
export function renderPrintLayoutHtml(
	source: string,
	fields: PrintFields,
	lines: readonly PrintFields[]
): PrintLayoutResult {
	const sections = source.split(/\{\{#lines\}\}([\s\S]*?)\{\{\/lines\}\}/);
	if (sections.length > 3 || sections.some((part) => /\{\{[#/]/.test(part)))
		return { ok: false, message: 'Use one matched print line block' };
	const fill = (html: string, values: PrintFields): PrintLayoutResult => {
		let missing: string | null = null;
		const rendered = html.replace(/\{\{([a-z_][a-z0-9_]*)\}\}/g, (_, key: string) => {
			if (!Object.hasOwn(values, key)) {
				missing ??= key;
				return '';
			}
			return escape(values[key] ?? '');
		});
		return missing !== null
			? { ok: false, message: `Unknown print field: ${missing}` }
			: { ok: true, html: rendered };
	};
	const [head, block, tail] = sections;
	if (head !== undefined && block !== undefined && tail !== undefined) {
		const renderedHead = fill(head, fields);
		if (!renderedHead.ok) return renderedHead;
		const renderedLines: string[] = [];
		for (const line of lines) {
			const one = fill(block, { ...fields, ...line });
			if (!one.ok) return one;
			renderedLines.push(one.html);
		}
		const renderedTail = fill(tail, fields);
		if (!renderedTail.ok) return renderedTail;
		return { ok: true, html: renderedHead.html + renderedLines.join('') + renderedTail.html };
	}
	return fill(source, fields);
}

/** Assembles the mustache print fields and line rows for a layout template, or `null` when it has no `print_layout`. */
export function buildPrintValues(
	template: Pick<DocumentTemplate, 'print_layout' | 'locale' | 'title'>,
	seal: Terms,
	reference: string,
	date: string,
	agreement: string,
	termsText: string,
	context: PrintContext,
	currencySymbol?: string
) {
	if (!template.print_layout) return null;
	const amounts = printAmounts(seal, template.locale, currencySymbol);
	return {
		file: template.print_layout,
		fields: {
			...amounts.fields,
			title: template.title,
			reference,
			order_title: seal.party_name,
			party: seal.party_name,
			ordered_on: date,
			currency: seal.currency,
			valid_until: seal.valid_until,
			payment_terms: seal.payment_terms,
			payment_method: context.payment_method ?? '',
			payment_time: seal.payment_time,
			payment_timing: paymentTiming(seal.payment_terms),
			shipping_terms: seal.shipping_terms,
			packaging: seal.packaging,
			// a layout's own words for whom it names: the buyer on a sale, the supplier on a purchase
			buyer_contact: seal.contact.name,
			buyer_mobile: seal.contact.phone,
			buyer_email: seal.contact.email,
			customer_po_no: seal.party_order_no,
			delivery_address: seal.delivery_address,
			delivery_date: context.batch_dates ?? seal.delivery_on,
			contract_remarks: seal.contract_remarks,
			party_code: seal.party_code,
			party_address: context.party_address,
			party_phone: context.party_phone,
			owner: context.owner,
			logistics_handler: context.logistics_handler,
			terms: termsText.trim(),
			agreement,
			net: seal.net,
			tax: seal.tax,
			total: seal.total
		},
		lines: amounts.lines.map(({ line, ...amount }) => ({
			...amount,
			...(context.products.get(line.product) ?? { brand: '', brand_en: '', producing_area: '' }),
			product: line.product_name,
			product_code: line.product_code,
			product_spec: line.product_spec ?? '',
			unit: line.unit,
			quantity: line.quantity,
			unit_price: line.unit_price,
			discount: line.discount_pct,
			tax_rate: line.tax_rate,
			net: line.net,
			tax: line.tax,
			total: line.total
		}))
	};
}

export type OrderDocumentInput<
	T extends Pick<
		DocumentTemplate,
		| 'id'
		| 'kind'
		| 'locale'
		| 'status'
		| 'version'
		| 'title'
		| 'body'
		| 'print_layout'
		| 'letterhead'
		| 'contract_stamp'
	> = DocumentTemplate
> = {
	readonly orders: { readonly rows: readonly QueryRow<'orders', 'document'>[] };
	readonly document_templates: { readonly rows: readonly T[] };
	readonly commercial_settings: {
		readonly rows: readonly Pick<Row<'commercial_settings'>, 'validity_months'>[];
	};
	readonly sys_user: { readonly rows: readonly Pick<Row<'sys_user'>, 'id' | 'name'>[] };
};

export type PreparedOrderDocument<
	T extends Pick<
		DocumentTemplate,
		| 'id'
		| 'kind'
		| 'locale'
		| 'status'
		| 'version'
		| 'title'
		| 'body'
		| 'print_layout'
		| 'letterhead'
		| 'contract_stamp'
	> = DocumentTemplate
> =
	| { readonly ok: false; readonly message: string }
	| {
			readonly ok: true;
			readonly template: T;
			readonly terms: Terms;
			readonly reference: string;
			readonly orderedOn: string;
			readonly filename: string;
			readonly stamp: T['contract_stamp'];
			readonly letterhead: T['letterhead'];
			readonly context: PrintContext;
	  };

/** Pure document-model selection, completeness validation, snapshot construction, deterministic line order, and stamp rules. */
export function prepareOrderDocument<
	T extends Pick<
		DocumentTemplate,
		| 'id'
		| 'kind'
		| 'locale'
		| 'status'
		| 'version'
		| 'title'
		| 'body'
		| 'print_layout'
		| 'letterhead'
		| 'contract_stamp'
	>
>(
	answer: OrderDocumentInput<T>,
	id: Id<'orders'>,
	mode: OrderPreviewMode = 'contract'
): PreparedOrderDocument<T> {
	const order = answer.orders.rows.find((row) => row.id === id);
	if (!order) return { ok: false, message: 'Commercial document unavailable' };
	const reference = order.number;
	const selected = selectPublishedTemplate(
		answer.document_templates.rows,
		order.direction,
		order.trade,
		mode
	);
	if (!selected) return { ok: false, message: 'errors.document_layout_unpublished' };
	const { kind, template } = selected;
	const templateProblem = documentTemplateProblem(template.body);
	if (templateProblem !== null) return { ok: false, message: templateProblem };
	if (!order.party || !order.lines.length)
		return { ok: false, message: 'Draft document is incomplete' };
	const lines = order.lines.flatMap(({ product, packaging: _packaging, ...line }) =>
		// a customer or supplier reads the SKU's own code, never Kingdee's key for it
		product
			? [
					{
						...line,
						product: product.id,
						product_code: product.source_number ?? line.product_code
					}
				]
			: []
	);
	if (lines.length !== order.lines.length)
		return { ok: false, message: 'Draft document is incomplete' };
	// derive printed packaging from line-level Kingdee packaging selections
	const linePackagings = [
		...new Set(
			order.lines.map((line) => line.packaging?.name?.trim() ?? '').filter((name) => name !== '')
		)
	];
	const packaging = linePackagings.join(template.locale === 'zh' ? '、' : ', ');
	// documents list lines as they were entered; the snapshot keeps its own (id) order
	const entered = new Map(order.lines.map((line) => [line.id, line.created_at]));
	const validity = answer.commercial_settings.rows[0]?.validity_months ?? DEFAULT_VALIDITY_MONTHS;
	const sealed = snapshot(order, order.party, lines, template.version, validity, {
		payment_terms: order.payment_terms?.name ?? '',
		contact: {
			name: order.contact?.name ?? '',
			phone: order.contact?.phone ?? '',
			email: order.contact?.email ?? ''
		},
		packaging
	});
	const terms: Terms = {
		...sealed,
		lines: [...sealed.lines].sort(
			(a, b) =>
				compareAscii(entered.get(a.id) ?? '', entered.get(b.id) ?? '') || compareAscii(a.id, b.id)
		)
	};
	const names = new Map(answer.sys_user.rows.map((user) => [user.id, user.name]));
	const sortedGroups = order.groups.toSorted((a, b) =>
		compareAscii(a.estimated_delivery_date, b.estimated_delivery_date)
	);
	return {
		ok: true,
		template,
		terms,
		reference,
		orderedOn: order.ordered_on,
		filename: `${reference}-${mode === 'quotation' ? 'quotation' : 'contract'}.pdf`,
		// the seller's stamp goes on its quotations and sales contracts, never on a purchase contract
		stamp: kind === 'purchase_contract' ? null : (template.contract_stamp ?? null),
		letterhead: template.letterhead ?? null,
		context: {
			owner: names.get(order.owner) ?? '',
			logistics_handler: (order.logistics_handler && names.get(order.logistics_handler)) ?? '',
			party_address: order.party.address ?? '',
			party_phone: order.party.phone ?? '',
			payment_method: formatPaymentMethod(order.payment_method, template.locale),
			batch_dates: batchDates(sortedGroups, order.lines, template.locale),
			products: new Map(
				order.lines.flatMap(({ product }) =>
					product
						? [
								[
									product.id,
									{
										brand: product.brand?.name ?? '',
										brand_en: product.brand_en ?? '',
										producing_area: product.producing_area ?? ''
									}
								] as const
							]
						: []
				)
			)
		}
	};
}
