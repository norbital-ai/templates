// Pure zero-runtime-dep operational alerts: projection flips, morning digest, old stock, overdue AR/prepayments, and source health notices.
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	minDecimal,
	mulDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { LocalizedMessage, MessageKey, PlainMessageKey, Row } from '@norbital-ai/fuselage';
import { accountKey, type AgedEntry } from '../accounts/+service.js';
import {
	amount,
	concerned,
	tableRows,
	type OrderLabel,
	type Staff
} from '../order_notices/+service.js';
import { moneyFirst } from '../period/+service.js';
import { risksOf, type Risk } from '../projection/+service.js';
import { currencyDigits, displayUnit, formatQty, toBaseQty } from '../quantities/+service.js';
import type { ProductStock, Unplaced } from '../stock_availability/+service.js';

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const dec = (value: string | null | undefined): ScaledDecimal =>
	value ? parseDecimalUnsafe(value) : DECIMAL_ZERO;

const localized = (
	key: MessageKey,
	values?: { readonly [name: string]: string | number }
): LocalizedMessage => (values === undefined ? { key } : { key, values });

const formatGroupedMoney = (value: ScaledDecimal): string => {
	const fixed = formatDecimalFixed(value, 2);
	const negative = fixed.startsWith('-');
	const body = negative ? fixed.slice(1) : fixed;
	const dot = body.indexOf('.');
	const whole = dot >= 0 ? body.slice(0, dot) : body;
	const frac = dot >= 0 ? body.slice(dot) : '';
	return `${negative ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac}`;
};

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

const sumByUnit = (
	quantities: readonly { readonly quantity: string; readonly unit: string | null }[]
) => {
	const grouped = new Map<string, { readonly quantity: string; readonly unit: string | null }[]>();
	for (const entry of quantities) {
		const k = displayUnit(entry.unit ?? '', 'en') || (entry.unit ?? '');
		const list = grouped.get(k);
		if (list) list.push(entry);
		else grouped.set(k, [entry]);
	}
	return [...grouped]
		.map(([shown, group]) => {
			const unit = group[0]?.unit ?? shown;
			let sum: ScaledDecimal = DECIMAL_ZERO;
			for (const one of group) {
				const q = toBaseQty(one.quantity, one.unit ?? '', unit);
				if (q !== null) sum = addDecimal(sum, q);
			}
			return amount(formatQty(sum), unit);
		})
		.join(', ');
};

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
		.toSorted((a, b) => compareAscii(a.day, b.day));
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
export type AlertMemory = Omit<ReturnType<typeof against>, 'news'>;

/** The orders with goods reserved in a region that holds less than is reserved there. */
export const reservedShort = ({ products }: Stock, staff: Staff): readonly Finding[] =>
	products.flatMap((product) => {
		const { unit } = product.parts;
		const { deliveries, regions, known } = product.projection;
		if (!known || !unit) return [];
		return regions.flatMap(({ regionKey, reserved, stock }) => {
			if (cmpDecimal(reserved, stock) <= 0) return [];
			const region = product.regions.find(({ region_key }) => region_key === regionKey)?.region;
			return deliveries.flatMap(({ line, reserved: own }) =>
				line.kind === 'order' && line.regionKey === regionKey && cmpDecimal(own, DECIMAL_ZERO) > 0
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
		] satisfies readonly AlertMemory[]
	};
}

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
		undelivered: dueWithin(stock, today, input.deliveryOrderDays)
			.filter(
				({ line, answer }) => answer.kind !== 'short' && !input.onDeliveryOrder.has(line.lineId)
			)
			.map((due) => ofDelivery(staff, due)),
		late: of('overdue_sale').map(row),
		late_purchase: of('overdue_purchase')
			.filter(({ orderId }) => orderId !== null)
			.map(row),
		reserved_short: reservedShort(stock, staff),
		details: of('details').map((risk) => ({
			...row(risk),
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
	const grouped = new Map<string, (typeof input.lots)[number][]>();
	for (const lot of input.lots) {
		const k = JSON.stringify([lot.product?.id, lot.lot_number]);
		const list = grouped.get(k);
		if (list) list.push(lot);
		else grouped.set(k, [lot]);
	}
	return [...grouped]
		.flatMap(([subject, held]) => {
			const [lot] = held;
			if (!lot?.received_on) return [];
			const age = PlainDate.diffDays(input.today, lot.received_on);
			const limit = passed(age, input.limits);
			return limit === null ? [] : [{ subject, held, lot, age, limit, on: lot.received_on }];
		})
		.sort((a, b) => b.age - a.age || compareAscii(a.subject, b.subject))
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
			people: input.staff('manager', 'procurement', 'procurement_all_orders', 'logistics')
		}));
}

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
		.sort((a, b) => b.age - a.age || compareAscii(a.row.code, b.row.code))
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
					`${currency} ${formatGroupedMoney(parseDecimalUnsafe(left))}`,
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
	readonly depositDays: number;
	readonly aheadDays: number;
	readonly limits: readonly number[];
	readonly contracts: readonly Contract[];
	readonly paid: ReadonlyMap<string, string>;
	readonly staff: Staff;
}): readonly Finding[] => {
	const left = new Map([...input.paid].map(([key, sum]) => [key, dec(sum)]));
	return input.contracts
		.toSorted((a, b) => compareAscii(a.ordered_on, b.ordered_on) || compareAscii(a.order, b.order))
		.flatMap((contract) => {
			const asked = moneyFirst(contract.terms);
			if (asked === null || contract.related_party || (asked.kind !== 'all' && contract.shipped))
				return [];
			const total = dec(contract.total);
			const wanted: ScaledDecimal | null =
				asked.kind === 'all'
					? dec(contract.open)
					: asked.kind === 'share'
						? mulDecimal(total, { value: BigInt(Math.round(asked.percent * 100)), scale: 4 })
						: asked.kind === 'sum'
							? minDecimal({ value: BigInt(Math.round(asked.amount)), scale: 0 }, total)
							: null;
			const key = accountKey(contract);
			const held = left.get(key) ?? DECIMAL_ZERO;
			const taken = wanted === null ? DECIMAL_ZERO : minDecimal(held, wanted);
			left.set(key, subDecimal(held, taken));
			const missing =
				wanted === null
					? null
					: formatDecimalFixed(subDecimal(wanted, taken), currencyDigits(contract.currency));
			if (
				missing === null
					? cmpDecimal(held, DECIMAL_ZERO) > 0
					: cmpDecimal(dec(missing), DECIMAL_ZERO) <= 0
			)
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
						missing === null
							? null
							: `${contract.currency} ${formatGroupedMoney(parseDecimalUnsafe(missing))}`,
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
		'reservations_released',
		'unfulfilled_so',
		'unfulfilled_po',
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

type AlertNotice = {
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
): readonly AlertNotice[] {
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
		const said = (section: Section) => {
			const theirs = own[section] ?? [];
			if (theirs.length === 0) return '';
			const orders = new Map<string, Finding[]>();
			for (const finding of theirs) {
				const k = finding.order ?? finding.subject;
				const list = orders.get(k);
				if (list) list.push(finding);
				else orders.set(k, [finding]);
			}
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
			title: localized('notifications.alerts.title', { count: affected.size }),
			description:
				kind === 'changed'
					? localized('notifications.alerts.changed_body', {
							short: said('short'),
							again: said('again'),
							reserved_short: said('reserved_short')
						})
					: localized('notifications.alerts.morning_body', {
							reservations_released: said('reservations_released'),
							unfulfilled_so: said('unfulfilled_so'),
							unfulfilled_po: said('unfulfilled_po'),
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
								? '/app/dashboard'
								: '/app/logistics/warehouse/stock?risk=1'
					}
		};
	});
}

export type SourceLedger = { readonly id: Id<'sys_integration'> } & Pick<
	Row<'sys_integration'>,
	'name' | 'state' | 'status'
>;

const healthReasons: Readonly<Record<string, PlainMessageKey>> = {
	windowLag: 'notifications.source_health.window_lag'
};

/**
 * What a connected ledger's reads ask of the administrators: a read that fell behind, or records Kingdee holds back.
 * Fuselage tells of a read that fails.
 */
export const attentionNotices = (
	ledgers: readonly SourceLedger[],
	admins: readonly Member[],
	today: PlainDate
) =>
	ledgers.flatMap(({ id, name, state, status }) => {
		const health = status?.health;
		if (state !== 'connected' || health?.state !== 'attention') return [];
		if (Object.keys(status?.failing ?? {}).length > 0) return [];
		const { code, message } = health;
		return [
			{
				to: admins.map((user) => ({ user })),
				title: localized('notifications.source_health.attention_title', { name }),
				description:
					message != null
						? localized('notifications.source_health.detail', { message })
						: ((code == null ? undefined : healthReasons[code]) ??
							('notifications.source_health.check_status' as const)),
				once: `${id}:attention:${today}:${message ?? code ?? ''}`
			}
		];
	});

// ── Warnings automation trigger classification, prepayment contract projection, morning merge, and old-stock digest ──

export type WarningsRunMode = 'morning' | 'rollover' | 'change';

/** Classifies a `warnings` automation trigger into its mutually exclusive execution mode. */
export function warningsRunMode(
	trigger: { readonly kind: 'system'; readonly cause: string } | { readonly kind: string }
): WarningsRunMode {
	if (trigger.kind === 'person') return 'morning';
	if (trigger.kind === 'system' && 'cause' in trigger) {
		if (trigger.cause === 'cron') return 'morning';
		if (trigger.cause === 'time') return 'rollover';
	}
	return 'change';
}

/** Selects settlement ids whose payment-terms name requires money before goods (`moneyFirst`). */
export function prepaymentSettlementIds<I extends string>(
	settlements: readonly { readonly id: I; readonly name: string }[]
): readonly I[] {
	return settlements.flatMap(({ id, name }) => (moneyFirst(name) ? [id] : []));
}

export type SignedPrepaymentOrder = {
	readonly id: Id<'orders'>;
	readonly owner: Member | null;
	readonly currency: string;
	readonly ordered_on: PlainDate;
	readonly estimated_delivery_date: PlainDate | null;
	readonly total: string | null;
	readonly party: {
		readonly id: Id<'parties'>;
		readonly related_party: boolean;
	} | null;
	readonly payment_terms: { readonly name: string } | null;
	readonly lines: readonly {
		readonly quantity: string;
		readonly shipped_quantity: string | null;
		readonly open_qty: string | null;
		readonly total: string | null;
		readonly group: { readonly estimated_delivery_date: PlainDate } | null;
	}[];
};

/** Projects signed sales orders into prepayment `Contract` records with prorated open monetary amounts and earliest due dates. */
export function prepaymentContracts(orders: readonly SignedPrepaymentOrder[]): readonly Contract[] {
	return orders.flatMap((order): readonly Contract[] => {
		if (!order.party || !order.payment_terms) return [];
		const open = order.lines.filter((line) => cmpDecimal(dec(line.open_qty), DECIMAL_ZERO) > 0);
		let openTotal: ScaledDecimal = DECIMAL_ZERO;
		for (const line of open) {
			const qty = dec(line.quantity);
			const openQty = dec(line.open_qty);
			const lineTotal = dec(line.total);
			const share =
				cmpDecimal(openQty, qty) === 0
					? lineTotal
					: (divDecimal(mulDecimal(lineTotal, openQty), qty, 18, 'half-from-zero') ?? DECIMAL_ZERO);
			openTotal = addDecimal(openTotal, share);
		}
		const dueDates = open
			.flatMap((line) => line.group?.estimated_delivery_date ?? order.estimated_delivery_date ?? [])
			.toSorted(compareAscii);
		return [
			{
				order: order.id,
				party: order.party.id,
				related_party: order.party.related_party,
				owner: order.owner ?? null,
				currency: order.currency,
				ordered_on: order.ordered_on,
				terms: order.payment_terms.name,
				total: order.total ?? '0',
				open: formatDecimalFixed(openTotal, currencyDigits(order.currency)),
				due: dueDates[0] ?? null,
				shipped: order.lines.some(
					(line) => cmpDecimal(dec(line.shipped_quantity), DECIMAL_ZERO) > 0
				)
			}
		];
	});
}

/** Merges morning digest findings, deduplicating projection-flip shortages already covered in the morning window. */
export function mergeMorningFindings(input: {
	readonly found: ReturnType<typeof everyMorning>;
	readonly changed: Pick<ReturnType<typeof flips>, 'short' | 'again'>;
	readonly releasedReservations: readonly Finding[];
	readonly unfulfilledSo: readonly Finding[];
	readonly unfulfilledPo: readonly Finding[];
	readonly unprepaid: readonly Finding[];
	readonly unpaid: readonly Finding[];
}): Findings {
	const known = new Set(input.found.short.map(({ subject }) => subject));
	return {
		...input.found,
		reservations_released: input.releasedReservations,
		unfulfilled_so: input.unfulfilledSo,
		unfulfilled_po: input.unfulfilledPo,
		short: [
			...input.found.short,
			...input.changed.short.filter(({ subject }) => !known.has(subject))
		],
		again: input.changed.again,
		unprepaid: input.unprepaid,
		unpaid: input.unpaid
	};
}

/** Formats the batched old-stock digest notification from newly triggered aging-lot findings, or `null` when empty. */
export function oldStockNotice(news: readonly Finding[], triggerId: string) {
	const [first] = news;
	if (!first) return null;
	return {
		to: first.people.map((user) => ({ user })),
		title: localized('notifications.checks.old_stock_title', { count: news.length }),
		description: localized('notifications.checks.old_stock_body', {
			items: tableRows(
				news.map(({ line }) => {
					const parts = line.split(' · ');
					return parts.length >= 4
						? [parts[0] ?? '—', parts[1] ?? '—', parts[2] ?? '—', parts.slice(3).join(' · ')]
						: [parts[0] ?? '—', '—', parts[1] ?? '—', parts.slice(2).join(' · ') || '—'];
				})
			)
		}),
		link: { path: '/app/logistics/warehouse/stock?tab=stock' },
		once: `${triggerId}:old_stock`
	};
}
