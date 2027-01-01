import { Effect, Schema } from 'effect';
import type { AutomationCtx, Id, Row } from '@norbital-ai/fuselage';
import * as Base64 from 'effect/encoding/Base64';
import type { Terms } from '../../service/commercial/+service.js';
import {
	contractKind,
	currentTemplate,
	documentTemplateProblem,
	newestFirst
} from '../../service/document/+service.js';
import {
	batchDates,
	buildPrintValues,
	prepareOrderDocument,
	renderPrintLayoutHtml,
	type OrderPreviewMode,
	type PrintFields
} from '../../service/order_document/+service.js';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { commercialDocument, escape, paragraphs } from './commercial-document.js';

export { batchDates, contractKind, currentTemplate, newestFirst, type OrderPreviewMode };

type ConvertSource = Parameters<AutomationCtx['convert']['document']>[0];
export class DocumentUnavailable extends Schema.TaggedError<DocumentUnavailable>()(
	'DocumentUnavailable',
	{
		message: Schema.String
	}
) {}

export function validateDocumentTemplate(body: string): Effect.Effect<void, DocumentUnavailable> {
	const problem = documentTemplateProblem(body);
	return problem === null
		? Effect.void
		: Effect.fail(new DocumentUnavailable({ message: problem }));
}

const currencySymbolOf = (currency: string): string => {
	// fuselage-check:allow intl-per-call -- once per printed document, in its currency
	const symbol = new Intl.NumberFormat('en', {
		style: 'currency',
		currency,
		currencyDisplay: 'narrowSymbol'
	});
	return symbol.formatToParts(0).find((part) => part.type === 'currency')?.value ?? currency;
};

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
function documentPage(title: string, content: string, locale: Row<'document_templates'>['locale']) {
	// The visible heading supplies the title in the native converter.
	return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><style>@page{size:A4;margin:20mm}body{font:12pt/1.5 Arial,sans-serif;color:#202724;margin:0}h1{font-size:20pt}p{margin:0;overflow-wrap:anywhere}${tableStyles}</style></head><body><h1>${escape(title)}</h1>${content}</body></html>`;
}
type DocumentTemplate = Row<'document_templates'>;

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
	date: string,
	paymentMethod?: string
): Effect.Effect<string, DocumentUnavailable> {
	return validateDocumentTemplate(template.body).pipe(
		Effect.map(() => {
			const { html } = commercialDocument(seal, template.locale, reference, date, paymentMethod);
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

export function renderPrintLayout(
	source: string,
	fields: PrintFields,
	lines: readonly PrintFields[]
): Effect.Effect<string, DocumentUnavailable> {
	const rendered = renderPrintLayoutHtml(source, fields, lines);
	return rendered.ok
		? Effect.succeed(rendered.html)
		: Effect.fail(new DocumentUnavailable({ message: rendered.message }));
}

export type OrderDocumentReaderCtx = PageContext<
	| 'manager'
	| 'finance'
	| 'sales'
	| 'sales_all_orders'
	| 'procurement'
	| 'procurement_all_orders'
	| '$approval'
>;

/** The orders' terms, parties, lines, and the published layouts: one read for every document printed together. */
export const readDocuments = (
	ctx: Pick<OrderDocumentReaderCtx, 'query'>,
	orders: readonly Id<'orders'>[]
) =>
	Effect.all(
		{
			orders: ctx.query.orders({
				name: 'document',
				where: { id: { in: [...orders] } },
				limit: Math.max(1, orders.length)
			}),
			document_templates: ctx.query.document_templates({
				name: 'default',
				where: { status: { eq: 'published' } }
			}),
			commercial_settings: ctx.query.commercial_settings({
				name: 'default',
				where: { code: { eq: 'default' } },
				limit: 1
			}),
			// the seller's people by name: every member reads the directory
			sys_user: ctx.query.sys_user({ name: 'directory' })
		},
		{ concurrency: 'unbounded' }
	);
export type DocumentAnswer = Effect.Success<ReturnType<typeof readDocuments>>;

/** An order's current terms in the chosen published layout (`quotation` or `contract`), independent of link state. */
export const orderDocument = Effect.fnUntraced(function* (
	answer: DocumentAnswer,
	id: Id<'orders'>,
	mode: OrderPreviewMode = 'contract'
) {
	const prepared = prepareOrderDocument(answer, id, mode);
	if (!prepared.ok) return yield* new DocumentUnavailable({ message: prepared.message });
	const { template, terms, reference, orderedOn, filename, stamp, letterhead, context } = prepared;
	const agreement = commercialDocument(
		terms,
		template.locale,
		reference,
		orderedOn,
		context.payment_method
	).text;
	const text = yield* templateBody(template, terms, reference, agreement);
	const termsText = yield* templateBody(template, terms, reference, '');
	const html = yield* renderTableDocument(
		template,
		terms,
		reference,
		orderedOn,
		context.payment_method
	);
	return {
		title: template.title,
		html,
		filename,
		reference,
		template_version: template.version,
		stamp,
		letterhead,
		print: buildPrintValues(
			template,
			terms,
			reference,
			orderedOn,
			text,
			termsText,
			context,
			currencySymbolOf(terms.currency)
		)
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
		print: ReturnType<typeof buildPrintValues>;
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
