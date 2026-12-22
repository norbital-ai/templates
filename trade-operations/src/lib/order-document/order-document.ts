import { printAmounts } from './print-amounts.js';
import { printDetailFields } from '../print-details.js';
import { BigDecimal, Effect, Schema } from 'effect';
import type { AutomationCtx, Id, ReadAnswer, Row } from '@norbital-ai/fuselage';
import * as Base64 from 'effect/encoding/Base64';
import { contract, numeric, shipmentText, snapshot, type Terms } from '../commercial.js';
import { paymentTiming } from '../contract-terms.js';
import { orderLocale } from '../order-trade.js';
import { displayUnit, qtyToDisplay } from '../unit-display.js';
import { DEFAULT_VALIDITY_MONTHS } from '../workspace-defaults.js';
import { commercialDocument, escape, paragraphs } from './commercial-document.js';

type ConvertSource = Parameters<AutomationCtx['convert']['document']>[0];
export class DocumentUnavailable extends Schema.TaggedError<DocumentUnavailable>()(
	'DocumentUnavailable',
	{
		message: Schema.String
	}
) {}

const variables = ['reference', 'title', 'agreement', 'version'];
export function validateDocumentTemplate(body: string): Effect.Effect<void, DocumentUnavailable> {
	if (!body.trim() || !body.includes('{agreement}'))
		return Effect.fail(new DocumentUnavailable({ message: 'Agreement required' }));
	for (const [, key] of body.matchAll(/\{([^{}]+)\}/g))
		if (!variables.some((name) => name === key))
			return Effect.fail(new DocumentUnavailable({ message: 'Unknown variable' }));
	return Effect.void;
}
export function renderOrderDocument(
	title: string,
	body: string,
	values: Readonly<Record<string, string>>
): Effect.Effect<string, DocumentUnavailable> {
	return validateDocumentTemplate(body).pipe(
		Effect.map(() => {
			const text = body.replace(/\{([^{}]+)\}/g, (_, key: string) => values[key] ?? '');
			return documentPage(title, paragraphs(text));
		})
	);
}
const tableStyles = `
	h1 { text-align: center; margin: 0 0 5mm; }
	.terms { margin-bottom: 4mm; }
	.terms p { margin-bottom: 1mm; }
	.tax-basis { font-size: 10pt; margin: 0 0 1mm; }
	table { width: 100%; border-collapse: collapse; font-size: 10pt; }
	thead { display: table-header-group; }
	tr { break-inside: avoid; }
	th, td { border: 1px solid #66716c; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
	thead th { background: #edf1ee; }
	.number { text-align: right; }
	.totals { width: 54%; margin: 4mm 0 5mm auto; break-inside: avoid; }
	.totals th, .totals td { border: 0; border-bottom: 1px solid #c9cfcb; }
	.totals tr:last-child { font-weight: bold; }
`;
function documentPage(
	title: string,
	content: string,
	locale?: Row<'document_templates'>['locale']
) {
	// The visible heading supplies the title in the native converter.
	return `<!doctype html><html${locale ? ` lang="${locale}"` : ''}><head><meta charset="utf-8"><style>@page{size:A4;margin:20mm}body{font:12pt/1.5 Arial,sans-serif;color:#202724;margin:0}h1{font-size:20pt}p{margin:0;overflow-wrap:anywhere}${locale ? tableStyles : ''}</style></head><body><h1>${escape(title)}</h1>${content}</body></html>`;
}
type DocumentTemplate = Row<'document_templates'>;

type DocumentKind = DocumentTemplate['kind'];
/** Which commercial document the user explicitly chose to preview (`quotation` or `contract`), untethered from Kingdee link state. */
export type OrderPreviewMode = 'quotation' | 'contract';
/** What a contract preview prints as: a sales contract, or a purchase contract. */
export const contractKind = (direction: Row<'orders'>['direction']): DocumentKind =>
	direction === 'purchasing' ? 'purchase_contract' : 'sales_contract';
const templateKind = (
	direction: Row<'orders'>['direction'],
	mode: OrderPreviewMode
): DocumentKind => (mode === 'quotation' ? 'quotation' : contractKind(direction));
/** Newest version first; an upgraded workspace's equal versions order by id. */
export const newestFirst = (
	a: Pick<DocumentTemplate, 'id' | 'version'>,
	b: Pick<DocumentTemplate, 'id' | 'version'>
) => Number(b.version) - Number(a.version) || b.id.localeCompare(a.id);
/** A case's current layout in one language: its newest published version. */
export function currentTemplate<
	T extends Pick<DocumentTemplate, 'id' | 'kind' | 'locale' | 'status' | 'version'>
>(rows: readonly T[], kind: DocumentKind, locale: DocumentTemplate['locale']) {
	return rows
		.filter((row) => row.status === 'published' && row.kind === kind && row.locale === locale)
		.sort(newestFirst)[0];
}
function templateValues(
	template: Pick<DocumentTemplate, 'version'>,
	seal: Terms,
	reference: string
) {
	return { reference, title: seal.party_name, version: template.version };
}
function renderTableDocument(
	template: DocumentTemplate,
	seal: Terms,
	reference: string,
	date: string
): Effect.Effect<string, DocumentUnavailable> {
	return validateDocumentTemplate(template.body).pipe(
		Effect.map(() => {
			const { html } = commercialDocument(seal, template.locale, reference, date);
			const values: Record<string, string> = templateValues(template, seal, reference);
			const content = template.body
				.split('{agreement}')
				.map((part) => {
					const text = part.replace(/\{([^{}]+)\}/g, (_, key: string) => values[key] ?? '').trim();
					return text ? paragraphs(text) : '';
				})
				.join(html);
			return documentPage(template.title, content, template.locale);
		})
	);
}
function agreementText(
	template: Pick<DocumentTemplate, 'body' | 'version' | 'locale' | 'layout'>,
	seal: Terms,
	reference: string,
	date: string
): Effect.Effect<string, DocumentUnavailable> {
	const agreement =
		template.layout === 'table_v1'
			? commercialDocument(seal, template.locale, reference, date).text
			: contract(
					template.locale === 'zh'
						? '商务协议 {reference}\n往来单位：{party}\n币种：{currency}\n结算方式：{payment_terms}\n有效期至：{valid_until}\n贸易术语：{shipping_terms}\n交货期：{time_of_shipment}\n{lines}\n合计：{total}'
						: 'Commercial agreement {reference}\nParty: {party}\nCurrency: {currency}\nCredit / payment: {payment_terms}\nValid until: {valid_until}\nShipping terms: {shipping_terms}\nDelivery period: {time_of_shipment}\n{lines}\nTotal: {total}',
					seal,
					reference
				);
	return templateBody(template, seal, reference, agreement);
}
function templateBody(
	template: Pick<DocumentTemplate, 'body' | 'version'>,
	seal: Terms,
	reference: string,
	agreement: string
): Effect.Effect<string, DocumentUnavailable> {
	const values: Record<string, string> = {
		agreement,
		...templateValues(template, seal, reference)
	};
	return validateDocumentTemplate(template.body).pipe(
		Effect.map(() => template.body.replace(/\{([^{}]+)\}/g, (_, key: string) => values[key] ?? ''))
	);
}
type PrintFields = Readonly<Record<string, string>>;
/** A payment method as each document language prints it. */
const paymentMethods = {
	wire_transfer: { en: 'Wire transfer', zh: '电汇' },
	acceptance_bill: { en: 'Acceptance bill', zh: '承兑' }
} as const;

type PrintContext = {
	owner: string;
	logistics_handler: string;
	party_address: string;
	party_phone: string;
	/** Each delivery date with its quantity, where the order ships in several batches. */
	batch_dates: string | null;
	products: ReadonlyMap<string, { brand: string; brand_en: string; producing_area: string }>;
};
function printValues(
	template: DocumentTemplate,
	seal: Terms,
	reference: string,
	date: string,
	agreement: string,
	termsText: string,
	context: PrintContext
) {
	if (!template.print_layout) return null;
	const amounts = printAmounts(seal, template.locale);
	// a contract's other terms: the first line beside its label, later lines lettered a.), b.), …
	const [otherFirst = '', ...otherMore] = seal.other_terms
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);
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
			payment_timing: paymentTiming(seal.payment_terms),
			shipping_terms: seal.shipping_terms,
			place_of_loading: seal.place_of_loading,
			place_of_delivery: seal.place_of_delivery,
			packaging: seal.packaging,
			shipping_mark: seal.shipping_mark,
			time_of_shipment: shipmentText(seal, template.locale === 'zh' ? ' 至 ' : ' – '),
			other_terms: seal.other_terms,
			other_terms_first: otherFirst,
			other_terms_more: otherMore
				.map((line, index) => `${String.fromCharCode(97 + index)}.) ${line}`)
				.join('\n'),
			payment_method:
				Object.entries(paymentMethods).find(([method]) => method === seal.payment_method)?.[1][
					template.locale
				] ?? '',
			buyer_contact: seal.buyer_contact,
			buyer_mobile: seal.buyer_mobile,
			buyer_email: seal.buyer_email,
			customer_po_no: seal.customer_po_no,
			delivery_address: seal.delivery_address,
			delivery_date: context.batch_dates ?? seal.shipment_to,
			contract_remarks: seal.contract_remarks,
			party_code: seal.party_code,
			party_address: context.party_address,
			party_phone: context.party_phone,
			owner: context.owner,
			logistics_handler: context.logistics_handler,
			...printDetailFields(template.print_fields, 'order', seal.print_values),
			terms: termsText.trim(),
			agreement,
			net: seal.net,
			tax: seal.tax,
			total: seal.total
		},
		lines: amounts.lines.map(({ line, ...amount }) => ({
			...amount,
			...(context.products.get(line.product) ?? { brand: '', brand_en: '', producing_area: '' }),
			...printDetailFields(template.print_fields, 'line', line.print_values),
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

export function renderPrintLayout(
	source: string,
	fields: PrintFields,
	lines: readonly PrintFields[]
): Effect.Effect<string, DocumentUnavailable> {
	const sections = source.split(/\{\{#lines\}\}([\s\S]*?)\{\{\/lines\}\}/);
	if (sections.length > 3 || sections.some((part) => /\{\{[#/]/.test(part)))
		return Effect.fail(new DocumentUnavailable({ message: 'Use one matched print line block' }));
	const fill = (html: string, values: PrintFields): Effect.Effect<string, DocumentUnavailable> => {
		let missing: string | null = null;
		const rendered = html.replace(/\{\{([a-z_][a-z0-9_]*)\}\}/g, (_, key: string) => {
			if (!Object.hasOwn(values, key)) {
				missing ??= key;
				return '';
			}
			return escape(values[key] ?? '');
		});
		return missing !== null
			? Effect.fail(new DocumentUnavailable({ message: `Unknown print field: ${missing}` }))
			: Effect.succeed(rendered);
	};
	const [head, block, tail] = sections;
	if (head !== undefined && block !== undefined && tail !== undefined) {
		return Effect.gen(function* () {
			const renderedHead = yield* fill(head, fields);
			const renderedLines = yield* Effect.forEach(lines, (line) =>
				fill(block, { ...fields, ...line })
			);
			const renderedTail = yield* fill(tail, fields);
			return renderedHead + renderedLines.join('') + renderedTail;
		});
	}
	return fill(source, fields);
}

/** The orders' terms, parties, lines, and the published layouts: one read for every document printed together. */
export const documentRead = (orders: readonly Id<'orders'>[]) =>
	({
		orders: {
			where: { id: { in: [...orders] } },
			fields: [
				'number',
				'direction',
				'party',
				'warehouse',
				'currency',
				'ordered_on',
				'estimated_delivery_date',
				'print_values',
				'tax_inclusive',
				'trade',
				'payment_method',
				'customer_po_no',
				'delivery_address',
				'contract_remarks',
				'owner',
				'logistics_handler'
			],
			limit: Math.max(1, orders.length),
			party: { fields: ['name', 'external_code', 'source_number', 'address', 'phone'] },
			payment_terms: { fields: ['name'] },
			buyer_contact: { fields: ['name', 'phone', 'email'] },
			lines: {
				product: { fields: ['source_number', 'brand', 'brand_en', 'producing_area'] },
				packaging: { fields: ['name'] }
			},
			groups: { fields: ['estimated_delivery_date'], order_by: { estimated_delivery_date: 'asc' } }
		},
		document_templates: { where: { status: { eq: 'published' } } },
		commercial_settings: {
			where: { code: { eq: 'default' } },
			fields: ['validity_months'],
			limit: 1
		},
		// the seller's people by name: every member reads the directory
		sys_user: { output: 'directory', fields: ['name'] }
	}) as const;
/** A quantity grouped, to every place it has, without trailing zeros. */
const grouped = new Intl.NumberFormat('en', { maximumFractionDigits: 100 });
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
		const units = new Map<string, BigDecimal.BigDecimal>();
		for (const line of own)
			units.set(
				line.unit,
				BigDecimal.sum(
					units.get(line.unit) ?? BigDecimal.fromBigInt(0n),
					BigDecimal.fromStringUnsafe(line.quantity)
				)
			);
		const amounts = [...units].map(([unit, total]) => {
			const shown = qtyToDisplay(BigDecimal.format(total), unit) ?? BigDecimal.format(total);
			return `${grouped.format(numeric(shown))} ${displayUnit(unit, locale) || unit}`;
		});
		return [
			locale === 'zh'
				? `${group.estimated_delivery_date}（${amounts.join('、')}）`
				: `${group.estimated_delivery_date} (${amounts.join(', ')})`
		];
	});
	return dated.length < 2 ? null : dated.join(locale === 'zh' ? '、' : ', ');
}
/** An order's current terms in the chosen published layout (`quotation` or `contract`), independent of link state. */
export const orderDocument = Effect.fnUntraced(function* (
	answer: ReadAnswer<ReturnType<typeof documentRead>>,
	id: Id<'orders'>,
	mode: OrderPreviewMode = 'contract'
) {
	const order = answer.orders.rows.find((row) => row.id === id);
	if (!order) return yield* new DocumentUnavailable({ message: 'Commercial document unavailable' });
	const reference = order.number;
	const purchase = order.direction === 'purchasing';
	const kind = templateKind(order.direction, mode);
	const locale = orderLocale(order.trade);
	// pick the published layout for the chosen kind and derived locale (falling back to the other locale if only one is published, e.g. purchase contracts)
	const template =
		currentTemplate(answer.document_templates.rows, kind, locale) ??
		currentTemplate(answer.document_templates.rows, kind, locale === 'zh' ? 'en' : 'zh');
	if (!template)
		return yield* new DocumentUnavailable({ message: 'errors.document_layout_unpublished' });
	if (!order.party || !order.lines.length)
		return yield* new DocumentUnavailable({ message: 'Draft document is incomplete' });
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
		return yield* new DocumentUnavailable({ message: 'Draft document is incomplete' });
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
		buyer: {
			name: order.buyer_contact?.name ?? '',
			phone: order.buyer_contact?.phone ?? '',
			email: order.buyer_contact?.email ?? ''
		},
		packaging
	});
	const terms = {
		...sealed,
		lines: [...sealed.lines].sort(
			(a, b) =>
				(entered.get(a.id) ?? '').localeCompare(entered.get(b.id) ?? '') || a.id.localeCompare(b.id)
		)
	};
	const names = new Map(answer.sys_user.rows.map((user) => [user.id, user.name]));
	const text = yield* agreementText(template, terms, reference, order.ordered_on);
	const termsText = yield* templateBody(template, terms, reference, '');
	const html =
		template.layout === 'table_v1'
			? yield* renderTableDocument(template, terms, reference, order.ordered_on)
			: yield* renderOrderDocument(template.title, '{agreement}', { agreement: text });
	return {
		title: template.title,
		html,
		filename: `${reference}-${mode === 'quotation' ? 'quotation' : 'contract'}.pdf`,
		reference,
		template_version: template.version,
		// the seller's stamp goes on its quotations and sales contracts, never on a purchase contract
		stamp: kind === 'purchase_contract' ? null : (template.contract_stamp ?? null),
		letterhead: template.letterhead ?? null,
		print: printValues(template, terms, reference, order.ordered_on, text, termsText, {
			owner: names.get(order.owner) ?? '',
			logistics_handler: (order.logistics_handler && names.get(order.logistics_handler)) ?? '',
			party_address: order.party.address ?? '',
			party_phone: order.party.phone ?? '',
			batch_dates: batchDates(order.groups, order.lines, template.locale),
			products: new Map(
				order.lines.flatMap(({ product }) =>
					product
						? [
								[
									product.id,
									{
										brand: product.brand ?? '',
										brand_en: product.brand_en ?? '',
										producing_area: product.producing_area ?? ''
									}
								] as const
							]
						: []
				)
			)
		})
	};
});

type Artwork = Pick<DocumentTemplate, 'contract_stamp' | 'letterhead'>;
function imageUri(png: Uint8Array) {
	const signature = [137, 80, 78, 71, 13, 10, 26, 10];
	if (png.length > 512 * 1024 || !signature.every((byte, index) => byte === png[index]))
		return Effect.fail(
			new DocumentUnavailable({ message: 'Document artwork must be a PNG image' })
		);
	return Effect.succeed(`data:image/png;base64,${Base64.encode(png)}`);
}
/** Preview and file export read the same tenant artwork from the versioned layout. */
export function documentSource<E>(
	document: {
		html: string;
		stamp: Artwork['contract_stamp'];
		letterhead: Artwork['letterhead'];
		print: ReturnType<typeof printValues>;
	},
	read: (
		file: NonNullable<Artwork['contract_stamp']>,
		max: '512KiB' | '3MiB'
	) => Effect.Effect<Uint8Array, E>
) {
	return Effect.gen(function* () {
		const letterhead = document.letterhead
			? yield* imageUri(yield* read(document.letterhead, '512KiB'))
			: '';
		const stamp = document.stamp ? yield* imageUri(yield* read(document.stamp, '512KiB')) : '';
		if (document.print) {
			const print = document.print;
			const bytes = yield* read(print.file, '3MiB');
			const layout = yield* Effect.try({
				try: () => new TextDecoder('utf-8', { fatal: true }).decode(bytes),
				catch: (error) =>
					new DocumentUnavailable({
						message: error instanceof Error ? error.message : 'Print layout is unavailable'
					})
			});
			const layout_html = yield* renderPrintLayout(
				layout,
				{ ...print.fields, letterhead, stamp, signature: '' },
				print.lines
			);
			return { layout_html } satisfies ConvertSource;
		}
		let { html } = document;
		if (letterhead) {
			const image = `<p style="margin-bottom:6mm;break-inside:avoid"><img alt="Company letterhead" style="width:100%;height:auto" src="${letterhead}"></p>`;
			html = html.replace('<body>', `<body>${image}`);
		}
		if (stamp) {
			const image = `<p style="text-align:right;margin-top:12mm;break-inside:avoid"><img alt="Company contract stamp" style="width:34mm;height:auto" src="${stamp}"></p>`;
			html = html.replace('</body></html>', `${image}</body></html>`);
		}
		return { html } satisfies ConvertSource;
	});
}
