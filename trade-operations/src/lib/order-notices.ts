// What people are told of an order: what was done to it, who hears of it, and how every notice names it.
//
// A save tells nobody by itself. It notes what it did (`note`), and half a minute later one job, `order_notices`, takes
// what was noted off the list, which tells each person everything others did, in one notice for each kind of action. One save writes an order, its
// batches and its lines apart, and Kingdee's reads bring them in one after another: they are told as one.
import {
	msg,
	type Actor,
	type AutomationCtx,
	type EffectCtx,
	type Id,
	type Row
} from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { orderLogisticsTargets } from './logistics.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

type Member = Id<'sys_user'>;

/** What can be done to an order, the most telling first: an order that was created and edited was created. */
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
const onCredit = (action: OrderAction) => action.startsWith('credit_');

/** One thing done to one order. */
export type OrderNote = {
	readonly action: OrderAction;
	/** `null`: the order is gone, or the delivery has none here. `named` then says what it was. */
	readonly order: Id<'orders'> | null;
	readonly release?: Id<'credit_releases'>;
	/** What changed, a line each, in no language: names, dates and quantities. */
	readonly facts?: readonly string[];
	/** Whose order it was until then. */
	readonly former_owner?: Member;
	readonly named?: string;
	/** The order as text, where it is gone: what ties together everyone who took part in its end. */
	readonly subject?: string;
	/** Noted only to say that its `by` took part: it tells nobody anything. */
	readonly silent?: true;
};
/** The person who made a change; `null` for Kingdee and for a job. */
export const byOf = (actor: Actor): Member | null =>
	actor.kind === 'member' ? actor.id : actor.kind === 'envoy' ? actor.member : null;
/** Notes what a save did to orders, for `order_notices` to tell. */
export const note = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx, 'schedule'>,
	by: Member | null,
	notes: readonly OrderNote[]
) {
	if (notes.length === 0) return;
	yield* ctx.schedule('note_order_changes', {
		...(by === null ? {} : { by }),
		notes: notes.map(({ order, facts = [], ...rest }) => ({
			...rest,
			...(order === null ? {} : { order }),
			facts: [...facts]
		}))
	});
});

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
/** Each order's plain title in a notice. */
export const orderTitles = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query'>,
	orders: readonly (Named & { readonly id: Id<'orders'> })[],
	users: readonly Pick<Row<'sys_user'>, 'id' | 'name'>[]
) {
	const labels = yield* orderLabels(ctx, orders, users);
	return new Map([...labels].map(([id, label]) => [id, label.title]));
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
		// an email drops leading spaces
		items.push(line, ...under.map((text) => `– ${text}`));
		written += 1;
	}
	if (written < found.length) items.push(`… +${found.length - written}`);
	return items.join('\n');
};

/** Parses a fallback `named` string (for deleted orders or unlinked deliveries) back into table parts. */
const labelFromNamed = (named: string): OrderLabel => {
	const parts = named.split(' · ').map((p) => p.trim());
	if (parts.length >= 3) {
		const tags = (parts[0] ?? '').split('-').map(cleanTag).filter(Boolean);
		return {
			title: named,
			badges: tags.map((tag) => `\`${tag}\``).join(' '),
			party: parts[1] ?? '—',
			number: parts.slice(2).join(' · ') || named
		};
	}
	return { title: named, badges: '', number: named, party: '—' };
};

/** Splits a single change or delivery fact into a 2-column table row (`[label, value]`). */
const factPair = (fact: string): readonly [string, string] => {
	const dot = fact.indexOf(' · ');
	if (dot > 0) return [fact.slice(0, dot).trim(), fact.slice(dot + 3).trim()];
	const arrow = fact.indexOf(' → ');
	if (arrow > 0) {
		const before = fact.slice(0, arrow).trim();
		const after = fact.slice(arrow + 3).trim();
		const space = before.lastIndexOf(' ');
		// e.g. `Resin A 20 MT → 25 MT` -> [`Resin A`, `20 MT → 25 MT`]
		const unitSplit = /^(.+?)\s+(\d[\d.,]*\s*\S+)$/.exec(before);
		if (unitSplit?.[1] && unitSplit[2]) return [unitSplit[1], `${unitSplit[2]} → ${after}`];
		if (space > 0 && /^\d/.test(before.slice(space + 1)))
			return [before.slice(0, space), `${before.slice(space + 1)} → ${after}`];
		return ['—', `${before} → ${after}`];
	}
	return ['—', fact];
};

/** What was noted and waits to be told. */
type Change = Pick<
	Row<'order_changes'>,
	| 'id'
	| 'action'
	| 'by'
	| 'order'
	| 'release'
	| 'facts'
	| 'former_owner'
	| 'named'
	| 'subject'
	| 'silent'
>;
/** An order as it stands when its changes are told. */
type Standing = {
	readonly id: Id<'orders'>;
	readonly label: OrderLabel;
	readonly owner: Member;
	/** What it still says to deliver, a line each. */
	readonly deliveries: readonly string[];
};
/**
 * Who hears what: for each person and each kind of action, the orders others did it to. What one person did to one order
 * in one go is one thing, the most telling of it, with every fact of the rest. Whoever took part in what happened to an
 * order (did it, asked for it or approved it) hears nothing of that order.
 */
export function orderNews(
	noted: readonly Change[],
	orders: ReadonlyMap<Id<'orders'>, Standing>,
	staff: Staff
) {
	const subjectOf = ({ subject, order }: Change) => subject ?? order;
	const tookPart = new Map<string, Set<Member>>();
	for (const change of noted) {
		const subject = subjectOf(change);
		if (!subject || !change.by) continue;
		tookPart.set(subject, (tookPart.get(subject) ?? new Set<Member>()).add(change.by));
	}
	const changes = noted.filter(({ silent }) => !silent);
	const things = [
		...Map.groupBy(changes, (change) =>
			onCredit(change.action) || change.action === 'over_shipped' || !change.order
				? change.id
				: `${change.order}:${change.by ?? ''}`
		).values()
	].flatMap((group) => {
		const [first] = group.toSorted(
			(a, b) => orderActions.indexOf(a.action) - orderActions.indexOf(b.action)
		);
		if (!first) return [];
		const order = first.order ? orders.get(first.order) : undefined;
		const label = order?.label ?? (first.named ? labelFromNamed(first.named) : null);
		if (!label) return [];
		const facts = [...new Set(group.flatMap((change) => change.facts))];
		return [
			{
				action: first.action,
				// whoever did it, and with an approval behind it whoever else took part
				apart: new Set([
					...(first.by ? [first.by] : []),
					...(tookPart.get(subjectOf(first) ?? '') ?? [])
				]),
				label,
				link: first.release
					? { model: 'credit_releases' as const, id: first.release }
					: order
						? { model: 'orders' as const, id: order.id }
						: null,
				under: facts.length > 0 && first.action !== 'created' ? facts : (order?.deliveries ?? []),
				people: concerned(
					staff,
					order?.owner,
					...group.map((change) => change.former_owner),
					// finance acts on what credit holds
					...(onCredit(first.action) ? staff('finance') : [])
				)
			}
		];
	});
	return orderActions.flatMap((action) => {
		const done = things.filter((thing) => thing.action === action);
		const heard = new Map<Member, typeof done>();
		for (const thing of done)
			for (const user of thing.people)
				if (!thing.apart.has(user)) heard.set(user, [...(heard.get(user) ?? []), thing]);
		return [...heard].map(([user, own]) => {
			const [only] = own;
			const one = own.length === 1 && only ? only : null;
			const badges = one
				? [one.label.badges, one.label.party ? `**${one.label.party}**` : '']
						.filter(Boolean)
						.join(' ')
				: '';
			const items = one
				? tableRows(one.under.map(factPair))
				: tableRows(
						own.map(({ label, under }) => [
							label.number,
							label.badges,
							label.party,
							under.join('; ') || '—'
						])
					);
			return {
				action,
				user,
				title: one
					? msg(`notifications.orders.${action}_one`, { order: one.label.title })
					: msg(`notifications.orders.${action}_many`, { count: own.length }),
				description: one
					? msg(`notifications.orders.${action}_one_body`, { badges, items })
					: msg(`notifications.orders.${action}_body`, { items }),
				link: one?.link ?? { path: '/app/operations/trade/orders' }
			};
		});
	});
}
