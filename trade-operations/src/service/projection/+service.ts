// Pure zero-runtime-dep stock projection, historical balance lookup, impact comparison, and delivery risk ranking service.
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	minDecimal,
	negDecimal,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { deliveryState, type DeliveryState } from '../delivery_state/+service.js';
import { formatQty, toBaseQty } from '../quantities/+service.js';

const over = (value: ScaledDecimal): ScaledDecimal =>
	cmpDecimal(value, DECIMAL_ZERO) > 0 ? value : DECIMAL_ZERO;

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Deterministic natural numeric comparator (replaces `Intl.Collator('en', { numeric: true })`). */
function naturalCompare(a: string, b: string): number {
	if (a === b) return 0;
	const partsA = a.match(/\d+|\D+/g) ?? [];
	const partsB = b.match(/\d+|\D+/g) ?? [];
	const len = Math.min(partsA.length, partsB.length);
	for (let i = 0; i < len; i++) {
		const pa = partsA[i] ?? '';
		const pb = partsB[i] ?? '';
		if (pa === pb) continue;
		const aNum = /^\d+$/.test(pa);
		const bNum = /^\d+$/.test(pb);
		if (aNum && bNum) {
			const na = BigInt(pa);
			const nb = BigInt(pb);
			if (na !== nb) return na < nb ? -1 : 1;
			if (pa.length !== pb.length) return pa.length - pb.length;
			continue;
		}
		return compareAscii(pa, pb);
	}
	return partsA.length - partsB.length;
}

/** What moves of a product, whoever's it is: which way, how much and when, and from where. */
type Moving = {
	readonly lineId: string;
	readonly direction: 'sales' | 'purchasing';
	readonly linked: boolean;
	readonly date: PlainDate | null;
	readonly openQty: string;
	readonly reserved: string;
	readonly unit: string;
	readonly orderedOn: PlainDate | null;
	readonly createdAt: string;
	readonly regionKey: string | null;
	readonly unaudited: boolean;
	readonly held: boolean;
};

export type OpenLine =
	| (Moving & {
			readonly kind: 'order';
			readonly line: Id<'order_lines'> | null;
			readonly orderId: Id<'orders'> | null;
			readonly orderNumber: string;
			readonly ownerId: Id<'sys_user'> | null;
			readonly ownerName: string | null;
			readonly batchLabel: string;
	  })
	| (Moving & { readonly kind: 'others'; readonly lines: number });

export type OrderLine = Extract<OpenLine, { readonly kind: 'order' }>;

export type Flag = 'no_warehouse' | 'unaudited' | 'held';

export type Answer =
	| { readonly kind: 'reserved' }
	| { readonly kind: 'ok'; readonly on: 'stock' }
	| {
			readonly kind: 'ok';
			readonly on: 'purchase';
			readonly purchase: string | null;
			readonly due: PlainDate;
	  }
	| {
			readonly kind: 'short';
			readonly by: ScaledDecimal;
			readonly until: PlainDate | null;
	  }
	| { readonly kind: 'unknown' };

export type Arrival = {
	readonly line: OpenLine;
	readonly day: PlainDate;
	readonly quantity: ScaledDecimal;
	readonly there: ScaledDecimal;
};

export type Delivery = {
	readonly line: OpenLine;
	readonly state: DeliveryState;
	readonly day: PlainDate;
	readonly open: ScaledDecimal;
	readonly reserved: ScaledDecimal;
	readonly rest: ScaledDecimal;
	readonly there: ScaledDecimal | null;
	readonly wanted: ScaledDecimal | null;
	readonly left: ScaledDecimal | null;
	readonly answer: Answer;
	readonly flags: readonly Flag[];
};

export type Uncounted = { readonly line: OpenLine; readonly why: 'passed' | 'no_date' };

export type RegionCount = {
	readonly regionKey: string | null;
	readonly stock: ScaledDecimal;
	readonly reserved: ScaledDecimal;
	readonly due: ScaledDecimal;
	readonly available: ScaledDecimal;
	readonly steps: readonly Step[];
	readonly shortFrom: { readonly from: PlainDate; readonly by: ScaledDecimal } | null;
};

export type Step = {
	readonly day: PlainDate;
	readonly there: ScaledDecimal;
	readonly wanted: ScaledDecimal;
};

export type DatedAhead = {
	readonly day: PlainDate;
	readonly quantity: ScaledDecimal;
	readonly regionKey?: string | null;
};

export type Projection = {
	readonly known: boolean;
	readonly stocked: boolean;
	readonly stock: ScaledDecimal;
	readonly reserved: ScaledDecimal;
	readonly due: ScaledDecimal;
	readonly regions: readonly RegionCount[];
	readonly deliveries: readonly Delivery[];
	readonly arrivals: readonly Arrival[];
	readonly steps: readonly Step[];
	readonly dated_ahead: readonly DatedAhead[];
	readonly uncounted: readonly Uncounted[];
};

export type ProjectionInput = {
	readonly today: PlainDate;
	readonly stock: ReadonlyMap<string | null, ScaledDecimal> | null;
	readonly unit: string | null;
	readonly lines: readonly OpenLine[];
	readonly includeUnauditedSales?: boolean;
	readonly includeUnauditedPurchases?: boolean;
	readonly datedAhead?: readonly DatedAhead[];
};

type Placed = Pick<Delivery, 'day' | 'line'>;

const inLine = (a: Placed, b: Placed): number =>
	compareAscii(a.day, b.day) ||
	compareAscii(a.line.orderedOn ?? '9999-12-31', b.line.orderedOn ?? '9999-12-31') ||
	compareAscii(a.line.createdAt, b.line.createdAt) ||
	naturalCompare(
		a.line.kind === 'order' ? a.line.orderNumber : '',
		b.line.kind === 'order' ? b.line.orderNumber : ''
	) ||
	compareAscii(a.line.lineId, b.line.lineId);

const sumDecimals = (items: Iterable<ScaledDecimal>): ScaledDecimal => {
	let total: ScaledDecimal = DECIMAL_ZERO;
	for (const value of items) total = addDecimal(total, value);
	return total;
};

export function project(input: ProjectionInput): Projection {
	const { today, unit } = input;
	const stocked = input.stock !== null && unit !== null;
	let known = stocked;
	const inUnit = (quantity: string, from: string) =>
		unit ? toBaseQty(quantity, from, unit) : null;

	const wanting: Omit<Delivery, 'there' | 'wanted' | 'left' | 'answer'>[] = [];
	const coming: Omit<Arrival, 'there'>[] = [];
	const uncounted: Uncounted[] = [];
	for (const line of input.lines) {
		const buys = line.direction === 'purchasing';
		const open = inUnit(line.openQty, line.unit);
		if (open !== null && cmpDecimal(open, DECIMAL_ZERO) <= 0) continue;
		if (buys && (!line.linked || line.unaudited) && !input.includeUnauditedPurchases) continue;
		if (!buys && (!line.linked || line.unaudited) && input.includeUnauditedSales === false)
			continue;
		const { date } = line;
		if (date === null) {
			uncounted.push({ line, why: 'no_date' });
			continue;
		}
		const kept = inUnit(line.reserved, line.unit);
		const wants = open ?? DECIMAL_ZERO;
		const reserved =
			line.regionKey === null ? DECIMAL_ZERO : minDecimal(over(kept ?? DECIMAL_ZERO), wants);
		const state = deliveryState(
			{ quantity: wants, shipped: DECIMAL_ZERO, reserved, date, held: line.held, ended: false },
			today
		);
		if (state === 'passed') {
			uncounted.push({ line, why: 'passed' });
			continue;
		}
		if (open === null || kept === null) known = false;
		if (buys) {
			if (open !== null) coming.push({ line, day: date, quantity: open });
			continue;
		}
		wanting.push({
			line,
			state,
			day: date,
			open: wants,
			reserved,
			rest: subDecimal(wants, reserved),
			flags: [
				...(line.regionKey === null && (line.kind === 'others' || line.orderId !== null)
					? (['no_warehouse'] as const)
					: []),
				...(line.unaudited ? (['unaudited'] as const) : []),
				...(line.held ? (['held'] as const) : [])
			]
		});
	}
	coming.sort(inLine);
	wanting.sort(inLine);

	const keys = new Set<string | null>([
		...[...(input.stock ?? [])].map(([k]) => k).filter((k) => k !== null),
		...wanting.map(({ line }) => line.regionKey),
		...coming.map(({ line }) => line.regionKey)
	]);

	const deliveries: Delivery[] = [];
	const arrivals: Arrival[] = [];
	const regionCounts: RegionCount[] = [];
	let totalStock: ScaledDecimal = DECIMAL_ZERO;
	let totalReserved: ScaledDecimal = DECIMAL_ZERO;
	let totalDue: ScaledDecimal = DECIMAL_ZERO;

	for (const key of keys) {
		// Unassigned orders (`warehouse === null`) strictly fall back to 0 stock and 0 arriving supply.
		const stockW = key === null ? DECIMAL_ZERO : (input.stock?.get(key) ?? DECIMAL_ZERO);
		const wantingW = wanting.filter(({ line }) => line.regionKey === key);
		const comingW = coming.filter(({ line }) => line.regionKey === key);
		const reservedW = sumDecimals(wantingW.map(({ reserved }) => reserved));
		const dueW = sumDecimals(
			wantingW.map(({ day, rest }) => (day === today ? rest : DECIMAL_ZERO))
		);
		const availableW = subDecimal(subDecimal(stockW, reservedW), dueW);
		totalStock = addDecimal(totalStock, stockW);
		totalReserved = addDecimal(totalReserved, reservedW);
		totalDue = addDecimal(totalDue, dueW);

		const freeW = subDecimal(stockW, reservedW);
		let thereW = freeW;
		const effectiveComing = key === null ? [] : comingW;
		const arrivalsW = effectiveComing.map((arrival): Arrival => {
			thereW = addDecimal(thereW, arrival.quantity);
			return { ...arrival, there: thereW };
		});
		if (key === null) {
			for (const arrival of comingW) arrivals.push({ ...arrival, there: DECIMAL_ZERO });
		} else {
			arrivals.push(...arrivalsW);
		}

		const stepsW: Step[] = [];
		let wantedW: ScaledDecimal = DECIMAL_ZERO;
		let come = 0;
		let covers = 0;
		let placedCount = 0;
		const answeredW = (
			delivery: (typeof wanting)[number],
			has: ScaledDecimal
		): Pick<Delivery, 'there' | 'wanted' | 'left' | 'answer'> => {
			const none = { there: null, wanted: null, left: null };
			if (!known) return { ...none, answer: { kind: 'unknown' } };
			if (cmpDecimal(delivery.rest, DECIMAL_ZERO) <= 0)
				return { ...none, answer: { kind: 'reserved' } };
			wantedW = addDecimal(wantedW, delivery.rest);
			const left = subDecimal(has, wantedW);
			if (cmpDecimal(freeW, wantedW) >= 0)
				return { there: has, wanted: wantedW, left, answer: { kind: 'ok', on: 'stock' } };
			let leansOn = arrivalsW[covers];
			while (leansOn && cmpDecimal(leansOn.there, wantedW) < 0) leansOn = arrivalsW[++covers];
			return {
				there: has,
				wanted: wantedW,
				left,
				answer:
					leansOn && cmpDecimal(left, DECIMAL_ZERO) >= 0
						? {
								kind: 'ok',
								on: 'purchase',
								purchase: leansOn.line.kind === 'order' ? leansOn.line.orderNumber : null,
								due: leansOn.day
							}
						: {
								kind: 'short',
								by: minDecimal(negDecimal(left), delivery.rest),
								until: leansOn?.day ?? null
							}
			};
		};
		for (const day of [
			...new Set([today, ...[...effectiveComing, ...wantingW].map((row) => row.day)])
		].sort(compareAscii)) {
			while (arrivalsW[come]?.day === day) come += 1;
			const has = arrivalsW[come - 1]?.there ?? freeW;
			for (let next = wantingW[placedCount]; next?.day === day;) {
				deliveries.push({ ...next, ...answeredW(next, has) });
				placedCount += 1;
				next = wantingW[placedCount];
			}
			if (known) stepsW.push({ day, there: has, wanted: wantedW });
		}
		const firstShortStep = stepsW.find((one) => cmpDecimal(leftOf(one), DECIMAL_ZERO) < 0);
		regionCounts.push({
			regionKey: key,
			stock: stockW,
			reserved: reservedW,
			due: dueW,
			available: availableW,
			steps: stepsW,
			shortFrom: firstShortStep
				? { from: firstShortStep.day, by: negDecimal(leftOf(firstShortStep)) }
				: null
		});
	}

	deliveries.sort(inLine);
	arrivals.sort(inLine);

	const allDays = [
		...new Set([today, ...regionCounts.flatMap((r) => r.steps.map((s) => s.day))])
	].sort(compareAscii);
	const steps: Step[] = known
		? allDays.map((day) => {
				let there: ScaledDecimal = DECIMAL_ZERO;
				let wanted: ScaledDecimal = DECIMAL_ZERO;
				for (const region of regionCounts) {
					const at = region.steps.findLast((s) => s.day <= day);
					if (at) {
						there = addDecimal(there, at.there);
						wanted = addDecimal(wanted, at.wanted);
					}
				}
				return { day, there, wanted };
			})
		: [];

	return {
		known,
		stocked,
		stock: totalStock,
		reserved: totalReserved,
		due: totalDue,
		regions: regionCounts,
		deliveries,
		arrivals,
		steps,
		dated_ahead: (input.datedAhead ?? []).filter((moved) => moved.day > today),
		uncounted
	};
}

const leftOf = ({ there, wanted }: Step) => subDecimal(there, wanted);
const stepBy = (steps: readonly Step[], day: PlainDate) =>
	steps.findLast((step) => step.day <= day);
const stepsForRegion = (projection: Projection, regionKey?: string | null): readonly Step[] => {
	if (regionKey === undefined) return projection.steps;
	const found = projection.regions.find((r) => r.regionKey === regionKey);
	if (found) return found.steps;
	const firstDay = projection.known ? projection.steps[0]?.day : undefined;
	return firstDay !== undefined
		? [{ day: firstDay, there: DECIMAL_ZERO, wanted: DECIMAL_ZERO }]
		: [];
};

/** What documents dated after a day have moved already: a day's balance is the stock now without it. */
export const movedAfter = (
	{ dated_ahead }: Projection,
	day: PlainDate,
	regionKey?: string | null
): ScaledDecimal =>
	sumDecimals(
		dated_ahead.flatMap((moved) =>
			moved.day > day && (regionKey === undefined || moved.regionKey === regionKey)
				? [moved.quantity]
				: []
		)
	);

/** What is left at the end of a day: the goods there by then, less all that is wanted, with every document counted on the day it is dated. */
export const leftBy = (
	projection: Projection,
	day: PlainDate,
	regionKey?: string | null
): ScaledDecimal | null => {
	const step = stepBy(stepsForRegion(projection, regionKey), day);
	return step ? subDecimal(leftOf(step), movedAfter(projection, day, regionKey)) : null;
};

/** The first day the product (or a specific warehouse) is short, and by how much at the end of it. */
export const firstShort = (projection: Projection, regionKey?: string | null) => {
	if (regionKey !== undefined) {
		return projection.regions.find((r) => r.regionKey === regionKey)?.shortFrom ?? null;
	}
	let earliest: { readonly from: PlainDate; readonly by: ScaledDecimal } | null = null;
	for (const region of projection.regions) {
		if (!region.shortFrom) continue;
		if (
			!earliest ||
			region.shortFrom.from < earliest.from ||
			(region.shortFrom.from === earliest.from && cmpDecimal(region.shortFrom.by, earliest.by) > 0)
		) {
			earliest = region.shortFrom;
		}
	}
	return earliest;
};

export type HistoryBalanceRow = {
	readonly region_key: string;
	readonly on_date: PlainDate;
	readonly closing_on_hand: string;
	readonly unit: string | null;
};

export type SupplyPoint = {
	readonly date: PlainDate;
	readonly past: number | null;
	readonly needed: number | null;
	readonly available: number | null;
};

export const BOOK_DAYS = 92;

const activeHistoryRows = (
	rows: readonly HistoryBalanceRow[],
	regionKey?: string | null
): readonly HistoryBalanceRow[] => {
	if (regionKey !== undefined) {
		if (regionKey === null) return [];
		return rows.filter((row) => row.region_key === regionKey);
	}
	const hasWarehouse = rows.some((row) => !row.region_key.startsWith('group:'));
	return hasWarehouse ? rows.filter((row) => !row.region_key.startsWith('group:')) : rows;
};

export const closingOn = (
	history: readonly HistoryBalanceRow[],
	day: PlainDate,
	{
		unit,
		known_through,
		regionKey
	}: {
		readonly unit: string | null;
		readonly known_through: PlainDate | null;
		readonly regionKey?: string | null;
	}
): ScaledDecimal | null => {
	if (known_through === null || day > known_through) return null;
	const month = day.slice(0, 7);
	const last = new Map<string, HistoryBalanceRow>();
	for (const row of activeHistoryRows(history, regionKey)) {
		if (row.on_date > day || row.on_date.slice(0, 7) !== month) continue;
		const at = last.get(row.region_key);
		if (!at || row.on_date > at.on_date) last.set(row.region_key, row);
	}
	if (last.size === 0)
		return day > PlainDate.addDays(known_through, -BOOK_DAYS) ? DECIMAL_ZERO : null;
	let total: ScaledDecimal = DECIMAL_ZERO;
	for (const { closing_on_hand, unit: own } of last.values()) {
		const closing = toBaseQty(closing_on_hand, own ?? unit, unit);
		if (closing === null) return null;
		total = addDecimal(total, closing);
	}
	return total;
};

export const datedAhead = (
	recorded: readonly HistoryBalanceRow[],
	unit: string | null
): readonly DatedAhead[] | null => {
	const moved: DatedAhead[] = [];
	const byRegion = new Map<string, HistoryBalanceRow[]>();
	for (const row of activeHistoryRows(recorded)) {
		const list = byRegion.get(row.region_key);
		if (list) list.push(row);
		else byRegion.set(row.region_key, [row]);
	}
	for (const [key, rows] of byRegion) {
		let before: ScaledDecimal | null = null;
		for (const row of [...rows].sort((a, b) => compareAscii(a.on_date, b.on_date))) {
			const closing = toBaseQty(row.closing_on_hand, row.unit ?? unit, unit);
			if (closing === null) return null;
			if (before !== null && cmpDecimal(before, closing) !== 0)
				moved.push({ day: row.on_date, quantity: subDecimal(closing, before), regionKey: key });
			before = closing;
		}
	}
	return moved;
};

const plotted = (value: ScaledDecimal) => Number(formatQty(value));

export const supplyPoints = (
	projection: Projection,
	range: {
		readonly today: PlainDate;
		readonly unit: string | null;
		readonly ahead: number;
		readonly back: number;
		readonly history: readonly HistoryBalanceRow[];
		readonly known_through: PlainDate | null;
		readonly regionKey?: string | null;
	}
): readonly SupplyPoint[] => {
	if (!projection.known) return [];
	const region =
		range.regionKey === undefined
			? null
			: (projection.regions.find((r) => r.regionKey === range.regionKey) ?? null);
	const steps = stepsForRegion(projection, range.regionKey);
	const stockNow =
		range.regionKey === undefined ? projection.stock : (region?.stock ?? DECIMAL_ZERO);
	return Array.from({ length: range.back + range.ahead + 1 }, (_, index): SupplyPoint => {
		const date = PlainDate.addDays(range.today, index - range.back);
		const past = date < range.today ? closingOn(range.history, date, range) : null;
		const step = stepBy(steps, date);
		const early = movedAfter(projection, date, range.regionKey);
		return {
			date,
			past: date === range.today ? plotted(subDecimal(stockNow, early)) : past && plotted(past),
			needed: step ? plotted(step.wanted) : null,
			available: step ? plotted(subDecimal(step.there, early)) : null
		};
	});
};

const rank = (answer: Answer) => (answer.kind === 'short' ? 1 : 0);

export type Impact = {
	readonly was: Delivery;
	readonly becomes: Delivery;
	readonly worse: boolean;
};

export function impact(was: Projection, becomes: Projection): readonly Impact[] {
	const before = new Map(was.deliveries.map((delivery) => [delivery.line.lineId, delivery]));
	return becomes.deliveries.flatMap((after) => {
		const prior = before.get(after.line.lineId);
		if (!prior || prior.left === null || after.left === null) return [];
		if (cmpDecimal(prior.left, after.left) === 0 && rank(prior.answer) === rank(after.answer))
			return [];
		return [
			{
				was: prior,
				becomes: after,
				worse:
					after.answer.kind === 'short' &&
					(prior.answer.kind !== 'short' || cmpDecimal(after.answer.by, prior.answer.by) > 0)
			}
		];
	});
}

// ── Delivery risks ranking (merged from `delivery-risks.ts`) ──

const riskKinds = ['shortage', 'overdue_sale', 'overdue_purchase', 'details'] as const;

export type Reason =
	| { readonly kind: 'shortage'; readonly answer: Extract<Answer, { readonly kind: 'short' }> }
	| { readonly kind: 'overdue_sale' | 'overdue_purchase' }
	| {
			readonly kind: 'details';
			readonly missing: Exclude<Flag, 'held'> | 'no_date' | 'unknown_product' | 'unreadable';
	  };

type Counted = {
	readonly $id: string;
	readonly product: string;
	readonly code: string;
	readonly projection: Projection;
};

export type UnplacedProduct = { readonly reference: string; readonly product: string };

export type Risk<P extends Counted> = {
	readonly $id: string;
	readonly name: string;
	readonly orderId: Id<'orders'> | null;
	readonly ownerId: Id<'sys_user'> | null;
	readonly productName: string;
	readonly product: P | null;
	readonly line: OpenLine | null;
	readonly reasons: readonly [Reason, ...Reason[]];
};

export function risksOf<P extends Counted>(supply: {
	readonly products: readonly P[];
	readonly unplaced: readonly UnplacedProduct[];
}): readonly Risk<P>[] {
	const ofLine = (
		product: P,
		line: OpenLine,
		[first, ...rest]: readonly Reason[]
	): readonly Risk<P>[] =>
		first === undefined
			? []
			: [
					{
						$id: line.lineId,
						...(line.kind === 'order'
							? {
									name: [line.orderNumber, line.batchLabel].filter(Boolean).join(' '),
									orderId: line.orderId,
									ownerId: line.ownerId
								}
							: { name: '', orderId: null, ownerId: null }),
						productName: product.product,
						product,
						line,
						reasons: [first, ...rest]
					}
				];
	const risks = [
		...supply.products.flatMap((product) => {
			const { deliveries, arrivals, uncounted, stocked, known } = product.projection;
			return [
				...deliveries.flatMap(({ line, answer, flags }) =>
					ofLine(product, line, [
						...(answer.kind === 'short' ? [{ kind: 'shortage', answer } as const] : []),
						...flags.flatMap((missing) =>
							missing === 'held' ? [] : [{ kind: 'details', missing } as const]
						)
					])
				),
				...arrivals.flatMap(({ line }) =>
					line.regionKey === null && (line.kind === 'others' || line.orderId !== null)
						? ofLine(product, line, [{ kind: 'details', missing: 'no_warehouse' }])
						: []
				),
				...uncounted.flatMap(({ line, why }) =>
					ofLine(product, line, [
						why === 'no_date'
							? { kind: 'details', missing: why }
							: { kind: line.direction === 'sales' ? 'overdue_sale' : 'overdue_purchase' }
					])
				),
				...(stocked && !known
					? [
							{
								$id: product.$id,
								name: product.code,
								orderId: null,
								ownerId: null,
								productName: product.product,
								product,
								line: null,
								reasons: [{ kind: 'details', missing: 'unreadable' }]
							} as const
						]
					: [])
			];
		}),
		...supply.unplaced.map(
			({ reference, product }) =>
				({
					$id: `${reference}:${product}`,
					name: reference,
					orderId: null,
					ownerId: null,
					productName: product,
					product: null,
					line: null,
					reasons: [{ kind: 'details', missing: 'unknown_product' }]
				}) as const
		)
	];
	const urgency = ({ reasons: [{ kind }] }: Risk<P>) => riskKinds.indexOf(kind);
	const date = ({ line }: Risk<P>) => line?.date ?? '';
	return risks.sort(
		(a, b) =>
			urgency(a) - urgency(b) ||
			(a.reasons[0].kind === 'shortage'
				? compareAscii(date(a), date(b))
				: compareAscii(date(b), date(a))) ||
			compareAscii(a.name, b.name)
	);
}

/** One unfulfillable sales line belonging to an order (strictly projected short on its delivery date; never PO-covered OK lines). */
export type ShortOrderLine = {
	readonly lineId: string;
	readonly product: string;
	readonly unit: string | null;
	readonly day: PlainDate;
	readonly by: ScaledDecimal;
	readonly left: ScaledDecimal | null;
	readonly until: PlainDate | null;
};

export type OrderShortageSummary = {
	readonly lines: readonly ShortOrderLine[];
	readonly singleUnit: string | null;
	readonly totalShort: ScaledDecimal | null;
};

/** Summarizes every sales order whose live per-warehouse projection predicts at least one open line cannot be fulfilled on its delivery date. */
export function orderShortages(
	products: readonly {
		readonly product: string;
		readonly parts: { readonly unit: string | null };
		readonly projection: Projection;
	}[]
): ReadonlyMap<Id<'orders'>, OrderShortageSummary> {
	const grouped = new Map<Id<'orders'>, ShortOrderLine[]>();
	for (const item of products) {
		for (const delivery of item.projection.deliveries) {
			if (
				delivery.line.kind !== 'order' ||
				delivery.line.orderId === null ||
				delivery.line.direction !== 'sales' ||
				delivery.answer.kind !== 'short'
			)
				continue;
			const list = grouped.get(delivery.line.orderId) ?? [];
			list.push({
				lineId: delivery.line.lineId,
				product: item.product,
				unit: item.parts.unit ?? delivery.line.unit,
				day: delivery.day,
				by: delivery.answer.by,
				left: delivery.left,
				until: delivery.answer.until
			});
			grouped.set(delivery.line.orderId, list);
		}
	}
	const out = new Map<Id<'orders'>, OrderShortageSummary>();
	for (const [orderId, lines] of grouped) {
		const sorted = lines.toSorted((a, b) => compareAscii(a.day, b.day));
		const firstUnit = sorted[0]?.unit ?? null;
		let totalShort: ScaledDecimal | null = firstUnit !== null ? DECIMAL_ZERO : null;
		for (const line of sorted) {
			if (totalShort === null || firstUnit === null) break;
			const converted = toBaseQty(line.by, line.unit, firstUnit);
			if (converted === null) {
				totalShort = null;
				break;
			}
			totalShort = addDecimal(totalShort, converted);
		}
		out.set(orderId, {
			lines: sorted,
			singleUnit: totalShort !== null ? firstUnit : null,
			totalShort
		});
	}
	return out;
}
