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
import type { ProductParts } from './stock-availability.js';
import {
	addDays,
	assessSupply,
	formatQty,
	toBaseQty,
	uncovered,
	windowEnd,
	type Movement,
	type OpenLine
} from './stock-on-hand.js';
import { numeric } from './commercial.js';
import { estimateAging } from './reports.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

type Member = Id<'sys_user'>;
type Remembered = Row<'check_alerts'>['check'];
/** `late` lasts until it is cleared and is told every morning, so nothing about it is remembered. */
export type Check = Remembered | 'late' | 'late_total';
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

const ZERO = BigDecimal.fromBigInt(0n);
/** How much of a notice's list is written out; the rest is a count. */
const LIST_LINES = 15;

/** A quantity as a notice writes it. Every recipient reads the same list, so its units are the trade's own. */
const amount = (quantity: BigDecimal.BigDecimal, unit: string) => {
	const text = formatQty(quantity);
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
type Delivery = {
	readonly order: Id<'orders'>;
	readonly owner: Member;
	readonly ownerName: string;
	readonly name: string;
	readonly date: PlainDate;
	readonly goods: { readonly text: string; readonly covered: boolean | null }[];
	readonly quantities: { readonly quantity: BigDecimal.BigDecimal; readonly unit: string }[];
};
const sumByUnit = (quantities: Delivery['quantities']) =>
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
 * What the stock checks find today. A delivery is judged by its product's own forecast: covered while stock and
 * confirmed purchases still leave something after it.
 */
export function stockFindings(input: {
	readonly today: PlainDate;
	readonly remindDays: number;
	readonly products: readonly ProductParts[];
	readonly staff: Staff;
	/** Who handles an order's logistics; everyone in logistics where nobody is named. */
	readonly handlers: (order: Id<'orders'>) => readonly Member[];
}) {
	const { today, staff } = input;
	const until = addDays(today, input.remindDays);
	const deliveries = new Map<string, Delivery>();
	const clashNow: Finding[] = [];
	const clashComing: Finding[] = [];
	const owners = (lines: readonly Pick<OpenLine, 'ownerId'>[]) =>
		lines.flatMap((line) => line.ownerId ?? []);
	for (const { product, unit, actual, lines, regions } of input.products) {
		const supply = assessSupply({ today, horizonDays: input.remindDays, actual, unit, lines });
		const left = new Map(supply.movements.map((line) => [line.lineId, line.left]));
		for (const line of lines) {
			const { orderId: order, ownerId: owner } = line;
			if (line.direction !== 'sales' || !order || !owner || line.date > until) continue;
			const key = JSON.stringify([order, line.date]);
			const delivery = deliveries.get(key) ?? {
				order,
				owner,
				ownerName: line.ownerName ?? '',
				name: orderName(line),
				date: line.date,
				goods: [],
				quantities: []
			};
			deliveries.set(key, delivery);
			const quantity = BigDecimal.fromStringUnsafe(line.openQty);
			const after = left.get(line.lineId);
			delivery.goods.push({
				text: `${product.name} ${amount(quantity, line.unit)}`,
				covered: supply.known && after ? !BigDecimal.isNegative(after) : null
			});
			delivery.quantities.push({ quantity, unit: line.unit });
		}
		if (!supply.known || !unit) continue;

		const byRegion = new Map<string, BigDecimal.BigDecimal>();
		let unplacedSales = ZERO;
		let unplacedPurchases = ZERO;
		for (const region of regions) {
			const here = assessSupply({
				today,
				horizonDays: 1,
				actual: region.actual && toBaseQty(region.actual, region.unit, unit),
				unit,
				lines: region.lines
			});
			if (region.region_key !== null) byRegion.set(region.region ?? region.region_key, here.onHand);
			else {
				unplacedSales = here.salesInWindow;
				unplacedPurchases = here.purchasesInWindow;
			}
		}
		const short = uncovered({ regions: byRegion, unplacedSales, unplacedPurchases });
		const orderLine = (line: Movement) =>
			`    ${orderName(line)} · ${line.ownerName ?? ''} · ${amount(line.quantity, unit)} · ${line.date}`;
		const sales = supply.movements.filter((line) => line.direction === 'sales');
		if (BigDecimal.isPositive(short)) {
			const now = sales.filter((line) => line.date <= windowEnd(today));
			const where = [...byRegion].flatMap(([name, onHand]) =>
				BigDecimal.isNegative(onHand) ? [name] : []
			);
			clashNow.push({
				subject: product.id,
				stage: formatQty(short),
				lines: [
					`${[product.name, ...where].join(' · ')}: −${amount(short, unit)}`,
					...now.map(orderLine)
				],
				people: [...owners(now), ...staff('manager', 'logistics')]
			});
		} else if (supply.short && supply.short.from > windowEnd(today)) {
			const { from, by } = supply.short;
			const then = sales.filter((line) => line.date === from);
			clashComing.push({
				subject: product.id,
				stage: from,
				lines: [`${product.name}: −${amount(by, unit)} · ${from}`, ...then.map(orderLine)],
				people: [...owners(then), ...staff('procurement', 'manager')]
			});
		}
	}

	const inOrder = [...deliveries.values()].sort(
		(a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)
	);
	const ahead = inOrder.filter((delivery) => delivery.date >= today);
	const late = inOrder.filter((delivery) => delivery.date < today);
	const found = (delivery: Delivery, mark: string, people: readonly Member[]): Finding => ({
		subject: `${delivery.order}:${delivery.date}`,
		stage: delivery.date,
		lines: [
			`${mark}${delivery.name} · ${delivery.date} · ${delivery.goods.map(({ text }) => text).join(', ')}`
		],
		people,
		order: delivery.order
	});
	const coverage = ({ goods }: Delivery) =>
		goods.some(({ covered }) => covered === false)
			? ('short' as const)
			: goods.every(({ covered }) => covered === true)
				? ('covered' as const)
				: ('unknown' as const);
	return {
		reminder: ahead.map((delivery) =>
			found(delivery, marks[coverage(delivery)], [
				delivery.owner,
				...input.handlers(delivery.order)
			])
		),
		clash_now: clashNow.sort((a, b) => Number(b.stage) - Number(a.stage)),
		clash_coming: clashComing.sort((a, b) => a.stage.localeCompare(b.stage)),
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
			}))
	};
}
/** A delivery that stock and confirmed purchases do not cover is marked; so is one whose stock is not known. */
const marks = { short: '⚠ ', covered: '', unknown: '? ' } as const;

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
	clash_now: () => false,
	clash_coming: (was, now) => now < was,
	old_stock: (was, now) => Number(now) > Number(was),
	old_money: (was, now) => Number(now) > Number(was)
};
/** Where a notice opens. The inbox keeps one line per place, so a clash opens its worst product, and late deliveries
 * their oldest order, and each stays apart. */
const pathOf = (check: Check, worst: string) =>
	paths[check] + (paths[check].endsWith('=') ? worst : '');
const paths: Readonly<Record<Check, string>> = {
	reminder: '/app/operations/trade/orders',
	late: '/app/operations/trade/orders',
	late_total: '/app/operations/trade/orders',
	clash_now: '/app/operations/warehouse/stock?tab=stock&product=',
	clash_coming: '/app/operations/warehouse/stock?tab=stock&product=',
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
	clash_now: ({ count, items }) => ({
		title: msg('notifications.checks.clash_now_title', { count }),
		description: msg('notifications.checks.clash_now_body', { items })
	}),
	clash_coming: ({ count, items }) => ({
		title: msg('notifications.checks.clash_coming_title', { count }),
		description: msg('notifications.checks.clash_coming_body', { items })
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
export const tellDaily = (
	ctx: ChecksCtx,
	check: 'late' | 'late_total',
	found: readonly Finding[]
) => notify(ctx, check, found);
