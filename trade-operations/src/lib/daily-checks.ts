import { BigDecimal, Effect } from 'effect';
import {
	msg,
	PlainDate,
	type AutomationCtx,
	type Id,
	type LocalizedMessage,
	type PlainMessageKey,
	type Row
} from '@norbital-ai/fuselage';
import { project, type Delivery, type Flag, type OpenLine } from './projection.js';
import type { StockParts } from './stock-availability.js';
import { addDays, formatQty, toBaseQty } from './quantities.js';
import { numeric } from './commercial.js';
import { estimateAging } from './reports.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

type Member = Id<'sys_user'>;
type Remembered = Row<'check_alerts'>['check'];
/** What lasts until it is put right and is told every morning, so nothing about it is remembered. */
type Daily = 'late' | 'late_total' | 'late_purchase' | 'no_quantity' | Exclude<Flag, 'held'>;
export type Check = Remembered | Daily;
/** One thing a check found: what it is about, how far it has gone, how it reads, and who should know. */
export type Finding = {
	readonly subject: string;
	readonly stage: string;
	readonly lines: readonly string[];
	readonly people: readonly Member[];
	/** The one order it is about, which its notice then opens. */
	readonly order?: Id<'orders'>;
	/** Whose order that is: their list opens its first order, since the report behind it is a manager's. */
	readonly owner?: Member;
};
/** A delivery that is short: its `subject` is the line. */
export type Shortage = Finding & { readonly product: Id<'products'> };

const ZERO = BigDecimal.fromBigInt(0n);
/** How much of a notice's list is written out; the rest is a count. */
const LIST_LINES = 15;

/** A quantity as a notice writes it. Every recipient reads the same list, so its units are the trade's own. */
const amount = (quantity: BigDecimal.BigDecimal | string, unit: string) => {
	const text = typeof quantity === 'string' ? quantity : formatQty(quantity);
	return `${qtyToDisplay(text, unit) ?? text} ${displayUnit(unit, 'en') || unit}`;
};
const orderName = (line: Pick<OpenLine, 'orderNumber' | 'batchLabel'>) =>
	[line.orderNumber, line.batchLabel].filter(Boolean).join(' ');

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

/** A sales order's goods due on one day: what a delivery reminder and a late notice are about. */
type Due = {
	readonly order: Id<'orders'>;
	readonly owner: Member;
	readonly ownerName: string;
	readonly name: string;
	readonly date: PlainDate;
	/** `answer` is `null` once the date has passed: there is nothing left to foresee. */
	readonly goods: { readonly text: string; readonly answer: Delivery['answer']['kind'] | null }[];
	readonly quantities: { readonly quantity: BigDecimal.BigDecimal; readonly unit: string }[];
};
const sumByUnit = (quantities: Due['quantities']) =>
	[...Map.groupBy(quantities, ({ unit }) => displayUnit(unit, 'en') || unit)]
		.map(([shown, group]) => {
			const unit = group[0]?.unit ?? shown;
			return amount(
				BigDecimal.sumAll(group.map((one) => toBaseQty(one.quantity, one.unit, unit) ?? ZERO)),
				unit
			);
		})
		.join(', ');

/**
 * What the stock checks find today, from each product's projection: which deliveries are short, where more is reserved
 * than Kingdee holds, what is due or needs putting right, what was not fulfilled by its date, and what cannot be placed
 * at all.
 */
export function stockFindings(input: {
	readonly today: PlainDate;
	readonly remindDays: number;
	readonly parts: StockParts;
	readonly staff: Staff;
	readonly admins: readonly Member[];
	/** Who handles an order's logistics; everyone in logistics where nobody is named. */
	readonly handlers: (order: Id<'orders'>) => readonly Member[];
}) {
	const { today, staff, parts } = input;
	const until = addDays(today, input.remindDays);
	const due = new Map<string, Due>();
	const short: Shortage[] = [];
	const reservedShort: Finding[] = [];
	const latePurchases: Finding[] = [];
	const unreadable: Finding[] = [];
	const flagged: Record<Exclude<Flag, 'held'> | 'no_quantity', Finding[]> = {
		no_date: [],
		no_warehouse: [],
		unaudited: [],
		no_quantity: []
	};
	/** Whoever must act on a row: its own salesperson or buyer, and the managers where it has none here. */
	const theirs = (line: Pick<OpenLine, 'ownerId'>) =>
		line.ownerId ? [line.ownerId] : staff('manager');
	const about = (line: Pick<OpenLine, 'orderId' | 'ownerId'>) => ({
		...(line.orderId ? { order: line.orderId } : {}),
		...(line.ownerId ? { owner: line.ownerId } : {})
	});
	for (const { product, unit, stock, lines } of parts.products) {
		const projection = project({ today, stock, unit, lines });
		const isDue = (line: OpenLine, answer: Due['goods'][number]['answer']) => {
			const { orderId: order, ownerId: owner, date } = line;
			if (!order || !owner || date === null || date > until) return;
			const key = JSON.stringify([order, date]);
			const found = due.get(key) ?? {
				order,
				owner,
				ownerName: line.ownerName ?? '',
				name: orderName(line),
				date,
				goods: [],
				quantities: []
			};
			due.set(key, found);
			found.goods.push({ text: `${product.name} ${amount(line.openQty, line.unit)}`, answer });
			found.quantities.push({
				quantity: BigDecimal.fromStringUnsafe(line.openQty),
				unit: line.unit
			});
		};
		if (projection.stocked && !projection.known)
			unreadable.push({
				subject: product.id,
				stage: today,
				lines: [product.name],
				people: input.admins
			});
		for (const delivery of projection.deliveries) {
			const { line, answer } = delivery;
			const name = `${orderName(line)} · ${product.name}`;
			for (const flag of delivery.flags)
				if (flag !== 'held')
					flagged[flag].push({
						subject: line.lineId,
						stage: today,
						lines: [name],
						people: theirs(line),
						...about(line)
					});
			if (answer.kind === 'short' && unit)
				short.push({
					subject: line.lineId,
					stage: formatQty(answer.by),
					lines: [
						`${name} · ${line.date ?? ''} · −${amount(answer.by, unit)}${answer.until ? ` → ${answer.until}` : ''}`
					],
					people: theirs(line),
					product: product.id,
					...about(line)
				});
			isDue(line, answer.kind);
		}
		for (const { line, why } of projection.uncounted) {
			if (why === 'passed' && line.direction === 'sales') {
				isDue(line, null);
				continue;
			}
			// a purchase order that only Kingdee holds has nobody here to put it right
			if (why === 'passed' && !line.orderId) continue;
			(why === 'passed' ? latePurchases : flagged.no_date).push({
				subject: line.lineId,
				stage: today,
				lines: [
					why === 'passed'
						? `${orderName(line)} · ${product.name} · ${amount(line.openQty, line.unit)} · ${line.date ?? ''}`
						: `${orderName(line)} · ${product.name}`
				],
				people: theirs(line),
				...about(line)
			});
		}
		if (!projection.known || !unit) continue;
		for (const region of projection.regions) {
			if (!BigDecimal.isGreaterThan(region.reserved, region.stock)) continue;
			const there = projection.deliveries.filter(
				(delivery) =>
					delivery.line.regionKey === region.regionKey && BigDecimal.isPositive(delivery.reserved)
			);
			reservedShort.push({
				subject: `${product.id}:${region.regionKey ?? ''}`,
				stage: formatQty(BigDecimal.subtract(region.reserved, region.stock)),
				lines: [
					`${[product.name, parts.regionLabel(region.regionKey)].filter(Boolean).join(' · ')}: ${amount(region.reserved, unit)} > ${amount(region.stock, unit)}`,
					...there.map(
						({ line, reserved }) =>
							`    ${orderName(line)} · ${line.ownerName ?? ''} · ${amount(reserved, unit)} · ${line.date ?? ''}`
					)
				],
				people: [...there.flatMap(({ line }) => line.ownerId ?? []), ...staff('manager')]
			});
		}
	}
	for (const row of parts.unplaced)
		if (row.why === 'no_quantity')
			flagged.no_quantity.push({
				subject: `${row.reference}:${row.product}`,
				stage: today,
				lines: [`${row.reference} · ${row.product}`],
				people: theirs(row),
				...about(row)
			});

	const inOrder = [...due.values()].sort(
		(a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)
	);
	const ahead = inOrder.filter((delivery) => delivery.date >= today);
	const late = inOrder.filter((delivery) => delivery.date < today);
	const found = (delivery: Due, mark: string, people: readonly Member[]): Finding => ({
		subject: `${delivery.order}:${delivery.date}`,
		stage: delivery.date,
		lines: [
			`${mark}${delivery.name} · ${delivery.date} · ${delivery.goods.map(({ text }) => text).join(', ')}`
		],
		people,
		order: delivery.order
	});
	/** A delivery the projection has no goods for is marked; so is one it cannot tell. */
	const mark = ({ goods }: Due) =>
		goods.some(({ answer }) => answer === 'short')
			? '⚠ '
			: goods.some(({ answer }) => answer === 'unknown')
				? '? '
				: '';
	return {
		reminder: ahead.map((delivery) =>
			found(delivery, mark(delivery), [delivery.owner, ...input.handlers(delivery.order)])
		),
		short: short.sort((a, b) => Number(b.stage) - Number(a.stage)),
		reserved_short: reservedShort.sort((a, b) => Number(b.stage) - Number(a.stage)),
		unplaced: parts.unplaced.flatMap((row): Finding[] =>
			row.why === 'unknown_product'
				? [
						{
							subject: `${row.reference}:${row.product}`,
							stage: today,
							lines: [`${row.reference} · ${row.product}`],
							people: input.admins
						}
					]
				: []
		),
		unreadable,
		late: late.map((delivery) => found(delivery, '', [delivery.owner])),
		// managers hear how much is waiting and with whom, not every order
		late_total: [...Map.groupBy(late, ({ owner }) => owner)]
			.map(([owner, theirs]) => ({ owner, theirs }))
			.sort((a, b) => b.theirs.length - a.theirs.length)
			.map(({ owner, theirs }): Finding => ({
				subject: owner,
				stage: today,
				lines: [
					`${theirs[0]?.ownerName ?? ''}: ${theirs.length} · ${sumByUnit(theirs.flatMap(({ quantities }) => quantities))}`
				],
				people: staff('manager')
			})),
		late_purchase: latePurchases,
		...flagged
	};
}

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
	const lots = Map.groupBy(
		input.lots.filter((lot) => lot.received_on !== null),
		(lot) => JSON.stringify([lot.product?.id, lot.lot_number])
	);
	return [...lots]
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
			lines: [
				[
					lot.product?.name,
					lot.lot_number,
					sumByUnit(
						held.map(({ on_hand, unit }) => ({
							quantity: BigDecimal.fromStringUnsafe(on_hand),
							unit: unit ?? ''
						}))
					),
					`${on} (${age}d)`
				]
					.filter(Boolean)
					.join(' · ')
			],
			people: input.staff('manager', 'procurement')
		}));
}

/** Unpaid invoices past an age limit, on the receivables report's own figures. Related parties are not chased. */
export function oldMoney(input: {
	readonly today: PlainDate;
	readonly limits: readonly number[];
	readonly rows: ReturnType<typeof estimateAging>;
	readonly related: ReadonlySet<string>;
	readonly owners: ReadonlyMap<string, Member>;
	readonly staff: Staff;
}): readonly Finding[] {
	return input.rows
		.flatMap((row) => {
			if (row.kind !== 'open_item' || !row.due_on) return [];
			const owed = BigDecimal.fromStringUnsafe(row.estimated_balance ?? row.balance);
			const age = PlainDate.diffDays(input.today, row.due_on);
			const limit = passed(age, input.limits);
			return limit === null ||
				!BigDecimal.isPositive(owed) ||
				input.related.has(`${row.ledger}:${row.party}`)
				? []
				: [{ row, owed, age, limit, due_on: row.due_on }];
		})
		.sort((a, b) => b.age - a.age)
		.map(({ row, owed, age, limit, due_on }) => {
			const owner = row.order ? input.owners.get(row.order) : undefined;
			return {
				subject: `${row.ledger}:${row.contact_id ?? row.invoice ?? row.reference}`,
				stage: String(limit),
				lines: [
					`${row.reference} · ${row.party_name} · ${row.currency} ${money.format(numeric(BigDecimal.format(owed)))} · ${due_on} (${age}d)`
				],
				people: [...(owner ? [owner] : []), ...input.staff('finance')],
				...(row.order ? { order: row.order } : {}),
				...(owner ? { owner } : {})
			};
		});
}
const money = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Whether something already told has gone far enough to be told again. */
const further: Readonly<Record<Remembered, (was: string, now: string) => boolean>> = {
	// another date is another subject, so a delivery is reminded once for each date it is given
	reminder: () => false,
	short: (was, now) => Number(now) > Number(was),
	reserved_short: () => false,
	unplaced: () => false,
	unreadable: () => false,
	lock_off: () => false,
	old_stock: (was, now) => Number(now) > Number(was),
	old_money: (was, now) => Number(now) > Number(was)
};
/** Where a notice opens. The inbox keeps one line per place, so missing reserved goods open their worst product, and
 * late deliveries their oldest order, and each stays apart. */
const pathOf = (check: Check, worst: string) =>
	paths[check] + (paths[check].endsWith('=') ? worst : '');
const paths: Readonly<Record<Check, string>> = {
	reminder: '/app/operations/trade/orders',
	late: '/app/operations/trade/orders',
	late_total: '/app/operations/trade/orders?tab=plan&risk=overdue_sale',
	late_purchase: '/app/operations/trade/orders?tab=plan&risk=overdue_purchase',
	short: '/app/operations/trade/orders?tab=plan&risk=shortage',
	no_date: '/app/operations/trade/orders?tab=plan&risk=details',
	no_warehouse: '/app/operations/trade/orders?tab=plan&risk=details',
	unaudited: '/app/operations/trade/orders?tab=plan&risk=details',
	no_quantity: '/app/operations/trade/orders?tab=plan&risk=details',
	unplaced: '/app/operations/trade/orders?tab=plan&risk=details',
	unreadable: '/app/operations/warehouse/stock?tab=stock',
	lock_off: '/app/operations/warehouse/stock?tab=stock',
	reserved_short: '/app/operations/warehouse/stock?tab=stock&product=',
	old_stock: '/app/operations/warehouse/stock?tab=stock',
	old_money: '/app/operations/analysis/reports?tab=aging'
};
type Said = { readonly count: number; readonly items: string };
const notices: Readonly<
	Record<
		Check,
		(said: Said) => {
			readonly title: PlainMessageKey | LocalizedMessage;
			readonly description: PlainMessageKey | LocalizedMessage;
		}
	>
> = {
	reminder: ({ count, items }) => ({
		title: msg('notifications.checks.reminder_title', { count }),
		description: /^[⚠?]/m.test(items)
			? msg('notifications.checks.reminder_marked', { items })
			: msg('notifications.checks.reminder_body', { items })
	}),
	short: ({ count, items }) => ({
		title: msg('notifications.checks.short_title', { count }),
		description: msg('notifications.checks.short_body', { items })
	}),
	reserved_short: ({ count, items }) => ({
		title: msg('notifications.checks.reserved_short_title', { count }),
		description: msg('notifications.checks.reserved_short_body', { items })
	}),
	unplaced: ({ count, items }) => ({
		title: msg('notifications.checks.unplaced_title', { count }),
		description: msg('notifications.checks.unplaced_body', { items })
	}),
	unreadable: ({ count, items }) => ({
		title: msg('notifications.checks.unreadable_title', { count }),
		description: msg('notifications.checks.unreadable_body', { items })
	}),
	lock_off: () => ({
		title: 'notifications.checks.lock_off_title',
		description: 'notifications.checks.lock_off_body'
	}),
	late_purchase: ({ count, items }) => ({
		title: msg('notifications.checks.late_purchase_title', { count }),
		description: msg('notifications.checks.late_purchase_body', { items })
	}),
	no_date: ({ count, items }) => ({
		title: msg('notifications.checks.no_date_title', { count }),
		description: msg('notifications.checks.no_date_body', { items })
	}),
	no_warehouse: ({ count, items }) => ({
		title: msg('notifications.checks.no_warehouse_title', { count }),
		description: msg('notifications.checks.no_warehouse_body', { items })
	}),
	unaudited: ({ count, items }) => ({
		title: msg('notifications.checks.unaudited_title', { count }),
		description: msg('notifications.checks.unaudited_body', { items })
	}),
	no_quantity: ({ count, items }) => ({
		title: msg('notifications.checks.no_quantity_title', { count }),
		description: msg('notifications.checks.no_quantity_body', { items })
	}),
	late: ({ count, items }) => ({
		title: msg('notifications.checks.late_title', { count }),
		description: msg('notifications.checks.late_body', { items })
	}),
	late_total: ({ items }) => ({
		title: 'notifications.checks.late_total_title',
		description: msg('notifications.checks.late_total_body', { items })
	}),
	old_stock: ({ count, items }) => ({
		title: msg('notifications.checks.old_stock_title', { count }),
		description: msg('notifications.checks.old_stock_body', { items })
	}),
	old_money: ({ count, items }) => ({
		title: msg('notifications.checks.old_money_title', { count }),
		description: msg('notifications.checks.old_money_body', { items })
	})
};

/**
 * Where a person's notice opens: the order when it is about one, the first order of a list of their own (late
 * deliveries likewise), and otherwise the page that lists them all.
 */
export const noticeLink = (check: Check, user: Member, found: readonly Finding[]) => {
	const [only] = found;
	return only?.order &&
		(found.length === 1 || check === 'late' || found.every(({ owner }) => owner === user))
		? { model: 'orders' as const, id: only.order }
		: { path: pathOf(check, only?.subject ?? '') };
};

type ChecksCtx = Pick<AutomationCtx, 'query' | 'act' | 'notify'> & {
	readonly trigger: { readonly id: Id<'sys_run'> };
};
/** One notice to each person, holding everything this check found that concerns them. */
const notify = Effect.fnUntraced(function* (
	ctx: ChecksCtx,
	check: Check,
	findings: readonly Finding[]
) {
	const theirs = new Map<Member, Finding[]>();
	for (const finding of findings)
		for (const member of new Set(finding.people))
			theirs.set(member, [...(theirs.get(member) ?? []), finding]);
	if (theirs.size === 0) return;
	yield* ctx.notify(
		[...theirs].map(([user, found]) => {
			const items: string[] = [];
			let written = 0;
			for (const { lines } of found) {
				if (written > 0 && items.length + lines.length > LIST_LINES) break;
				items.push(...lines);
				written += 1;
			}
			if (written < found.length) items.push(`… +${found.length - written}`);
			return {
				to: [{ user }],
				...notices[check]({ count: found.length, items: items.join('\n') }),
				link: noticeLink(check, user, found),
				// a retried run says it once
				once: `${ctx.trigger.id}:${check}:${user}`
			};
		})
	);
});

/**
 * Tells people what a check found and they have not heard: something new, something that went further, or, where the
 * check repeats every morning, all of it. What no longer holds is forgotten, so it is told again if it comes back.
 */
export const tell = Effect.fnUntraced(function* (
	ctx: ChecksCtx,
	check: Remembered,
	findings: readonly Finding[],
	repeat: boolean
) {
	const { check_alerts } = yield* ctx.query({
		check_alerts: {
			where: { check: { eq: check } },
			fields: ['subject', 'stage', 'revision'],
			limit: 10_000
		}
	});
	const told = new Map(check_alerts.rows.map((row) => [row.subject, row]));
	yield* notify(
		ctx,
		check,
		findings.filter(({ subject, stage }) => {
			const was = told.get(subject);
			return repeat || !was || further[check](was.stage, stage);
		})
	);
	const found = new Set(findings.map(({ subject }) => subject));
	const added = findings.filter(({ subject }) => !told.has(subject));
	const moved = findings.flatMap(({ subject, stage }) => {
		const was = told.get(subject);
		return was && was.stage !== stage
			? [{ target: { id: was.id, revision: was.revision }, set: { stage } }]
			: [];
	});
	const gone = check_alerts.rows.filter(({ subject }) => !found.has(subject));
	if (added.length + moved.length + gone.length === 0) return;
	yield* ctx.act({
		...(added.length > 0
			? {
					'check_alerts.create': added.map(({ subject, stage }) => ({ check, subject, stage }))
				}
			: {}),
		...(moved.length > 0 ? { 'check_alerts.update': moved } : {}),
		...(gone.length > 0
			? {
					'check_alerts.delete': gone.map(({ id, revision }) => ({ target: { id, revision } }))
				}
			: {})
	});
});
/** Tells what is repeated every morning until it is cleared. */
export const tellDaily = (ctx: ChecksCtx, check: Daily, found: readonly Finding[]) =>
	notify(ctx, check, found);
