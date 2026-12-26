// The alerts: which orders are affected, and who is told. One of two things starts them. The projection changes, and an
// order that could be fulfilled no longer can, or can again. Or it is morning: an order is due within the days set in
// Reminders and still has no goods, or no delivery order, or something else of it needs putting right. Either way each
// person gets one notice of all their orders. Stock grown old is told of its own, since it is about no order.
import {
	Decimal,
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
import { moneyFirst } from './contract-terms.js';
import { risksOf, type Risk } from './delivery-risks.js';
import { amount, concerned, tableRows, type OrderLabel, type Staff } from './order-notices.js';
import { currencyDigits } from './purchase-listing.js';
import { formatQty, toBaseQty } from './quantities.js';
import { accountKey, type AgedEntry } from './reports/accounts.js';
import { decimal } from './reports/trade-line.js';
import type { ProductStock, Unplaced } from './stock-availability.js';
import { displayUnit } from './unit-display.js';

type Member = Id<'sys_user'>;
type Check = Row<'check_alerts'>['check'];

/** One thing found: what it is about, how it reads, and who should know. */
export type Finding = {
	readonly subject: string;
	/** Its order, which the notice names and counts; `null` for a row no order here holds. */
	readonly order: Id<'orders'> | null;
	readonly line: string;
	/** What belongs under that line. */
	readonly under?: readonly string[];
	readonly people: readonly Member[];
	/** The age limit it has passed: passing a further one is told again. */
	readonly stage?: number;
};

const joined = (...parts: readonly (string | null | undefined)[]) =>
	parts.filter(Boolean).join(' · ');
const ZERO = BigDecimal.fromBigInt(0n);
const sumByUnit = (
	quantities: readonly { readonly quantity: string; readonly unit: string | null }[]
) =>
	[...Map.groupBy(quantities, ({ unit }) => displayUnit(unit ?? '', 'en') || (unit ?? ''))]
		.map(([shown, group]) => {
			const unit = group[0]?.unit ?? shown;
			return amount(
				formatQty(
					BigDecimal.sumAll(
						group.map((one) => toBaseQty(one.quantity, one.unit ?? '', unit) ?? ZERO)
					)
				),
				unit
			);
		})
		.join(', ');

/** As the alerts read it: every order whole, so that no line is others' (`stockParts`). */
type Stock = {
	readonly products: readonly ProductStock[];
	readonly unplaced: readonly Unplaced[];
};
/** Every delivery of an order here, the soonest first. */
const deliveriesOf = ({ products }: Stock) =>
	products
		.flatMap(({ product, parts, projection }) =>
			projection.deliveries.flatMap(({ line, answer, day }) =>
				line.kind === 'order' ? [{ product, unit: parts.unit ?? line.unit, line, answer, day }] : []
			)
		)
		.toSorted((a, b) => a.day.localeCompare(b.day));
type Due = ReturnType<typeof deliveriesOf>[number];
const ofDelivery = (staff: Staff, { product, unit, line, answer, day }: Due): Finding => ({
	subject: line.lineId,
	order: line.orderId,
	line: joined(
		day,
		product,
		answer.kind === 'short'
			? `−${amount(formatQty(answer.by), unit)}${answer.until ? ` → ${answer.until}` : ''}`
			: amount(line.openQty, line.unit)
	),
	people: concerned(staff, line.ownerId)
});

/** What was told before and still held then (`check_alerts`). */
export type Told = Pick<Row<'check_alerts'>, 'id' | 'check' | 'subject' | 'stage' | 'revision'>;
/** What to keep of one kind so that nobody hears the same thing twice, and what of it is news. */
export function against(check: Check, found: readonly Finding[], told: readonly Told[]) {
	const before = new Map(
		told.flatMap((row) => (row.check === check ? [[row.subject, row] as const] : []))
	);
	const now = new Set(found.map(({ subject }) => subject));
	const news = found.filter(({ subject, stage = 0 }) => {
		const was = before.get(subject);
		return !was || stage > Number(was.stage);
	});
	return {
		news,
		added: news.flatMap(({ subject, stage = 0 }) =>
			before.has(subject) ? [] : [{ check, subject, stage: String(stage) }]
		),
		moved: found.flatMap(({ subject, stage = 0 }) => {
			const was = before.get(subject);
			return was && was.stage !== String(stage)
				? [
						{
							target: { id: was.id, revision: was.revision },
							set: { stage: String(stage) }
						}
					]
				: [];
		}),
		gone: [...before.values()].filter(({ subject }) => !now.has(subject))
	};
}
type Memory = Omit<ReturnType<typeof against>, 'news'>;

/**
 * What a change of the projection did: the deliveries it now has no goods for, those it has goods for again, and regions
 * where more is reserved than there is. A delivery that is gone, because it left, was cancelled or its date passed, says
 * nothing, and neither does one the projection cannot tell.
 */
export function flips(stock: Stock, staff: Staff, told: readonly Told[]) {
	const deliveries = deliveriesOf(stock);
	const short = against(
		'short',
		deliveries.filter(({ answer }) => answer.kind === 'short').map((due) => ofDelivery(staff, due)),
		told
	);
	const affected = reservedShort(stock, staff);
	const missing = against('reserved_short', affected, told);
	// goods kept for all of a delivery answer for it, there or not: whether it can be fulfilled takes both
	const cleared = new Set([...short.gone, ...missing.gone].map(({ subject }) => subject));
	const held = new Set(affected.map(({ subject }) => subject));
	const there = deliveries.filter(({ line }) => cleared.has(line.lineId));
	const untold = new Set(
		there.flatMap(({ line, answer }) => (answer.kind === 'unknown' ? [line.lineId] : []))
	);
	return {
		short: short.news,
		again: there
			.filter(
				({ line, answer }) =>
					answer.kind !== 'short' && !untold.has(line.lineId) && !held.has(line.lineId)
			)
			.map((due) => ofDelivery(staff, due)),
		reserved_short: missing.news,
		memory: [
			{ ...short, gone: short.gone.filter(({ subject }) => !untold.has(subject)) },
			missing
		] satisfies readonly Memory[]
	};
}
/** The orders with goods reserved in a region that holds less than is reserved there. */
export const reservedShort = ({ products }: Stock, staff: Staff): readonly Finding[] =>
	products.flatMap((product) => {
		const { unit } = product.parts;
		const { deliveries, regions, known } = product.projection;
		if (!known || !unit) return [];
		return regions.flatMap(({ regionKey, reserved, stock }) => {
			if (!BigDecimal.isGreaterThan(reserved, stock)) return [];
			const region = product.regions.find(({ region_key }) => region_key === regionKey)?.region;
			return deliveries.flatMap(({ line, reserved: own }) =>
				line.kind === 'order' && line.regionKey === regionKey && BigDecimal.isPositive(own)
					? [
							{
								subject: line.lineId,
								order: line.orderId,
								line: `${joined(product.product, region, amount(formatQty(own), unit))} (${amount(formatQty(reserved), unit)} > ${amount(formatQty(stock), unit)})`,
								people: concerned(staff, line.ownerId)
							}
						]
					: []
			);
		});
	});

/** The sales deliveries due from today to `days` ahead. */
const dueWithin = (stock: Stock, today: PlainDate, days: number) => {
	const until = PlainDate.addDays(today, days);
	return deliveriesOf(stock).filter(({ day }) => day <= until);
};
/** The orders with something due by then: what a delivery order is looked for. */
export const ordersDue = (stock: Stock, today: PlainDate, days: number) => [
	...new Set(dueWithin(stock, today, days).flatMap(({ line }) => line.orderId ?? []))
];

/** What is told of orders in the morning, while it lasts. */
export function everyMorning(input: {
	readonly today: PlainDate;
	/** How many days ahead a delivery without goods, and one without a delivery order, is told. */
	readonly shortDays: number;
	readonly deliveryOrderDays: number;
	readonly stock: Stock;
	/** The order lines a delivery order in Kingdee is already made out for, and not audited yet. */
	readonly onDeliveryOrder: ReadonlySet<string>;
	readonly staff: Staff;
	readonly admins: readonly Member[];
}) {
	const { today, staff, stock } = input;
	const risks = risksOf(stock);
	const of = (...kinds: readonly Risk<ProductStock>['reasons'][number]['kind'][]) =>
		risks.filter(({ reasons }) => reasons.some(({ kind }) => kinds.includes(kind)));
	const row = (risk: Risk<ProductStock>): Finding => ({
		subject: risk.$id,
		order: risk.orderId,
		line: joined(
			risk.orderId ? null : risk.name,
			risk.line?.date,
			risk.productName,
			risk.line && amount(risk.line.openQty, risk.line.unit)
		),
		people: concerned(staff, risk.ownerId)
	});
	return {
		short: dueWithin(stock, today, input.shortDays)
			.filter(({ answer }) => answer.kind === 'short')
			.map((due) => ofDelivery(staff, due)),
		// goods that are not there are told as that: no delivery order can be made for them yet
		undelivered: dueWithin(stock, today, input.deliveryOrderDays)
			.filter(
				({ line, answer }) => answer.kind !== 'short' && !input.onDeliveryOrder.has(line.lineId)
			)
			.map((due) => ofDelivery(staff, due)),
		late: of('overdue_sale').map(row),
		// a purchase order that only Kingdee holds has nobody here to put it right
		late_purchase: of('overdue_purchase')
			.filter(({ orderId }) => orderId !== null)
			.map(row),
		reserved_short: reservedShort(stock, staff),
		details: of('details').map((risk) => ({
			...row(risk),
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
			order: null,
			stage: limit,
			line: joined(
				lot.product?.name,
				lot.lot_number,
				sumByUnit(held.map(({ on_hand, unit }) => ({ quantity: on_hand, unit }))),
				`${on} (${age}d)`
			),
			people: input.staff('manager', 'procurement', 'logistics')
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
				order: order ?? null,
				stage: limit,
				line: joined(
					reference,
					order ? null : party_name,
					`${currency} ${money.format(numeric(left))}`,
					`${due_on} (${age}d)`
				),
				people: [...new Set([...concerned(input.staff, owner), ...input.staff('finance')])]
			})
		);

/** A signed sales order, as the check for money due before its goods reads it. */
export type Contract = {
	readonly order: Id<'orders'>;
	readonly party: Id<'parties'>;
	readonly related_party: boolean;
	readonly owner: Member | null;
	readonly currency: string;
	readonly ordered_on: PlainDate;
	/** Its payment terms, as Kingdee names them. */
	readonly terms: string;
	readonly total: string;
	/** What has still to go out: what it comes to, and the day the first of it is due. */
	readonly open: string;
	readonly due: PlainDate | null;
	/** Some of it has gone out: from then on its invoices carry what is owed. */
	readonly shipped: boolean;
};
/**
 * Signed sales orders whose terms ask for money before the goods and whose customer has not paid it. A deposit is looked
 * for some days after the order's date, the terms' own number where they name one; anything else some days before the
 * goods are due. What a customer has paid beyond their invoices goes to their oldest order first. One is told when it
 * falls due and again past each age limit. Related parties are not chased.
 */
export const unprepaid = (input: {
	readonly today: PlainDate;
	/** Days after an order's date its deposit is due, where its terms name none. */
	readonly depositDays: number;
	/** Days ahead of the goods that money due before them is looked for. */
	readonly aheadDays: number;
	readonly limits: readonly number[];
	readonly contracts: readonly Contract[];
	/** What each account has paid beyond its invoices (`accountKey`). */
	readonly paid: ReadonlyMap<string, string>;
	readonly staff: Staff;
}): readonly Finding[] => {
	const left = new Map([...input.paid].map(([key, sum]) => [key, decimal(sum)]));
	return input.contracts
		.toSorted((a, b) => a.ordered_on.localeCompare(b.ordered_on) || a.order.localeCompare(b.order))
		.flatMap((contract) => {
			const asked = moneyFirst(contract.terms);
			// a deposit is owed until goods go out
			if (asked === null || contract.related_party || (asked.kind !== 'all' && contract.shipped))
				return [];
			const total = decimal(contract.total);
			const wanted =
				asked.kind === 'all'
					? decimal(contract.open)
					: asked.kind === 'share'
						? BigDecimal.multiply(
								total,
								BigDecimal.make(BigInt(Math.round(asked.percent * 100)), 4)
							)
						: asked.kind === 'sum'
							? BigDecimal.min(BigDecimal.fromBigInt(BigInt(Math.round(asked.amount))), total)
							: null;
			const key = accountKey(contract);
			const held = left.get(key) ?? ZERO;
			// a part nobody put a figure on is paid by any money at all, and uses none of it up
			const taken = wanted === null ? ZERO : BigDecimal.min(held, wanted);
			left.set(key, BigDecimal.subtract(held, taken));
			const missing =
				wanted === null
					? null
					: Decimal.text(BigDecimal.subtract(wanted, taken), currencyDigits(contract.currency));
			if (missing === null ? BigDecimal.isPositive(held) : !BigDecimal.isPositive(decimal(missing)))
				return [];
			const by =
				asked.by === 'signing'
					? PlainDate.addDays(contract.ordered_on, asked.days ?? input.depositDays)
					: contract.due;
			if (by === null) return [];
			const late = PlainDate.diffDays(input.today, by);
			if (asked.by === 'signing' ? late <= 0 : late < -input.aheadDays) return [];
			return [
				{
					subject: contract.order,
					order: contract.order,
					stage: passed(late, input.limits) ?? 0,
					line: joined(
						contract.terms,
						missing === null ? null : `${contract.currency} ${money.format(numeric(missing))}`,
						late > 0 ? `${by} (${late}d)` : by
					),
					people: [
						...new Set([...concerned(input.staff, contract.owner), ...input.staff('finance')])
					]
				}
			];
		});
};

const sections = {
	/** When the projection changed. */
	changed: ['short', 'again', 'reserved_short'],
	/** Every morning. */
	morning: [
		'short',
		'again',
		'undelivered',
		'late',
		'late_purchase',
		'reserved_short',
		'details',
		'unprepaid',
		'unpaid'
	]
} as const;
type Section = (typeof sections)['morning'][number];
export type Findings = Readonly<Partial<Record<Section, readonly Finding[]>>>;
type Notice = {
	readonly user: Member;
	readonly title: LocalizedMessage;
	readonly description: LocalizedMessage;
	readonly link:
		{ readonly model: 'orders'; readonly id: Id<'orders'> } | { readonly path: string };
};

/** Each person's one notice: how many of their orders are affected, and a clean table under each non-empty heading. */
export function alertNotices(
	kind: keyof typeof sections,
	found: Findings,
	labels: ReadonlyMap<Id<'orders'>, OrderLabel>
): readonly Notice[] {
	const heard = new Map<Member, Partial<Record<Section, Finding[]>>>();
	for (const section of sections[kind])
		for (const finding of found[section] ?? [])
			for (const user of new Set(finding.people)) {
				const own = heard.get(user) ?? {};
				heard.set(user, { ...own, [section]: [...(own[section] ?? []), finding] });
			}
	return [...heard].map(([user, own]) => {
		const all = sections[kind].flatMap((section) => own[section] ?? []);
		const affected = new Set(all.map(({ order, subject }) => order ?? subject));
		/** Table rows for each non-empty section (empty string omits the section cleanly). */
		const said = (section: Section) => {
			const theirs = own[section] ?? [];
			if (theirs.length === 0) return '';
			const orders = Map.groupBy(theirs, ({ order, subject }) => order ?? subject);
			return tableRows(
				[...orders.values()].flatMap((rows) => {
					const [first] = rows;
					const label = first?.order ? labels.get(first.order) : undefined;
					if (label) return rows.map(({ line }) => [label.number, label.badges, label.party, line]);
					return rows.map(({ line }) => {
						const parts = line.split(' · ');
						return [parts[0] ?? '—', '', parts[1] ?? '—', parts.slice(2).join(' · ') || line];
					});
				})
			);
		};
		const [order] = affected.size === 1 ? all.flatMap((finding) => finding.order ?? []) : [];
		return {
			user,
			title: msg('notifications.alerts.title', { count: affected.size }),
			description:
				kind === 'changed'
					? msg('notifications.alerts.changed_body', {
							short: said('short'),
							again: said('again'),
							reserved_short: said('reserved_short')
						})
					: msg('notifications.alerts.morning_body', {
							short: said('short'),
							again: said('again'),
							undelivered: said('undelivered'),
							late: said('late'),
							late_purchase: said('late_purchase'),
							reserved_short: said('reserved_short'),
							details: said('details'),
							unprepaid: said('unprepaid'),
							unpaid: said('unpaid')
						}),
			link: order
				? { model: 'orders', id: order }
				: {
						path:
							all.length === own.unpaid?.length
								? '/app/operations/dashboard'
								: '/app/operations/trade/orders?tab=plan'
					}
		};
	});
}

/** What a run remembers of what it told; once, however often it is tried again. */
export const remember = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'create' | 'update' | 'delete' | 'transaction'>,
	memory: readonly Memory[]
) {
	const added = memory.flatMap((one) => one.added);
	const moved = memory.flatMap((one) => one.moved);
	const gone = memory.flatMap((one) => one.gone);
	if (added.length + moved.length + gone.length === 0) return;
	yield* ctx.transaction([
		...(added.length > 0 ? [ctx.create.check_alerts(added)] : []),
		...(moved.length > 0 ? [ctx.update.check_alerts(moved)] : []),
		...(gone.length > 0
			? [ctx.delete.check_alerts(gone.map(({ id, revision }) => ({ target: { id, revision } })))]
			: [])
	]);
});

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
	windowLag: 'notifications.source_health.window_lag'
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
