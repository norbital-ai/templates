// What people are told of an order: what was done to it, who hears of it, and how every notice names it.
//
// A save tells nobody by itself. It notes what it did (`note`), and half a minute later one job, `order_notices`, takes
// what was noted off the list, which tells each person everything others did, in one notice for each kind of action. One save writes an order, its
// batches and its lines apart, and Kingdee's reads bring them in one after another: they are told as one.
import {
	id_of,
	msg,
	type Actor,
	type AutomationCtx,
	type EffectCtx,
	type Id,
	type Row
} from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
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

const isMember = Schema.is(id_of('sys_user'));
/**
 * An approval that lets a change stand has two people behind it: whoever asked and whoever decided. The save itself is
 * noted in the name of one of them only (the asker's for a new order or an edit, the decider's for a delete), so both
 * are noted here as having taken part in the orders it was of, and neither hears of it.
 */
export const noteDecision = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx, 'schedule' | 'event' | 'actor'>,
	action: OrderAction,
	orders: readonly (string | null | undefined)[]
) {
	const { event } = ctx;
	if (event.kind !== 'approval' || event.move !== 'approve' || !event.done) return;
	const subjects = [...new Set(orders.flatMap((order) => order ?? []))];
	const people = new Set(
		[byOf(ctx.actor), event.requester].flatMap((person) =>
			person !== null && isMember(person) ? [person] : []
		)
	);
	for (const by of people)
		yield* note(
			ctx,
			by,
			subjects.map((subject) => ({ action, order: null, subject, silent: true }))
		);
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
/** How a notice names an order: what it is, who handles its logistics, whose it is, for whom, and its number. */
export const orderTitle = (
	{ number, direction, party_name, owner_name }: Omit<Named, 'owner' | 'logistics_handler'>,
	logistics: readonly string[]
) =>
	`[${[
		direction === 'sales' ? 'SO' : 'PO',
		logistics.join(', '),
		owner_name?.trim(),
		party_name?.trim(),
		number
	]
		.map((part) => part || '—')
		.join(' | ')}]`;
export const titleFields = [
	'number',
	'direction',
	'party_name',
	'owner',
	'owner_name',
	'logistics_handler'
] as const;
/** Each order's name in a notice. */
export const orderTitles = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'query'>,
	orders: readonly (Named & { readonly id: Id<'orders'> })[],
	users: readonly Pick<Row<'sys_user'>, 'id' | 'name'>[]
) {
	const handlers = yield* orderLogisticsTargets(ctx, orders);
	const names = new Map(users.map(({ id, name }) => [id, name]));
	return new Map(
		orders.map((order) => [
			order.id,
			orderTitle(
				{ ...order, owner_name: names.get(order.owner) ?? order.owner_name },
				(handlers.get(order.id) ?? []).flatMap((id) => names.get(id) ?? [])
			)
		])
	);
});

/** How much of a list is written out; the rest is a count. */
const LIST_LINES = 15;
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
	readonly title: string;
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
		const title = order?.title ?? first.named;
		if (!title) return [];
		const facts = [...new Set(group.flatMap((change) => change.facts))];
		return [
			{
				action: first.action,
				// whoever did it, and with an approval behind it whoever else took part
				apart: new Set([
					...(first.by ? [first.by] : []),
					...(tookPart.get(subjectOf(first) ?? '') ?? [])
				]),
				title,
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
			return {
				action,
				user,
				title: one
					? msg(`notifications.orders.${action}_one`, { order: one.title })
					: msg(`notifications.orders.${action}_many`, { count: own.length }),
				description: msg(`notifications.orders.${action}_body`, {
					items: one
						? listed((one.under.length > 0 ? one.under : [one.title]).map((line) => ({ line })))
						: listed(own.map(({ title, under }) => ({ line: title, under })))
				}),
				link: one?.link ?? { path: '/app/operations/trade/orders' }
			};
		});
	});
}
