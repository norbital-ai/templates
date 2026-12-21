// Who is told what, and when. A warning is a row of the Delivery plan's At risk list, sent to whoever can put it right,
// or one of the few things that list does not hold: a delivery coming up, reserved goods gone missing, stock grown old,
// an unpaid invoice, and a Kingdee connection that asks for someone.
import {
	msg,
	PlainDate,
	type AutomationCtx,
	type Id,
	type LocalizedMessage,
	type PlainMessageKey,
	type Row
} from '@norbital-ai/fuselage';
import { BigDecimal, Effect, Schema } from 'effect';
import { numeric } from './commercial.js';
import { risksOf, type Risk } from './delivery-risks.js';
import type { Delivery, OrderLine } from './projection.js';
import { addDays, formatQty, toBaseQty } from './quantities.js';
import type { AgedEntry } from './reports/accounts.js';
import type { ProductStock, Unplaced } from './stock-availability.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

type Member = Id<'sys_user'>;
/**
 * How each kind is told. `once`: when it is first found, and again only after it had gone. `worse`: also when it has gone
 * further. `daily`: every morning while it lasts. What is told at once is remembered in `check_alerts`.
 */
const told = {
	short: ['worse'],
	reserved_short: ['once', 'daily'],
	reminder: ['once'],
	late: ['daily'],
	late_total: ['daily'],
	late_purchase: ['daily'],
	details: ['daily'],
	old_stock: ['worse'],
	old_money: ['worse']
} as const satisfies Readonly<Record<string, readonly ('once' | 'worse' | 'daily')[]>>;
export type Warning = keyof typeof told;
type Remembered = Row<'check_alerts'>['check'];
const remembered = (kind: Warning): kind is Remembered => told[kind].some((how) => how !== 'daily');

/** One thing found: what it is about, how far it has gone, how it reads, and who should know. */
export type Finding = {
	readonly subject: string;
	readonly stage: string;
	readonly line: string;
	/** What belongs under that line. */
	readonly under?: readonly string[];
	readonly people: readonly Member[];
	/** The one order it is about, which its notice then opens. */
	readonly order?: Id<'orders'>;
	/** Whose order that is: their list opens its first order, since the report behind it is a manager's. */
	readonly owner?: Member;
};
/** A delivery that is short: its `subject` is the line. */
export type Shortage = Finding & { readonly product: Id<'products'> };
export type Findings = Readonly<Partial<Record<Warning, readonly Finding[]>>>;

/** A quantity as a notice writes it. Every recipient reads the same list, so its units are the trade's own. */
const amount = (quantity: BigDecimal.BigDecimal | string, unit: string) => {
	const text = typeof quantity === 'string' ? quantity : formatQty(quantity);
	return `${qtyToDisplay(text, unit) ?? text} ${displayUnit(unit, 'en') || unit}`;
};
const joined = (...parts: readonly (string | null | undefined)[]) =>
	parts.filter(Boolean).join(' · ');
const orderName = ({ orderNumber, batchLabel }: OrderLine) =>
	[orderNumber, batchLabel].filter(Boolean).join(' ');
const ZERO = BigDecimal.fromBigInt(0n);
const sumByUnit = (
	quantities: readonly { readonly quantity: string; readonly unit: string | null }[]
) =>
	[...Map.groupBy(quantities, ({ unit }) => displayUnit(unit ?? '', 'en') || (unit ?? ''))]
		.map(([shown, group]) => {
			const unit = group[0]?.unit ?? shown;
			return amount(
				BigDecimal.sumAll(
					group.map((one) => toBaseQty(one.quantity, one.unit ?? '', unit) ?? ZERO)
				),
				unit
			);
		})
		.join(', ');
const byStage = (a: Finding, b: Finding) => Number(b.stage) - Number(a.stage);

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
type Staff = ReturnType<typeof staffOf>;

/** As the warnings read it: every order whole, so that no line is others' (`stockParts`). */
type Stock = {
	readonly products: readonly ProductStock[];
	readonly unplaced: readonly Unplaced[];
};
/** What is told at once, whenever an order, a reservation or Kingdee's stock changes: short deliveries, missing goods. */
export function atOnce({ products }: Stock, staff: Staff) {
	const short: Shortage[] = [];
	const reserved_short: Finding[] = [];
	for (const product of products) {
		const { unit } = product.parts;
		const { deliveries, regions, known } = product.projection;
		if (!known || !unit) continue;
		for (const { line, answer } of deliveries)
			if (answer.kind === 'short' && line.kind === 'order')
				short.push({
					subject: line.lineId,
					stage: formatQty(answer.by),
					line: `${joined(orderName(line), product.product, line.date)} · −${amount(answer.by, unit)}${answer.until ? ` → ${answer.until}` : ''}`,
					...theirs(line, staff),
					product: product.$id
				});
		for (const { regionKey, reserved, stock } of regions) {
			if (!BigDecimal.isGreaterThan(reserved, stock)) continue;
			const there = deliveries.flatMap(({ line, reserved: own }) =>
				line.kind === 'order' && line.regionKey === regionKey && BigDecimal.isPositive(own)
					? [{ line, own }]
					: []
			);
			const region = product.regions.find(({ region_key }) => region_key === regionKey)?.region;
			reserved_short.push({
				subject: `${product.$id}:${regionKey ?? ''}`,
				stage: formatQty(BigDecimal.subtract(reserved, stock)),
				line: `${joined(product.product, region)}: ${amount(reserved, unit)} > ${amount(stock, unit)}`,
				under: there.map(({ line, own }) =>
					joined(orderName(line), line.ownerName, amount(own, unit), line.date)
				),
				people: [...there.flatMap(({ line }) => line.ownerId ?? []), ...staff('manager')]
			});
		}
	}
	return { short: short.sort(byStage), reserved_short: reserved_short.sort(byStage) };
}
/** Whoever can put a row right: its own salesperson or buyer, and the managers where it has none here. */
const ownerNameOf = (line: Delivery['line'] | null) =>
	line?.kind === 'order' ? line.ownerName : null;
const theirs = (
	{ ownerId, orderId }: { readonly ownerId: Member | null; readonly orderId: Id<'orders'> | null },
	staff: Staff
) => ({
	people: ownerId ? [ownerId] : staff('manager'),
	...(orderId ? { order: orderId } : {}),
	...(ownerId ? { owner: ownerId } : {})
});

/** What is told in the morning of orders: what comes up, what was not fulfilled by its date, and what needs putting right. */
export function everyMorning(input: {
	readonly today: PlainDate;
	readonly remindDays: number;
	readonly stock: Stock;
	readonly staff: Staff;
	readonly admins: readonly Member[];
	/** Who handles an order's logistics; everyone in logistics where nobody is named. */
	readonly handlers: ReadonlyMap<Id<'orders'>, readonly Member[]>;
}): Findings {
	const { today, staff, stock } = input;
	const risks = risksOf(stock);
	const of = (...kinds: readonly Risk<ProductStock>['reasons'][number]['kind'][]) =>
		risks.filter(({ reasons }) => reasons.some(({ kind }) => kinds.includes(kind)));
	const listed = (risk: Risk<ProductStock>): Finding => ({
		subject: risk.$id,
		stage: today,
		line: joined(
			risk.name,
			risk.productName,
			risk.line && amount(risk.line.openQty, risk.line.unit),
			risk.line?.date
		),
		...theirs(risk, staff)
	});
	const late = of('overdue_sale');
	return {
		reminder: upcoming(input),
		late: late.map(listed),
		// managers hear how much is waiting and with whom, not every order
		late_total: [...Map.groupBy(late, ({ ownerId }) => ownerId)]
			.sort(([, a], [, b]) => b.length - a.length)
			.map(([owner, own]): Finding => ({
				subject: owner ?? '',
				stage: today,
				line: `${ownerNameOf(own[0]?.line ?? null) ?? '—'}: ${own.length} · ${sumByUnit(own.flatMap(({ line }) => (line ? [{ quantity: line.openQty, unit: line.unit }] : [])))}`,
				people: staff('manager')
			})),
		// a purchase order that only Kingdee holds has nobody here to put it right
		late_purchase: of('overdue_purchase')
			.filter(({ orderId }) => orderId !== null)
			.map(listed),
		details: of('details').map((risk) => ({
			...listed(risk),
			// a product or a unit nobody here knows is an administrator's to add
			...(risk.reasons.some(
				(reason) =>
					reason.kind === 'details' &&
					(reason.missing === 'unknown_product' || reason.missing === 'unreadable')
			)
				? { people: input.admins }
				: {})
		}))
	};
}
/** Each order's goods due on one of the next days, told once to its salesperson and to who handles its logistics. */
const upcoming = ({
	today,
	remindDays,
	stock,
	handlers
}: Parameters<typeof everyMorning>[0]): readonly Finding[] => {
	const until = addDays(today, remindDays);
	const due = stock.products.flatMap(({ product, projection }) =>
		projection.deliveries.flatMap(({ line, answer, day }) =>
			line.kind === 'order' && line.orderId && line.ownerId && day <= until
				? [{ product, answer, line, order: line.orderId, owner: line.ownerId, date: day }]
				: []
		)
	);
	/** A delivery the projection has no goods for is marked; so is one it cannot tell. */
	const mark = (goods: readonly { readonly answer: Delivery['answer'] }[]) =>
		goods.some(({ answer }) => answer.kind === 'short')
			? '⚠ '
			: goods.some(({ answer }) => answer.kind === 'unknown')
				? '? '
				: '';
	return [...Map.groupBy(due, ({ order, date }) => `${order}:${date}`)]
		.flatMap(([subject, goods]) => {
			const [first] = goods;
			return first ? [{ subject, goods, first }] : [];
		})
		.sort(
			(a, b) =>
				a.first.date.localeCompare(b.first.date) ||
				a.first.line.orderNumber.localeCompare(b.first.line.orderNumber)
		)
		.map(({ subject, goods, first: { line, order, owner, date } }) => ({
			subject,
			stage: date,
			line: `${mark(goods)}${joined(
				orderName(line),
				date,
				goods.map((one) => `${one.product} ${amount(one.line.openQty, one.line.unit)}`).join(', ')
			)}`,
			people: [owner, ...(handlers.get(order) ?? [])],
			order
		}));
};
/** The orders with goods due on one of the next days. */
export const upcomingOrders = ({ products }: Stock, today: PlainDate, remindDays: number) => {
	const until = addDays(today, remindDays);
	return [
		...new Set(
			products.flatMap(({ projection }) =>
				projection.deliveries.flatMap(({ line, day }) =>
					line.kind === 'order' && line.orderId && day <= until ? [line.orderId] : []
				)
			)
		)
	];
};

/** The highest limit something has passed, as the ageing reports group it: 31 days is past 30, and 30 is not. */
export const passed = (age: number, limits: readonly number[]) =>
	limits.filter((limit) => age > limit).reduce<number | null>((a, b) => Math.max(a ?? b, b), null);

/** Lots past an age limit, counted from their first receipt into the company. One lot in two warehouses is one lot. */
export function oldStock(input: {
	readonly today: PlainDate;
	readonly limits: readonly number[];
	readonly lots: readonly {
		readonly product: { readonly id: string; readonly name: string } | null;
		readonly lot_number: string | null;
		readonly on_hand: string;
		readonly unit: string | null;
		readonly received_on: PlainDate | null;
	}[];
	readonly staff: Staff;
}): readonly Finding[] {
	return [...Map.groupBy(input.lots, (lot) => JSON.stringify([lot.product?.id, lot.lot_number]))]
		.flatMap(([subject, held]) => {
			const [lot] = held;
			if (!lot?.received_on) return [];
			const age = PlainDate.diffDays(input.today, lot.received_on);
			const limit = passed(age, input.limits);
			return limit === null ? [] : [{ subject, held, lot, age, limit, on: lot.received_on }];
		})
		.sort((a, b) => b.age - a.age)
		.map(({ subject, held, lot, age, limit, on }) => ({
			subject,
			stage: String(limit),
			line: joined(
				lot.product?.name,
				lot.lot_number,
				sumByUnit(held.map(({ on_hand, unit }) => ({ quantity: on_hand, unit }))),
				`${on} (${age}d)`
			),
			people: input.staff('manager', 'procurement')
		}));
}

const money = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Unpaid invoices past an age limit, on the receivables report's own figures. Related parties are not chased. */
export const oldMoney = (input: {
	readonly today: PlainDate;
	readonly limits: readonly number[];
	readonly entries: readonly AgedEntry[];
	readonly staff: Staff;
}): readonly Finding[] =>
	input.entries
		.flatMap((row) => {
			const { left, days_overdue: age, related_party } = row;
			const limit = age === null ? null : passed(age, input.limits);
			return left === null || age === null || limit === null || related_party
				? []
				: [{ row, left, age, limit }];
		})
		.sort((a, b) => b.age - a.age)
		.map(
			({
				row: { ledger, code, reference, party_name, currency, due_on, order, owner },
				left,
				age,
				limit
			}) => ({
				subject: `${ledger}:${code}`,
				stage: String(limit),
				line: joined(
					reference,
					party_name,
					`${currency} ${money.format(numeric(left))}`,
					`${due_on} (${age}d)`
				),
				people: [...(owner ? [owner] : []), ...input.staff('finance')],
				...(order ? { order } : {}),
				...(owner ? { owner } : {})
			})
		);

type Said = { readonly count: number; readonly items: string };
type Text = {
	readonly title: PlainMessageKey | LocalizedMessage;
	readonly description: PlainMessageKey | LocalizedMessage;
};
/** A notice that counts what it found, and lists it. */
const counted =
	(kind: Exclude<Warning, 'reminder' | 'late_total'>) =>
	({ count, items }: Said): Text => ({
		title: msg(`notifications.checks.${kind}_title`, { count }),
		description: msg(`notifications.checks.${kind}_body`, { items })
	});
const plan = (risk: string) => `/app/operations/trade/orders?tab=plan&risk=${risk}`;
const stockTab = '/app/operations/warehouse/stock?tab=stock';
/** What each kind says and where it opens. The inbox keeps one line for each place, so missing goods open their product. */
const notices: Readonly<
	Record<
		Warning,
		{ readonly opens: (worst: string) => string; readonly says: (said: Said) => Text }
	>
> = {
	short: { opens: () => plan('shortage'), says: counted('short') },
	reserved_short: {
		opens: (worst) => `${stockTab}&product=${worst}`,
		says: counted('reserved_short')
	},
	reminder: {
		opens: () => '/app/operations/trade/orders',
		says: ({ count, items }) => ({
			title: msg('notifications.checks.reminder_title', { count }),
			description: /^[⚠?]/m.test(items)
				? msg('notifications.checks.reminder_marked', { items })
				: msg('notifications.checks.reminder_body', { items })
		})
	},
	late: { opens: () => '/app/operations/trade/orders', says: counted('late') },
	late_total: {
		opens: () => plan('overdue_sale'),
		says: ({ items }) => ({
			title: 'notifications.checks.late_total_title',
			description: msg('notifications.checks.late_total_body', { items })
		})
	},
	late_purchase: { opens: () => plan('overdue_purchase'), says: counted('late_purchase') },
	details: { opens: () => plan('details'), says: counted('details') },
	old_stock: { opens: () => stockTab, says: counted('old_stock') },
	old_money: {
		opens: () => '/app/operations/analysis/reports?tab=aging',
		says: counted('old_money')
	}
};
const warningKinds = [
	'short',
	'reserved_short',
	'reminder',
	'late',
	'late_total',
	'late_purchase',
	'details',
	'old_stock',
	'old_money'
] as const satisfies readonly Warning[];

/**
 * Where a person's notice opens: the order when it is about one, the first order of a list of their own (late
 * deliveries likewise), and otherwise the page that lists them all.
 */
export const noticeLink = (kind: Warning, user: Member, found: readonly Finding[]) => {
	const [first] = found;
	return first?.order &&
		(found.length === 1 || kind === 'late' || found.every(({ owner }) => owner === user))
		? { model: 'orders' as const, id: first.order }
		: { path: notices[kind].opens(first?.subject ?? '') };
};

/** How much of a notice's list is written out; the rest is a count. */
const LIST_LINES = 15;
const listed = (found: readonly Finding[]) => {
	const items: string[] = [];
	let written = 0;
	for (const { line, under = [] } of found) {
		if (written > 0 && items.length + 1 + under.length > LIST_LINES) break;
		items.push(line, ...under.map((text) => `    ${text}`));
		written += 1;
	}
	if (written < found.length) items.push(`… +${found.length - written}`);
	return items.join('\n');
};

type TellCtx = Pick<AutomationCtx, 'query' | 'act' | 'notify'> & {
	readonly trigger: { readonly id: Id<'sys_run'> };
};
/** What a run remembers it told, of the kinds it looked for. */
type Told = Pick<Row<'check_alerts'>, 'id' | 'check' | 'subject' | 'stage' | 'revision'>;
/**
 * Tells each person, in one notice for each kind, what was found and they have not heard. A kind that was looked for and
 * not found is given as an empty list: what no longer holds is forgotten, so it is told again if it comes back.
 */
export const tell = Effect.fnUntraced(function* (ctx: TellCtx, found: Findings, morning: boolean) {
	const kept = warningKinds.filter((kind) => found[kind] !== undefined).filter(remembered);
	const { check_alerts } = yield* ctx.query({
		check_alerts: {
			where: { check: { in: kept } },
			fields: ['check', 'subject', 'stage', 'revision'],
			limit: 10_000
		}
	});
	const { news, added, moved, gone } = telling(found, check_alerts.rows, morning);
	if (news.length > 0)
		yield* ctx.notify(
			news.map(({ kind, user, found: own }) => ({
				to: [{ user }],
				...notices[kind].says({ count: own.length, items: listed(own) }),
				link: noticeLink(kind, user, own),
				// a retried run says it once
				once: `${ctx.trigger.id}:${kind}:${user}`
			}))
		);
	if (added.length + moved.length + gone.length === 0) return;
	yield* ctx.act({
		...(added.length > 0 ? { 'check_alerts.create': added } : {}),
		...(moved.length > 0 ? { 'check_alerts.update': moved } : {}),
		...(gone.length > 0
			? {
					'check_alerts.delete': gone.map(({ id, revision }) => ({ target: { id, revision } }))
				}
			: {})
	});
});
/**
 * Who hears what of what was found, by what was told before (`check_alerts`): each person's findings of each kind, and
 * what is remembered anew, has gone further, or is forgotten.
 */
export function telling(found: Findings, alerts: readonly Told[], morning: boolean) {
	const looked = warningKinds.filter((kind) => found[kind] !== undefined);
	const before = new Map(alerts.map((row) => [`${row.check}:${row.subject}`, row]));
	const now = new Set<string>();
	const added: { check: Remembered; subject: string; stage: string }[] = [];
	const moved: { target: { id: Id<'check_alerts'>; revision: number }; set: { stage: string } }[] =
		[];
	const news: { kind: Warning; user: Member; found: Finding[] }[] = [];
	for (const kind of looked) {
		const how: readonly string[] = told[kind];
		const theirs = new Map<Member, Finding[]>();
		for (const finding of found[kind] ?? []) {
			const { subject, stage } = finding;
			const was = before.get(`${kind}:${subject}`);
			now.add(`${kind}:${subject}`);
			if (remembered(kind)) {
				if (!was) added.push({ check: kind, subject, stage });
				else if (was.stage !== stage)
					moved.push({ target: { id: was.id, revision: was.revision }, set: { stage } });
			}
			const heard =
				(morning && how.includes('daily')) ||
				(remembered(kind) &&
					(!was || (how.includes('worse') && Number(stage) > Number(was.stage))));
			if (heard)
				for (const user of new Set(finding.people))
					theirs.set(user, [...(theirs.get(user) ?? []), finding]);
		}
		for (const [user, own] of theirs) news.push({ kind, user, found: own });
	}
	const gone = alerts.filter((row) => !now.has(`${row.check}:${row.subject}`));
	return { news, added, moved, gone };
}

/** A connected ledger whose read asks for a person while it succeeds. Fuselage tells of one that fails. */
const Attention = Schema.Struct({
	state: Schema.Literal('connected'),
	health: Schema.Struct({
		state: Schema.Literal('attention'),
		code: Schema.optionalKey(Schema.NullOr(Schema.String)),
		message: Schema.optionalKey(Schema.NullOr(Schema.String))
	}),
	failing: Schema.optionalKey(Schema.Record(Schema.String, Schema.String))
});
const reasons: Readonly<Record<string, PlainMessageKey>> = {
	windowLag: 'notifications.source_health.window_lag',
	lockOff: 'notifications.source_health.lock_off'
};
/** What a ledger's reads ask of the administrators: a read that fell behind, or records Kingdee holds back. */
export const attentionNotices = (
	ledgers: readonly { readonly id: string; readonly name: string; readonly status: unknown }[],
	admins: readonly Member[],
	today: AutomationCtx['today']
) =>
	ledgers.flatMap(({ id, name, status }) => {
		if (!Schema.is(Attention)(status) || Object.keys(status.failing ?? {}).length > 0) return [];
		const { code, message } = status.health;
		return [
			{
				to: admins.map((user) => ({ user })),
				title: msg('notifications.source_health.attention_title', { name }),
				description:
					message != null
						? msg('notifications.source_health.detail', { message })
						: ((code == null ? undefined : reasons[code]) ??
							('notifications.source_health.check_status' as const)),
				// one notice a day of one thing
				once: `${id}:attention:${today}:${message ?? code ?? ''}`
			}
		];
	});
/** Tells the administrators what a ledger's reads ask of them. */
export const tellAttention = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'notify' | 'today'>,
	ledgers: readonly { readonly id: string; readonly name: string; readonly status: unknown }[],
	admins: readonly Member[]
) {
	const asking = attentionNotices(ledgers, admins, ctx.today);
	if (asking.length > 0) yield* ctx.notify(asking);
});
