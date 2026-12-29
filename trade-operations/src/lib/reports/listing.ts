// The order listing a report exports: every ordered line of a period and how far it has got, sales and purchases alike.
import type { PageContext } from '@norbital-ai/fuselage/page';
import { label, type Col, type Kind } from '@norbital-ai/ui';
import { Effect } from 'effect';
import type { TradeScope } from '../../service/trade_reports/+service.js';
import { readOrderLines, readPurchaseOrderLines } from '../../service/trade_reports/io.js';
import {
	shownLine,
	type ShownTradeLine,
	type TradeLine
} from '../../service/purchase_listing/+service.js';

type Listed = ShownTradeLine & { readonly relation: string; readonly payment_label: string };
const money: Kind = { kind: 'money', currency: 'currency', optional: true };
const billed: Kind = { kind: 'money', currency: 'billed_currency', optional: true };
const quantity: Kind = { kind: 'decimal', scale: 3, optional: true };
const date: Kind = { kind: 'date', optional: true };

export const listingColumns = (
	ctx: PageContext,
	direction: TradeScope['direction']
): readonly Col<Listed>[] => [
	{ field: 'order_number', label: ctx.t('reports.trade.document.order') },
	{ field: 'ordered_on', label: ctx.t('reports.trade.dated.order'), kind: date },
	{ field: 'party_name', label: ctx.t(`reports.trade.party.${direction}`) },
	{ field: 'relation', label: ctx.t('reports.party.relation') },
	{ field: 'staff_name', label: ctx.t(`reports.trade.staff.${direction}`) },
	{ field: 'model', label: ctx.t('reports.trade.view.model') },
	{ field: 'product_category', label: ctx.t('models.products.fields.category') },
	{ field: 'quantity', label: label(ctx, 'orders', 'quantity'), kind: quantity },
	{ field: 'unit', label: ctx.t('reports.trade.unit') },
	{ field: 'price', label: ctx.t('reports.trade.price'), kind: money },
	...(['net', 'tax', 'total'] as const).map((field) => ({
		field,
		label: ctx.t(`reports.trade.${field}`),
		kind: money
	})),
	...(['moved_qty', 'unmoved_qty'] as const).map((field) => ({
		field,
		label: ctx.t(`reports.trade.${field}.${direction}`),
		kind: quantity
	})),
	{ field: 'moved_on', label: ctx.t(`reports.trade.moved_on.${direction}`), kind: date },
	{ field: 'invoice_numbers', label: ctx.t('reports.trade.document.invoice') },
	{ field: 'invoiced_on', label: ctx.t('reports.trade.dated.invoice'), kind: date },
	{ field: 'invoiced', label: ctx.t('reports.trade.invoiced'), kind: billed },
	...(direction === 'purchasing'
		? (['duty', 'import_vat'] as const).map((field) => ({
				field,
				label: ctx.t(`reports.trade.${field}`),
				kind: billed
			}))
		: []),
	{ field: 'terms', label: label(ctx, 'orders', 'payment_terms') },
	{ field: 'due_on', label: label(ctx, 'orders', 'due_on'), kind: date },
	{ field: 'payment_label', label: ctx.t('reports.trade.payment') },
	...(['paid', 'unpaid'] as const).map((field) => ({
		field,
		label: ctx.t(`reports.trade.${field}`),
		kind: billed
	})),
	{ field: 'paid_on', label: ctx.t('reports.trade.paid_on'), kind: date },
	{ field: 'note', label: ctx.t('models.orders.fields.contract_remarks') }
];

/** The listing's lines: a purchase ledger's own list carries the duty and VAT it paid at the border. */
export const readListing = (ctx: PageContext, scope: TradeScope) =>
	Effect.map(
		scope.direction === 'purchasing' && ctx.catalog?.source_purchase_orders
			? Effect.map(
					readPurchaseOrderLines(ctx, scope, { orders: Boolean(ctx.catalog.orders) }),
					({ lines }): readonly TradeLine[] => lines
				)
			: readOrderLines(ctx, scope.direction, scope),
		(lines) =>
			lines
				.filter(
					({ related_party }) =>
						scope.parties === null || related_party === (scope.parties === 'related')
				)
				.map((line): Listed => ({
					...shownLine(line, ctx.locale),
					relation: ctx.t(
						line.related_party ? 'reports.party.related' : 'reports.party.third_party'
					),
					payment_label: line.payment ? ctx.t(`reports.trade.payment.${line.payment}`) : ''
				}))
	);
