// Shared order & credit notice formatting helpers (labels, pill badges, tables, staff lookup).
// Real-time emails are sent directly from model `effect`s through `OrderNoticeService` (`src/lib/services/order-notices.ts`).
import { type Actor, type AutomationCtx, type Id, type Row } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { orderLogisticsTargets } from './logistics.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

type Member = Id<'sys_user'>;

/** What can be done to an order or credit release. */
export const orderActions = [
	'created',
	'deleted',
	'ended',
	'archived',
	'restored',
	'sent',
	'edited',
	'over_shipped',
	'credit_blocked',
	'credit_bypassed',
	'credit_approved',
	'credit_superseded'
] as const;
export type OrderAction = (typeof orderActions)[number];

/** The person who made a change; `null` for Kingdee and for a job. */
export const byOf = (actor: Actor): Member | null =>
	actor.kind === 'member' ? actor.id : actor.kind === 'envoy' ? actor.member : null;

/** A quantity as a notice writes it. Every recipient reads the same list, so its units are the trade's own. */
export const amount = (quantity: string, unit: string) =>
	`${qtyToDisplay(quantity, unit) ?? quantity} ${displayUnit(unit, 'en') || unit}`;

/** What a value was and is. A long one is cut: the order holds the rest. */
export const moved = (before: string | null | undefined, after: string | null | undefined) => {
	const said = (value: string | null | undefined) => {
		const text = value?.replace(/\s+/g, ' ').trim() || '—';
		return text.length > 80 ? `${text.slice(0, 79)}…` : text;
	};
	return `${said(before)} → ${said(after)}`;
};

type Line = Pick<
	Row<'order_lines'>,
	| 'product_name'
	| 'product'
	| 'quantity'
	| 'unit'
	| 'unit_price'
	| 'discount_pct'
	| 'tax_rate'
	| 'packaging'
	| 'purchase_order_no'
>;
export const lineFact = ({ product_name, quantity, unit }: Line) =>
	`${product_name} ${amount(quantity, unit)}`;

/** What an edit did to a line, but for its date; nothing where only its reservation or its shipments moved. */
export const lineFacts = (before: Line, after: Line): readonly string[] => {
	if (before.product !== after.product) return [moved(lineFact(before), lineFact(after))];
	if (Number(before.quantity) !== Number(after.quantity))
		return [
			`${after.product_name} ${moved(amount(before.quantity, before.unit), amount(after.quantity, after.unit))}`
		];
	const numbers = ['unit_price', 'discount_pct', 'tax_rate'] as const;
	return numbers.some((key) => Number(before[key] ?? 0) !== Number(after[key] ?? 0)) ||
		before.packaging !== after.packaging ||
		(before.purchase_order_no ?? '') !== (after.purchase_order_no ?? '')
		? [after.product_name]
		: [];
};

/** Active members by the policies their team holds. */
export const staffOf = (
	users: readonly Pick<Row<'sys_user'>, 'id' | 'team'>[],
	teams: readonly Pick<Row<'sys_team'>, 'id' | 'policies'>[]
) => {
	const policies = new Map(teams.map((team) => [team.id, team.policies]));
	return (...names: readonly ('manager' | 'logistics' | 'procurement' | 'finance')[]) =>
		users.flatMap(({ id, team }) =>
			team && names.some((name) => policies.get(team)?.includes(name)) ? [id] : []
		);
};
export type Staff = ReturnType<typeof staffOf>;

/** Who hears of an order: the managers, everyone in logistics, and its own salesperson or buyer. */
export const concerned = (staff: Staff, ...owners: readonly (Member | null | undefined)[]) => [
	...new Set([...staff('manager', 'logistics'), ...owners.flatMap((owner) => owner ?? [])])
];

type Named = Pick<
	Row<'orders'>,
	'number' | 'direction' | 'party_name' | 'owner' | 'owner_name' | 'logistics_handler'
>;

/** Structured naming of an order for legible titles, inline HTML badges, and alert/notice tables. */
export type OrderLabel = {
	/** Legible subject/title text, e.g. `SO-Leo-Anna · Acme · TR-2026-0001`. */
	readonly title: string;
	/** Inline badge markup rendered as pills in HTML emails & the bell, e.g. `` `SO` `Leo` `Anna` ``. */
	readonly badges: string;
	readonly number: string;
	readonly party: string;
};
const cleanTag = (value: string) => value.replaceAll('`', '').replaceAll('|', '/').trim();

/** How a notice names an order: legible hyphenated tags, customer, and number. */
export const orderTitle = (
	{ number, direction, party_name, owner_name }: Omit<Named, 'owner' | 'logistics_handler'>,
	logistics: readonly string[]
) => {
	const tags = [
		direction === 'sales' ? 'SO' : 'PO',
		...logistics.map(cleanTag).filter(Boolean),
		cleanTag(owner_name ?? '')
	]
		.filter(Boolean)
		.join('-');
	return [tags, cleanTag(party_name ?? ''), cleanTag(number)].filter(Boolean).join(' · ');
};

/** Inline pill badges for HTML email and in-app notification rendering. */
export const orderBadges = (
	{ direction, owner_name }: Pick<Named, 'direction' | 'owner_name'>,
	logistics: readonly string[]
) =>
	[
		direction === 'sales' ? 'SO' : 'PO',
		...logistics.map(cleanTag).filter(Boolean),
		cleanTag(owner_name ?? '')
	]
		.filter(Boolean)
		.map((tag) => `\`${tag}\``)
		.join(' ');

/** Full structured label for one order. */
export const orderLabel = (
	order: Omit<Named, 'owner' | 'logistics_handler'>,
	logistics: readonly string[]
): OrderLabel => ({
	title: orderTitle(order, logistics),
	badges: orderBadges(order, logistics),
	number: cleanTag(order.number),
	party: cleanTag(order.party_name ?? '')
});

/** Each order's structured label in a notice. */
export const orderLabels = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query'>,
	orders: readonly (Named & { readonly id: Id<'orders'> })[],
	users: readonly Pick<Row<'sys_user'>, 'id' | 'name'>[]
) {
	const handlers = yield* orderLogisticsTargets(ctx, orders);
	const names = new Map(users.map(({ id, name }) => [id, name]));
	return new Map(
		orders.map((order) => [
			order.id,
			orderLabel(
				{ ...order, owner_name: names.get(order.owner) ?? order.owner_name },
				(handlers.get(order.id) ?? []).flatMap((id) => names.get(id) ?? [])
			)
		])
	);
});

/** How much of a list or table is written out; the rest is a count. */
const LIST_LINES = 15;
const tableCell = (value: string) =>
	value.replaceAll('\r', ' ').replaceAll('\n', ' ').replaceAll('|', '／').trim() || '—';

/** Formats structured rows into pipe-table body lines (headers live in the localized message template). */
export const tableRows = (rows: readonly (readonly string[])[], limit = LIST_LINES): string => {
	if (rows.length === 0) return '';
	const cols = rows[0]?.length ?? 2;
	const shown = rows.slice(0, limit);
	const lines = shown.map((row) => `| ${row.map(tableCell).join(' | ')} |`);
	if (rows.length > limit) {
		const more = [
			`… +${rows.length - limit}`,
			...Array.from({ length: Math.max(0, cols - 1) }, () => '')
		];
		lines.push(`| ${more.join(' | ')} |`);
	}
	return lines.join('\n');
};

export const listed = (
	found: readonly { readonly line: string; readonly under?: readonly string[] }[]
) => {
	const items: string[] = [];
	let written = 0;
	for (const { line, under = [] } of found) {
		if (written > 0 && items.length + 1 + under.length > LIST_LINES) break;
		items.push(line, ...under.map((text) => `– ${text}`));
		written += 1;
	}
	if (written < found.length) items.push(`… +${found.length - written}`);
	return items.join('\n');
};
