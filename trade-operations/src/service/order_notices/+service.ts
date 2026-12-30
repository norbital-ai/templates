// Pure zero-runtime-dep order & credit-release notice formatting, recipient resolution, and payload building service.
import type { Actor, LocalizedMessage, MessageKey, Row } from '@norbital-ai/fuselage';
import type { Id } from '@norbital-ai/fuselage/pure';
import type { CreditReleaseDeliveryItem } from '../credit_release/+service.js';
import { kingdeeEnded } from '../order_state/+service.js';
import { displayUnit, qtyToDisplay } from '../quantities/+service.js';

type Member = Id<'sys_user'>;

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isOrderId = (value: unknown): value is Id<'orders'> =>
	typeof value === 'string' && value.length > 0;
const isMemberId = (value: unknown): value is Member =>
	typeof value === 'string' && value.length > 0;

const localized = (
	key: MessageKey,
	values?: { readonly [name: string]: string | number }
): LocalizedMessage => (values === undefined ? { key } : { key, values });

/** Deterministic 32-bit FNV-1a hash (base-36) for pure notification deduplication keys. */
export function stableHash(text: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(36);
}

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

type CreditAction = Extract<OrderAction, `credit_${string}`>;
type NonCreditAction = Exclude<OrderAction, CreditAction>;

export type NoticeRecipient =
	{ readonly user: Member } | { readonly policy: 'manager' | 'logistics' | 'finance' };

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
	return (
		...names: readonly (
			'manager' | 'logistics' | 'procurement' | 'procurement_all_orders' | 'finance'
		)[]
	) =>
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

/** One order lifecycle event emitted from a model `effect` (or guarded Kingdee status call). */
export type DirectOrderEvent = {
	readonly action: NonCreditAction;
	readonly order: Id<'orders'> | null;
	readonly facts?: readonly string[];
	readonly former_owner?: Member;
	readonly named?: string;
	readonly dedupe?: string;
	readonly recordIds?: readonly string[];
	readonly at?: string;
};

/** One credit-release lifecycle event — always produces strictly ONE notification per credit_releases record. */
export type CreditReleaseEvent = {
	readonly action: CreditAction;
	readonly release: Pick<
		Row<'credit_releases'>,
		| 'id'
		| 'revision'
		| 'party'
		| 'currency'
		| 'route'
		| 'raise_from'
		| 'raise_to'
		| 'bill_numbers'
		| 'released_by'
	>;
	readonly deliveries: readonly Pick<
		CreditReleaseDeliveryItem,
		'fid' | 'bill_number' | 'order' | 'order_number' | 'block_reasons' | 'released_by'
	>[];
	readonly at?: string;
};

export type RoleMembers = {
	readonly managers: readonly Member[];
	readonly logistics: readonly Member[];
	readonly finance?: readonly Member[];
};

const labelFromNamed = (named: string): OrderLabel => {
	const parts = named.split(' · ').map((p) => p.trim());
	if (parts.length >= 3) {
		const tags = (parts[0] ?? '')
			.split('-')
			.map((t) => t.replaceAll('`', '').replaceAll('|', '/').trim())
			.filter(Boolean);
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
export const factPair = (fact: string): readonly [string, string] => {
	const dot = fact.indexOf(' · ');
	if (dot > 0) return [fact.slice(0, dot).trim(), fact.slice(dot + 3).trim()];
	const arrow = fact.indexOf(' → ');
	if (arrow > 0) {
		const before = fact.slice(0, arrow).trim();
		const after = fact.slice(arrow + 3).trim();
		const unitSplit = /^(.+?)\s+(\d[\d.,]*\s*\S+)$/.exec(before);
		if (unitSplit?.[1] && unitSplit[2]) return [unitSplit[1], `${unitSplit[2]} → ${after}`];
		const space = before.lastIndexOf(' ');
		if (space > 0 && /^\d/.test(before.slice(space + 1)))
			return [before.slice(0, space), `${before.slice(space + 1)} → ${after}`];
		return ['—', `${before} → ${after}`];
	}
	return ['—', fact];
};

/** Builds deduplicated recipients for an order event; the writer is excluded automatically. */
export function orderRecipients(
	actor: Actor,
	owners: readonly (Member | null | undefined)[]
): readonly NoticeRecipient[] {
	const writer = byOf(actor);
	const recipients: NoticeRecipient[] = [{ policy: 'manager' }, { policy: 'logistics' }];
	const seen = new Set<string>();
	for (const owner of owners) {
		if (!owner || owner === writer || seen.has(owner)) continue;
		seen.add(owner);
		recipients.push({ user: owner });
	}
	return recipients;
}

/** Builds deduplicated recipients for a credit-release event; the writer is excluded automatically. */
export function creditReleaseRecipients(
	actor: Actor,
	owners: readonly (Member | null | undefined)[]
): readonly NoticeRecipient[] {
	const writer = byOf(actor);
	const recipients: NoticeRecipient[] = [
		{ policy: 'manager' },
		{ policy: 'finance' },
		{ policy: 'logistics' }
	];
	const seen = new Set<string>();
	for (const owner of owners) {
		if (!owner || owner === writer || seen.has(owner)) continue;
		seen.add(owner);
		recipients.push({ user: owner });
	}
	return recipients;
}

const distinctMembers = (
	candidates: readonly (Member | null | undefined)[],
	excluded: ReadonlySet<Member>
): readonly Member[] => {
	const out: Member[] = [];
	const seen = new Set<string>();
	for (const id of candidates) {
		if (!id || excluded.has(id) || seen.has(id)) continue;
		seen.add(id);
		out.push(id);
	}
	return out.toSorted(compareAscii);
};

export type BuiltNotice = {
	readonly to: readonly NoticeRecipient[];
	readonly title: LocalizedMessage;
	readonly description: LocalizedMessage;
	readonly via: readonly ['email'];
	readonly link:
		| { readonly model: 'orders'; readonly id: Id<'orders'> }
		| { readonly model: 'credit_releases'; readonly id: Id<'credit_releases'> }
		| { readonly path: string };
	readonly once: string;
};

/** Pure kernel: builds strictly ONE notice per `CreditReleaseEvent` (one email per `credit_releases` record). */
export function buildCreditReleaseNotices(
	actor: Actor,
	events: readonly CreditReleaseEvent[],
	parties: ReadonlyMap<Id<'parties'>, string>,
	orderOwners: ReadonlyMap<Id<'orders'>, Member>,
	options?: {
		readonly excluded?: ReadonlySet<Member>;
		readonly roles?: RoleMembers | null;
	}
): readonly BuiltNotice[] {
	const writer = byOf(actor);
	const excluded = new Set<Member>(options?.excluded ?? []);
	if (writer) excluded.add(writer);
	const roles = options?.roles ?? null;

	return events.flatMap(({ action, release, deliveries }): readonly BuiltNotice[] => {
		if (deliveries.length === 0) return [];
		const partyName = parties.get(release.party) ?? release.party;
		const owners = deliveries.flatMap((d) =>
			d.order !== null && isOrderId(d.order) ? [orderOwners.get(d.order)] : []
		);
		const to: readonly NoticeRecipient[] =
			roles !== null
				? distinctMembers(
						[...roles.managers, ...(roles.finance ?? []), ...roles.logistics, ...owners],
						excluded
					).map((user) => ({ user }))
				: creditReleaseRecipients(actor, owners);
		if (to.length === 0) return [];

		const billsSummary = deliveries.map((d) => d.bill_number).join(', ');
		const raiseDetail =
			release.route === 'permanent' && release.raise_from !== null && release.raise_to !== null
				? `${moved(release.raise_from, release.raise_to)} ${release.currency}`
				: null;
		const badgesParts = [
			...(action === 'credit_approved' && raiseDetail ? [`\`${raiseDetail}\``] : []),
			`**${partyName}**`
		];
		const rows = deliveries.map((d) => {
			const detailParts: string[] = [];
			if (d.order_number) detailParts.push(d.order_number);
			if (action === 'credit_blocked' && d.block_reasons.length > 0)
				detailParts.push(
					d.block_reasons.map((r) => (r === 'over_limit' ? 'Over limit' : 'Overdue AR')).join(' + ')
				);
			if (action === 'credit_approved') detailParts.push(raiseDetail ?? 'One-time bypass');
			if (action === 'credit_bypassed')
				detailParts.push(d.released_by ?? release.released_by ?? 'Kingdee');
			if (action === 'credit_superseded') detailParts.push('Changed in Kingdee');
			return [d.bill_number, detailParts.join(' · ') || '—'] as const;
		});
		const titleRef = `${partyName}${billsSummary ? ` · ${billsSummary}` : ''}`;
		const items = tableRows(rows);
		return [
			{
				to,
				title: localized(`notifications.orders.${action}_one`, { order: titleRef }),
				description: localized(`notifications.orders.${action}_one_body`, {
					badges: badgesParts.join(' '),
					items
				}),
				via: ['email'] as const,
				link: { model: 'credit_releases' as const, id: release.id },
				once: `credit_release:${release.id}:${action}:${release.revision}:${stableHash(billsSummary)}`
			}
		];
	});
}

export type OrderStanding = {
	readonly id: Id<'orders'>;
	readonly owner: Member;
	readonly label: OrderLabel;
	readonly deliveries: readonly string[];
};

type PreparedOrderItem = {
	readonly key: string;
	readonly action: NonCreditAction;
	readonly orderId: Id<'orders'> | null;
	readonly label: OrderLabel;
	readonly under: readonly string[];
	readonly owners: readonly (Member | undefined)[];
	readonly dedupe: string;
};

/** Pure kernel: builds notices for one model-effect invocation (per-order, or grouped per recipient when one write touches 2+ orders). */
export function buildOrderNotices(
	actor: Actor,
	events: readonly DirectOrderEvent[],
	orders: ReadonlyMap<Id<'orders'>, OrderStanding>,
	options?: {
		readonly excluded?: ReadonlySet<Member>;
		readonly roles?: RoleMembers | null;
	}
): readonly BuiltNotice[] {
	const writer = byOf(actor);
	const excluded = new Set<Member>(options?.excluded ?? []);
	if (writer) excluded.add(writer);
	const roles = options?.roles ?? null;

	const grouped = new Map<string, DirectOrderEvent[]>();
	for (const e of events) {
		const k = `${e.action}:${e.order ?? e.named ?? ''}`;
		const list = grouped.get(k);
		if (list) list.push(e);
		else grouped.set(k, [e]);
	}
	const prepared: PreparedOrderItem[] = [];
	for (const [key, group] of grouped) {
		const [first] = group;
		if (!first) continue;
		const standing = first.order ? orders.get(first.order) : undefined;
		const label = standing?.label ?? (first.named ? labelFromNamed(first.named) : null);
		if (!label) continue;
		const facts = [...new Set(group.flatMap((e) => e.facts ?? []))];
		const under =
			facts.length > 0 && first.action !== 'created' ? facts : (standing?.deliveries ?? []);
		const owners = [standing?.owner, ...group.map((e) => e.former_owner)];
		const dedupe =
			first.dedupe ??
			`${first.action}:${first.order ?? label.number}:${stableHash(under.join('|'))}`;
		prepared.push({
			key,
			action: first.action,
			orderId: standing?.id ?? null,
			label,
			under,
			owners,
			dedupe
		});
	}
	if (prepared.length === 0) return [];

	const singleNotice = (item: PreparedOrderItem, to: readonly NoticeRecipient[]): BuiltNotice => {
		const badges = [item.label.badges, item.label.party ? `**${item.label.party}**` : '']
			.filter(Boolean)
			.join(' ');
		return {
			to,
			title: localized(`notifications.orders.${item.action}_one`, { order: item.label.title }),
			description: localized(`notifications.orders.${item.action}_one_body`, {
				badges,
				items: tableRows(item.under.map(factPair))
			}),
			via: ['email'] as const,
			link: item.orderId
				? { model: 'orders' as const, id: item.orderId }
				: { path: item.label.badges.includes('PO') ? '/app/purchasing' : '/app/sales' },
			once: item.dedupe
		};
	};

	if (roles === null) {
		return prepared.map((item) => singleNotice(item, orderRecipients(actor, item.owners)));
	}

	const byAction = new Map<NonCreditAction, PreparedOrderItem[]>();
	for (const item of prepared) {
		const list = byAction.get(item.action);
		if (list) list.push(item);
		else byAction.set(item.action, [item]);
	}
	const out: BuiltNotice[] = [];
	for (const [action, items] of byAction) {
		const perMember = new Map<Member, PreparedOrderItem[]>();
		for (const item of items) {
			const recipients = distinctMembers(
				[...roles.managers, ...roles.logistics, ...item.owners],
				excluded
			);
			for (const member of recipients) {
				const list = perMember.get(member);
				if (list) list.push(item);
				else perMember.set(member, [item]);
			}
		}
		const bySet = new Map<
			string,
			{ readonly items: readonly PreparedOrderItem[]; readonly members: Member[] }
		>();
		for (const [member, memberItems] of perMember) {
			const sorted = memberItems.toSorted((a, b) => compareAscii(a.label.number, b.label.number));
			const setKey = sorted.map((i) => i.key).join(',');
			const existing = bySet.get(setKey);
			if (existing) existing.members.push(member);
			else bySet.set(setKey, { items: sorted, members: [member] });
		}
		for (const { items: batch, members } of bySet.values()) {
			const to = members.toSorted(compareAscii).map((user) => ({ user }));
			if (batch.length === 1 && batch[0]) {
				out.push(singleNotice(batch[0], to));
				continue;
			}
			const rows = batch.map(
				(item) =>
					[
						item.label.number,
						item.label.badges,
						item.label.party,
						item.under.join('; ') || '—'
					] as const
			);
			out.push({
				to,
				title: localized(`notifications.orders.${action}_many`, { count: String(batch.length) }),
				description: localized(`notifications.orders.${action}_many_body`, {
					rows: tableRows(rows)
				}),
				via: ['email'] as const,
				link: {
					path: batch.every((item) => item.label.badges.includes('PO'))
						? '/app/purchasing'
						: '/app/sales'
				},
				once: `${action}:many:${stableHash(batch.map((i) => i.dedupe).join('|'))}`
			});
		}
	}
	return out;
}

const APPROVAL_WINDOW_MS = 5_000;

export const ORDER_HEADER_TERMS = [
	'direction',
	'party',
	'owner',
	'warehouse',
	'ordered_on',
	'estimated_delivery_date',
	'currency',
	'tax_inclusive',
	'payment_terms',
	'payment_time',
	'trade',
	'contact',
	'party_order_no',
	'delivery_address',
	'logistics_handler',
	'contract_remarks'
] as const;

type HeaderOrder = Pick<Row<'orders'>, 'id' | (typeof ORDER_HEADER_TERMS)[number]>;

/** Returns the subset of candidate orders whose commercial header terms changed compared to `prevById`. */
export function changedHeaderOrderIds(
	candidates: readonly HeaderOrder[],
	prevById: ReadonlyMap<Id<'orders'>, HeaderOrder>
): ReadonlySet<Id<'orders'>> {
	const changed = new Set<Id<'orders'>>();
	for (const order of candidates) {
		const before = prevById.get(order.id);
		if (!before) continue;
		if (
			ORDER_HEADER_TERMS.some((key) => JSON.stringify(before[key]) !== JSON.stringify(order[key]))
		) {
			changed.add(order.id);
		}
	}
	return changed;
}

/** Excludes the writer plus any requester/decider on an approval request closed within the approval window. */
export function excludedApprovalParticipants(
	requests: readonly {
		readonly requester: string;
		readonly closed_by: string | null;
		readonly closed_at: string | null;
		readonly $records: readonly string[];
	}[],
	targetIds: ReadonlySet<string>,
	writer: Member | null,
	nowMs: number
): ReadonlySet<Member> {
	const excluded = new Set<Member>();
	if (writer) excluded.add(writer);
	if (!writer || targetIds.size === 0) return excluded;
	for (const req of requests) {
		if (!req.$records.some((id) => targetIds.has(id))) continue;
		const decider = req.closed_by?.replace('member:', '') ?? null;
		if (req.requester !== writer && decider !== writer) continue;
		if (!Number.isNaN(nowMs) && req.closed_at !== null) {
			const closedMs = Date.parse(req.closed_at);
			if (!Number.isNaN(closedMs) && Math.abs(closedMs - nowMs) > APPROVAL_WINDOW_MS) continue;
		}
		if (isMemberId(req.requester)) excluded.add(req.requester);
		if (decider !== null && isMemberId(decider)) excluded.add(decider);
	}
	return excluded;
}

/** Resolves role member buckets (managers, logistics, optional finance) from team and active-user rows. */
export function membersByRole(
	teams: readonly Pick<Row<'sys_team'>, 'id' | 'policies'>[],
	users: readonly Pick<Row<'sys_user'>, 'id' | 'team'>[],
	includeFinance: boolean
): RoleMembers {
	const managerTeams = new Set(
		teams.filter((t) => t.policies.includes('manager')).map((t) => t.id)
	);
	const logisticsTeams = new Set(
		teams.filter((t) => t.policies.includes('logistics')).map((t) => t.id)
	);
	const financeTeams = new Set(
		includeFinance ? teams.filter((t) => t.policies.includes('finance')).map((t) => t.id) : []
	);
	const managers = users
		.filter((u) => u.team !== null && managerTeams.has(u.team))
		.map((u) => u.id);
	const logistics = users
		.filter((u) => u.team !== null && logisticsTeams.has(u.team))
		.map((u) => u.id);
	const finance = includeFinance
		? users.filter((u) => u.team !== null && financeTeams.has(u.team)).map((u) => u.id)
		: undefined;
	return { managers, logistics, ...(finance !== undefined ? { finance } : {}) };
}

/** Projects queried `told` order rows, logistics handlers, and user directory names into `OrderStanding` entries. */
export function buildOrderStandings(
	orders: readonly (Omit<Named, 'logistics_handler'> & {
		readonly id: Id<'orders'>;
		readonly lines: readonly {
			readonly product_name: string;
			readonly quantity: string;
			readonly unit: string;
			readonly group: { readonly estimated_delivery_date: string } | null;
		}[];
	})[],
	handlers: ReadonlyMap<Id<'orders'>, readonly Member[]>,
	userNames: ReadonlyMap<Member, string>
): ReadonlyMap<Id<'orders'>, OrderStanding> {
	return new Map(
		orders.map((order) => {
			const logisticsNames = (handlers.get(order.id) ?? []).flatMap(
				(id) => userNames.get(id) ?? []
			);
			const label = orderLabel(
				{ ...order, owner_name: userNames.get(order.owner) ?? order.owner_name },
				logisticsNames
			);
			const deliveries = order.lines
				.map(({ product_name, quantity, unit, group }) =>
					[group?.estimated_delivery_date, `${product_name} ${amount(quantity, unit)}`]
						.filter(Boolean)
						.join(' · ')
				)
				.toSorted(compareAscii);
			return [order.id, { id: order.id, owner: order.owner, label, deliveries }];
		})
	);
}

export type CreditReleaseUpdateEffectChange = {
	readonly before: Pick<Row<'credit_releases'>, 'source_status' | 'approval_status' | 'deliveries'>;
	readonly after: CreditReleaseEvent['release'] &
		Pick<
			Row<'credit_releases'>,
			'source_status' | 'approval_status' | 'approved_fids' | 'deliveries' | 'updated_at'
		>;
};

/** Derives all credit-release notification events (`credit_approved`, `credit_superseded`, `credit_bypassed`, `credit_blocked`) for an update batch. */
export function creditReleaseUpdateEvents(
	changes: readonly CreditReleaseUpdateEffectChange[]
): readonly CreditReleaseEvent[] {
	const events: CreditReleaseEvent[] = [];
	for (const { before, after } of changes) {
		const prevStatus = new Map(before.deliveries.map((d) => [d.fid, d.status]));
		if (before.approval_status === 'none' && after.approval_status === 'approved') {
			const chosen = new Set(after.approved_fids ?? []);
			const approvedDeliveries = after.deliveries.filter(
				(d) => chosen.size === 0 || chosen.has(d.fid)
			);
			if (approvedDeliveries.length > 0)
				events.push({
					action: 'credit_approved',
					release: after,
					deliveries: approvedDeliveries,
					at: after.updated_at
				});
		}
		if (
			before.approval_status === 'approved' &&
			before.source_status === 'blocked' &&
			after.source_status === 'blocked' &&
			after.approval_status === 'none'
		) {
			const stillBlocked = after.deliveries.filter((d) => d.status === 'blocked');
			if (stillBlocked.length > 0)
				events.push({
					action: 'credit_superseded',
					release: after,
					deliveries: stillBlocked
				});
		}
		const newlyBypassed = after.deliveries.filter(
			(d) => prevStatus.get(d.fid) !== 'bypassed' && d.status === 'bypassed'
		);
		if (newlyBypassed.length > 0)
			events.push({ action: 'credit_bypassed', release: after, deliveries: newlyBypassed });
		const newlyBlocked = after.deliveries.filter(
			(d) => prevStatus.get(d.fid) !== 'blocked' && d.status === 'blocked'
		);
		if (newlyBlocked.length > 0)
			events.push({ action: 'credit_blocked', release: after, deliveries: newlyBlocked });
	}
	return events;
}

export type OrderHeaderTermKey = (typeof ORDER_HEADER_TERMS)[number];

export type OrderHeaderFactRow = Pick<
	Row<'orders'>,
	OrderHeaderTermKey | 'party_name' | 'owner_name'
>;

export type OrderHeaderFactChange = {
	readonly before: OrderHeaderFactRow;
	readonly after: OrderHeaderFactRow;
};

/** Computes changed header term keys per order and collects distinct reference IDs needing display-name lookups. */
export function planOrderHeaderFactLookups(
	changes: readonly OrderHeaderFactChange[],
	isSystem: boolean
): {
	readonly edits: readonly (readonly OrderHeaderTermKey[])[];
	readonly warehouses: readonly Id<'warehouses'>[];
	readonly members: readonly Member[];
	readonly settlements: readonly Id<'settlements'>[];
	readonly contacts: readonly Id<'contacts'>[];
} {
	const edits = changes.map(({ before, after }) =>
		ORDER_HEADER_TERMS.filter(
			(key) =>
				JSON.stringify(before[key]) !== JSON.stringify(after[key]) &&
				!(isSystem && before[key] === null)
		)
	);
	const named = <
		K extends 'warehouse' | 'owner' | 'logistics_handler' | 'payment_terms' | 'contact'
	>(
		key: K
	) => [
		...new Set(
			changes.flatMap(({ before, after }, i) =>
				edits[i]?.includes(key) ? [before[key] ?? [], after[key] ?? []].flat() : []
			)
		)
	];
	return {
		edits,
		warehouses: named('warehouse'),
		members: [...new Set([...named('owner'), ...named('logistics_handler')])],
		settlements: named('payment_terms'),
		contacts: named('contact')
	};
}

/** Formats changed order header fields into human-readable `before → after` notice facts (`null` when no header term changed). */
export function formatOrderHeaderFacts(
	changes: readonly OrderHeaderFactChange[],
	edits: readonly (readonly OrderHeaderTermKey[])[],
	names: ReadonlyMap<string, string | null>
): readonly (readonly string[] | null)[] {
	return changes.map(({ before, after }, i) => {
		const keys = edits[i] ?? [];
		if (keys.length === 0) return null;
		return keys.flatMap((key) => {
			switch (key) {
				case 'party':
					return [moved(before.party_name, after.party_name)];
				case 'owner':
					return [
						moved(
							names.get(before.owner) ?? before.owner_name,
							names.get(after.owner) ?? after.owner_name
						)
					];
				case 'warehouse':
				case 'logistics_handler':
				case 'payment_terms':
				case 'contact':
					return [
						moved(
							names.get(before[key] ?? '') ?? before[key],
							names.get(after[key] ?? '') ?? after[key]
						)
					];
				case 'ordered_on':
				case 'estimated_delivery_date':
				case 'currency':
				case 'party_order_no':
				case 'payment_time':
				case 'delivery_address':
				case 'contract_remarks':
					return [moved(before[key], after[key])];
				case 'direction':
				case 'tax_inclusive':
				case 'trade':
					return [];
			}
		});
	});
}

export type OrderUpdateEffectRow = Pick<
	Row<'orders'>,
	'id' | 'revision' | 'owner' | 'linked' | 'archived' | 'kingdee' | 'created_at' | 'updated_at'
>;

export type OrderUpdateEffectChange = {
	readonly before: OrderUpdateEffectRow;
	readonly after: OrderUpdateEffectRow;
};

export type OrderUpdateEffectLine = Line &
	Pick<Row<'order_lines'>, 'id' | 'order' | 'created_at' | 'updated_at'>;

/** Identifies lines modified in the same transaction as a header edit so their pre-update snapshot can be fetched. */
export function planEditedOrderLineSnapshot(
	changes: readonly {
		readonly before: Pick<Row<'orders'>, 'updated_at'>;
		readonly after: Pick<Row<'orders'>, 'id' | 'updated_at'>;
	}[],
	facts: readonly (readonly string[] | null)[],
	currentLines: readonly Pick<Row<'order_lines'>, 'id' | 'order' | 'created_at' | 'updated_at'>[]
): {
	readonly editedLineIds: readonly Id<'order_lines'>[];
	readonly earliestBefore: Row<'orders'>['updated_at'] | undefined;
} {
	const currentByOrder = Map.groupBy(currentLines, (line) => line.order);
	const editedLineIds: Id<'order_lines'>[] = [];
	const beforeTimes: Row<'orders'>['updated_at'][] = [];
	for (const [i, { before, after }] of changes.entries()) {
		if (!facts[i]) continue;
		const lines = currentByOrder.get(after.id) ?? [];
		const updated = lines.filter(
			(line) => line.updated_at === after.updated_at && line.created_at !== after.updated_at
		);
		if (updated.length > 0 && before.updated_at < after.updated_at) {
			beforeTimes.push(before.updated_at);
			for (const line of updated) editedLineIds.push(line.id);
		}
	}
	return {
		editedLineIds: [...new Set(editedLineIds)],
		earliestBefore: beforeTimes.toSorted(compareAscii)[0]
	};
}

/** Merges header and nested line edits into order lifecycle notice events and identifies orders newly ended in Kingdee. */
export function buildOrderUpdateEffectEvents(
	changes: readonly OrderUpdateEffectChange[],
	facts: readonly (readonly string[] | null)[],
	currentLines: readonly OrderUpdateEffectLine[],
	prevLines: readonly (Line & Pick<Row<'order_lines'>, 'id'>)[]
): {
	readonly events: readonly DirectOrderEvent[];
	readonly endedOrderIds: readonly Id<'orders'>[];
} {
	const currentByOrder = Map.groupBy(currentLines, (line) => line.order);
	const prevById = new Map(prevLines.map((line) => [line.id, line]));
	const extraLineFacts = new Map<Id<'orders'>, string[]>();
	for (const [i, { after }] of changes.entries()) {
		if (!facts[i]) continue;
		const lines = currentByOrder.get(after.id) ?? [];
		const added: string[] = [];
		for (const line of lines) {
			if (line.created_at === after.updated_at && line.created_at !== after.created_at) {
				added.push(`+ ${lineFact(line)}`);
			} else if (line.updated_at === after.updated_at && line.updated_at !== after.created_at) {
				const old = prevById.get(line.id);
				if (old) added.push(...lineFacts(old, line));
			}
		}
		if (added.length > 0) extraLineFacts.set(after.id, added);
	}
	const events = changes.flatMap(({ before, after }, i): readonly DirectOrderEvent[] => {
		const order = after.id;
		const edit = facts[i];
		const lineChanges = extraLineFacts.get(order) ?? [];
		const combined = [...(edit ?? []), ...lineChanges];
		return [
			...(combined.length > 0
				? [
						{
							action: 'edited' as const,
							order,
							facts: combined,
							...(after.owner === before.owner ? {} : { former_owner: before.owner }),
							recordIds: [order],
							at: after.updated_at,
							dedupe: `edited:${order}:${after.revision}`
						}
					]
				: []),
			...(!before.linked && after.linked
				? [
						{
							action: 'sent' as const,
							order,
							recordIds: [order],
							at: after.updated_at,
							dedupe: `sent:${order}:${after.revision}`
						}
					]
				: []),
			...(kingdeeEnded(after) && !kingdeeEnded(before)
				? [
						{
							action: 'ended' as const,
							order,
							recordIds: [order],
							at: after.updated_at,
							dedupe: `ended:${order}:${after.revision}`
						}
					]
				: []),
			...(after.archived === before.archived
				? []
				: [
						{
							action: after.archived ? ('archived' as const) : ('restored' as const),
							order,
							recordIds: [order],
							at: after.updated_at,
							dedupe: `${after.archived ? 'archived' : 'restored'}:${order}:${after.revision}`
						}
					])
		];
	});
	const endedOrderIds = changes.flatMap(({ before, after }) =>
		kingdeeEnded(after) && !kingdeeEnded(before) ? [after.id] : []
	);
	return { events, endedOrderIds };
}
