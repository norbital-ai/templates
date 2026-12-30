// Pure zero-runtime-dep reservation transfer (`Give`) balance, stock availability, approval-race, release, and daily selling limit service.
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	formatDecimalPlain,
	mulDecimal,
	parseDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { LocalizedMessage, MessageKey, QueryRow } from '@norbital-ai/fuselage';
import { deliveryMoves } from '../delivery_state/+service.js';
import { amount, concerned, type Staff } from '../order_notices/+service.js';
import { kingdeeEnded } from '../order_state/+service.js';
import { project, type Delivery, type OpenLine } from '../projection/+service.js';
import {
	DEFAULT_STOCK_FRESH_MINUTES,
	displayUnit,
	fixedQty3,
	formatQty,
	qtyToDisplay,
	regionKeyOf,
	regionLabelOf,
	toBaseQty,
	unitRatio
} from '../quantities/+service.js';
import {
	stockParts,
	type ProductParts,
	type StockAvailabilityAnswer,
	type StoredLine
} from '../stock_availability/+service.js';
import type { Finding } from '../warnings/+service.js';

const ONE: ScaledDecimal = { value: 1n, scale: 0 };

/** One line in a candidate reservation transfer (`Give`), resolved to its warehouse region. */
export type TransferRow<P extends string = string> = {
	readonly row: number;
	readonly product: P;
	readonly regionKey: string | null;
	readonly unit: string;
	readonly before: string;
	readonly after: string;
};

export type TransferRefusalKey =
	| 'errors.reserve_no_warehouse'
	| 'errors.unit_mismatch'
	| 'errors.give_region_mismatch'
	| 'errors.give_unbalanced';

export type TransferBalance =
	| { readonly kind: 'none' }
	| { readonly kind: 'balanced' }
	| { readonly kind: 'invalid'; readonly key: TransferRefusalKey; readonly row: number };

/**
 * Evaluates whether a batch of `order_lines` reservation changes is a strict zero-sum transfer (`Give`).
 * Any batch with both drops (`delta < 0`) and raises (`delta > 0`) MUST balance to exact zero per `(product, regionKey)`
 * in the finest unit present — never spilling across regions, products, or drawing from `Available`.
 */
export function evaluateTransferBalance<P extends string = string>(
	rows: readonly TransferRow<P>[]
): TransferBalance {
	const changed = rows.flatMap((entry) => {
		const delta = subDecimal(parseDecimalUnsafe(entry.after), parseDecimalUnsafe(entry.before));
		return cmpDecimal(delta, DECIMAL_ZERO) === 0 ? [] : [{ ...entry, delta }];
	});
	const drops = changed.filter(({ delta }) => cmpDecimal(delta, DECIMAL_ZERO) < 0);
	const raises = changed.filter(({ delta }) => cmpDecimal(delta, DECIMAL_ZERO) > 0);
	if (drops.length === 0 || raises.length === 0) return { kind: 'none' };

	const unplaced = changed.find(({ regionKey }) => regionKey === null);
	if (unplaced) return { kind: 'invalid', key: 'errors.reserve_no_warehouse', row: unplaced.row };

	const byProduct = new Map<P, (typeof changed)[number][]>();
	for (const item of changed) {
		const list = byProduct.get(item.product);
		if (list) list.push(item);
		else byProduct.set(item.product, [item]);
	}

	for (const group of byProduct.values()) {
		const first = group[0];
		if (!first) continue;
		let baseUnit = first.unit;
		let finestRatio = ONE;
		for (const item of group) {
			const ratio = unitRatio(item.unit, first.unit);
			if (ratio === null) return { kind: 'invalid', key: 'errors.unit_mismatch', row: item.row };
			if (cmpDecimal(ratio, finestRatio) < 0) {
				finestRatio = ratio;
				baseUnit = item.unit;
			}
		}

		const converted: ((typeof group)[number] & { readonly baseDelta: ScaledDecimal })[] = [];
		for (const item of group) {
			const ratio = unitRatio(item.unit, baseUnit);
			if (ratio === null) return { kind: 'invalid', key: 'errors.unit_mismatch', row: item.row };
			converted.push({ ...item, baseDelta: mulDecimal(item.delta, ratio) });
		}

		const byRegion = new Map<string | null, (typeof converted)[number][]>();
		const regionHasDrop = new Set<string | null>();
		for (const item of converted) {
			const list = byRegion.get(item.regionKey);
			if (list) list.push(item);
			else byRegion.set(item.regionKey, [item]);
			if (cmpDecimal(item.baseDelta, DECIMAL_ZERO) < 0) regionHasDrop.add(item.regionKey);
		}

		for (const [regionKey, entries] of byRegion) {
			let sum: ScaledDecimal = DECIMAL_ZERO;
			for (const entry of entries) sum = addDecimal(sum, entry.baseDelta);
			if (cmpDecimal(sum, DECIMAL_ZERO) === 0) continue;
			const targetRow =
				entries.find(({ baseDelta }) => cmpDecimal(baseDelta, DECIMAL_ZERO) > 0)?.row ??
				entries[0]?.row ??
				0;
			const crossRegion =
				byRegion.size > 1 &&
				regionHasDrop.size > 0 &&
				(!regionHasDrop.has(regionKey) ||
					[...byRegion.keys()].some((other) => other !== regionKey && !regionHasDrop.has(other)));
			return {
				kind: 'invalid',
				key: crossRegion ? 'errors.give_region_mismatch' : 'errors.give_unbalanced',
				row: targetRow
			};
		}
	}

	return { kind: 'balanced' };
}

/** Pure daily team selling limit check. Returns refusal values when `sold + asked > daily_quantity`. */
export function overLimitKernel(
	teamName: string,
	dailyQuantity: string,
	day: string,
	soldTonnes: string,
	askedTonnes: string
): {
	readonly team: string;
	readonly limit: string;
	readonly day: string;
	readonly left: string;
	readonly asked: string;
} | null {
	const limit = parseDecimalUnsafe(dailyQuantity);
	const sold = parseDecimalUnsafe(soldTonnes);
	const asked = parseDecimalUnsafe(askedTonnes);
	const left = subDecimal(limit, sold);
	if (cmpDecimal(asked, left) <= 0) return null;
	return {
		team: teamName,
		limit: formatDecimalPlain(limit),
		day,
		left: formatDecimalPlain(cmpDecimal(left, DECIMAL_ZERO) > 0 ? left : DECIMAL_ZERO),
		asked: formatDecimalPlain(asked)
	};
}

/** The teams that have a limit. */
export const sellingLimitsRead = {
	name: 'default',
	limit: 1000
} as const;

export type SellingLimit = {
	readonly team: { readonly id: Id<'sys_team'>; readonly name: string } | null;
	readonly daily_quantity: string;
};

/** Sales orders counting toward a team's daily selling limit. */
export const soldOrders = (owners: readonly Id<'sys_user'>[], days: readonly PlainDate[]) =>
	({
		direction: { eq: 'sales' },
		archived: { eq: false },
		owner: { in: owners },
		ordered_on: { in: days }
	}) as const;

/** What lines come to in tonnes. Goods that are not sold by weight count nothing. */
export const tonnesOf = (
	lines: readonly { readonly quantity: string; readonly unit: string | null }[]
): ScaledDecimal => {
	let total: ScaledDecimal = DECIMAL_ZERO;
	for (const { quantity, unit } of lines) {
		const converted = toBaseQty(quantity, unit, 't');
		if (converted !== null) total = addDecimal(total, converted);
	}
	return total;
};

/** What is over a team's limit, as `errors.selling_limit` says it; `null` while it is within it. */
export const overLimit = (
	{ team, daily_quantity }: SellingLimit,
	day: PlainDate,
	sold: ScaledDecimal | string,
	asked: ScaledDecimal | string
) =>
	overLimitKernel(
		team?.name ?? '',
		daily_quantity,
		day,
		typeof sold === 'string' ? sold : formatDecimalPlain(sold),
		typeof asked === 'string' ? asked : formatDecimalPlain(asked)
	);

// ── Pure reservation write-guard & availability kernels (used by `./io.ts`) ──

export type Reserving = {
	readonly row: number;
	readonly line: Id<'order_lines'> | null;
	readonly product: Id<'products'>;
	readonly order: Id<'orders'>;
	readonly warehouse: Id<'warehouses'> | null;
	readonly date: PlainDate | null;
	readonly beforeDate: PlainDate | null;
	readonly unit: string;
	readonly open: string;
	readonly reserved: string;
	readonly beforeReserved: string;
	readonly raised: boolean;
};

export type ReservePreflightResult =
	| {
			readonly kind: 'refuse';
			readonly key: 'errors.reserve_late' | 'errors.reserve_no_warehouse';
			readonly row: number;
	  }
	| {
			readonly kind: 'check_transfer';
			readonly warehouseIds: readonly Id<'warehouses'>[];
			readonly transferRowIndices: readonly number[];
	  }
	| { readonly kind: 'proceed' };

/** Validates date and warehouse preconditions on reservation changes before transfer/stock lookup. */
export function validateReservePreflight(
	rows: readonly Reserving[],
	today: PlainDate
): ReservePreflightResult {
	const drops = rows.filter(
		(row) =>
			cmpDecimal(parseDecimalUnsafe(row.reserved), parseDecimalUnsafe(row.beforeReserved)) < 0
	);
	const raises = rows.filter((row) => row.raised);
	const lateRaise = raises.find(({ date }) => date === null || date < today);
	if (lateRaise) return { kind: 'refuse', key: 'errors.reserve_late', row: lateRaise.row };
	const unplacedRaise = raises.find(({ warehouse }) => warehouse === null);
	if (unplacedRaise)
		return { kind: 'refuse', key: 'errors.reserve_no_warehouse', row: unplacedRaise.row };

	if (drops.length > 0 && raises.length > 0) {
		const lateDrop = drops.find(({ beforeDate }) => beforeDate === null || beforeDate < today);
		if (lateDrop) return { kind: 'refuse', key: 'errors.reserve_late', row: lateDrop.row };
		const unplacedDrop = drops.find(({ warehouse }) => warehouse === null);
		if (unplacedDrop)
			return { kind: 'refuse', key: 'errors.reserve_no_warehouse', row: unplacedDrop.row };
		return {
			kind: 'check_transfer',
			warehouseIds: [...new Set(rows.flatMap(({ warehouse }) => warehouse ?? []))],
			transferRowIndices: [...drops, ...raises].map(({ row }) => row)
		};
	}
	return { kind: 'proceed' };
}

export type ReserveStockRefusal =
	| {
			readonly key: 'errors.reserve_stale' | 'errors.reserve_unknown';
			readonly row: number;
	  }
	| {
			readonly key: 'errors.reserve_unavailable';
			readonly row: number;
			readonly values: {
				readonly product: string;
				readonly region: string;
				readonly available: string;
				readonly unit: string;
			};
	  };

/** Checks stock freshness and post-write per-warehouse availability for non-balanced reservation claims. */
export function evaluateReserveStock(input: {
	readonly rows: readonly Reserving[];
	readonly holding: readonly Reserving[];
	readonly answer: StockAvailabilityAnswer;
	readonly today: PlainDate;
	readonly nowMs: number;
}): ReserveStockRefusal | null {
	const { rows, holding, answer, today, nowMs } = input;
	if (holding.length === 0) return null;
	const { products, regionOf, regionLabel } = stockParts(answer);
	const freshMs =
		(answer.commercial_settings.rows[0]?.stock_fresh_minutes ?? DEFAULT_STOCK_FRESH_MINUTES) *
		60_000;
	const written = new Set<string>(rows.flatMap(({ line }) => line ?? []));
	const byProduct = new Map<Id<'products'>, Reserving[]>();
	for (const row of holding) {
		const list = byProduct.get(row.product);
		if (list) list.push(row);
		else byProduct.set(row.product, [row]);
	}
	for (const [product, held] of byProduct) {
		const parts = products.find((candidate) => candidate.product.id === product);
		const approved = parts?.lines ?? [];
		const leaves = rows
			.filter((row) => row.product === product)
			.map((row): OpenLine => ({
				kind: 'order',
				lineId: row.line ?? `new:${row.row}`,
				line: row.line,
				orderId: row.order,
				orderNumber: '',
				direction: 'sales',
				linked: true,
				ownerId: null,
				ownerName: null,
				batchLabel: '',
				date: row.date,
				openQty: row.open,
				reserved: row.reserved,
				unit: row.unit,
				orderedOn: null,
				createdAt: '',
				regionKey: regionOf(row.warehouse),
				unaudited: false,
				held: false
			}));
		const basis = { today, stock: parts?.stock ?? null, unit: parts?.unit ?? null };
		const was = project({ ...basis, lines: approved });
		const becomes = project({
			...basis,
			lines: [...approved.filter((line) => !written.has(line.lineId)), ...leaves]
		});
		const byRegion = new Map<string | null, Reserving[]>();
		for (const row of held) {
			const rk = regionOf(row.warehouse);
			const list = byRegion.get(rk);
			if (list) list.push(row);
			else byRegion.set(rk, [row]);
		}
		for (const [regionKey, regionRows] of byRegion) {
			const [first] = regionRows;
			if (!first) continue;
			const claims = held.some((row) => {
				if (regionOf(row.warehouse) !== regionKey) return false;
				const before = approved.find((line) => line.lineId === row.line);
				return (
					row.raised ||
					!before ||
					before.regionKey !== regionKey ||
					before.date === null ||
					before.date < today
				);
			});
			if (!claims) continue;
			if (!becomes.known && !becomes.stocked)
				return { key: 'errors.reserve_stale', row: first.row };
			if (!becomes.known) return { key: 'errors.reserve_unknown', row: first.row };
			const before = was.regions.find((region) => region.regionKey === regionKey);
			const after = becomes.regions.find((region) => region.regionKey === regionKey);
			if (!after || cmpDecimal(after.reserved, before?.reserved ?? DECIMAL_ZERO) <= 0) continue;
			if (!parts?.stock_as_of || nowMs - Date.parse(parts.stock_as_of) > freshMs)
				return { key: 'errors.reserve_stale', row: first.row };
			if (cmpDecimal(after.available, DECIMAL_ZERO) < 0) {
				const can =
					before && cmpDecimal(before.available, DECIMAL_ZERO) > 0
						? before.available
						: DECIMAL_ZERO;
				const text = formatQty(can);
				return {
					key: 'errors.reserve_unavailable',
					row: first.row,
					values: {
						product: parts.product.name,
						region: regionLabel(regionKey) ?? '',
						available: qtyToDisplay(text, parts.unit) ?? text,
						unit: displayUnit(parts.unit, 'en') || parts.unit || ''
					}
				};
			}
		}
	}
	return null;
}

export type ReservedGoneRefusal =
	| {
			readonly key: 'errors.reserve_stock_gone';
			readonly values: {
				readonly product: string;
				readonly region: string;
				readonly stock: string;
				readonly unit: string;
			};
	  }
	| {
			readonly key: 'errors.reserve_available_gone';
			readonly values: {
				readonly product: string;
				readonly region: string;
				readonly stock: string;
				readonly unit: string;
				readonly due: string;
				readonly reserved: string;
			};
	  };

/** Checks on approval commit whether stock or availability for held reservations vanished since request time. */
export function evaluateReservedGone(input: {
	readonly holding: readonly StoredLine[];
	readonly leaves: readonly StoredLine[];
	readonly answer: StockAvailabilityAnswer;
	readonly held:
		{ readonly orders: readonly Id<'orders'>[] } | { readonly lines: readonly Id<'order_lines'>[] };
	readonly today: PlainDate;
}): ReservedGoneRefusal | null {
	const { holding, leaves, answer, held, today } = input;
	if (holding.length === 0) return null;
	const ids = new Set<string>('orders' in held ? held.orders : held.lines);
	const approved = stockParts(answer);
	const { products, regionOf, regionLabel } = stockParts(answer, {
		request: {
			about: (line) => ids.has('orders' in held ? (line.order?.id ?? '') : line.id),
			leaves
		}
	});
	const regionIn = (parts: ProductParts | undefined, regionKey: string | null) =>
		parts &&
		project({
			today,
			stock: parts.stock,
			unit: parts.unit,
			lines: parts.lines
		}).regions.find((region) => region.regionKey === regionKey);
	const qty = (value: ScaledDecimal, unit: string | null) => {
		const text = formatQty(value);
		return qtyToDisplay(text, unit) ?? text;
	};
	const checked = new Set<string>();
	for (const row of holding) {
		const isIts = ({ product }: ProductParts) => product.id === row.product;
		const parts = products.find(isIts);
		if (!parts) continue;
		const regionKey = regionOf(row.order?.warehouse);
		const pair = `${row.product}:${regionKey ?? ''}`;
		if (checked.has(pair)) continue;
		checked.add(pair);
		const region = regionIn(parts, regionKey);
		if (!region) continue;
		const values = {
			product: parts.product.name,
			region: regionLabel(regionKey) ?? '',
			stock: qty(region.stock, parts.unit),
			unit: displayUnit(parts.unit, 'en') || parts.unit || ''
		};
		if (cmpDecimal(region.reserved, region.stock) > 0)
			return { key: 'errors.reserve_stock_gone', values };
		const before = regionIn(approved.products.find(isIts), regionKey)?.reserved ?? DECIMAL_ZERO;
		if (cmpDecimal(region.available, DECIMAL_ZERO) < 0 && cmpDecimal(region.reserved, before) > 0)
			return {
				key: 'errors.reserve_available_gone',
				values: {
					...values,
					due: qty(region.due, parts.unit),
					reserved: qty(region.reserved, parts.unit)
				}
			};
	}
	return null;
}

// ── Daily team selling limit batch evaluator ──

type Sale = {
	readonly owner: Id<'sys_user'>;
	readonly on: PlainDate;
	readonly quantity: string;
	readonly unit: string;
};

export type Selling = Sale & {
	readonly row: number;
	readonly line: Id<'order_lines'>;
	readonly was: Sale | null;
};

/** Evaluates a batch of written sales lines against every configured team daily selling limit. */
export function evaluateSellingLimits(input: {
	readonly limits: readonly SellingLimit[];
	readonly written: readonly Selling[];
	readonly teamOf: ReadonlyMap<Id<'sys_user'>, Id<'sys_team'> | null>;
	readonly soldOrders: readonly {
		readonly id: Id<'orders'>;
		readonly ordered_on: PlainDate;
		readonly owner: Id<'sys_user'>;
	}[];
	readonly otherLines: readonly {
		readonly id: Id<'order_lines'>;
		readonly order: Id<'orders'>;
		readonly quantity: string;
		readonly unit: string;
	}[];
}) {
	const { limits, written, teamOf, soldOrders: sold, otherLines } = input;
	const theirs = written.filter(({ owner }) => teamOf.has(owner));
	if (theirs.length === 0) return null;
	const days = [...new Set(theirs.map(({ on }) => on))];
	const orderOf = new Map(sold.map((order) => [order.id, order]));
	const own = new Set(written.map(({ line }) => line));
	const others = otherLines.filter(({ id }) => !own.has(id));
	for (const limit of limits)
		for (const day of days) {
			const on = (sale: Sale | null) =>
				sale !== null && sale.on === day && teamOf.get(sale.owner) === limit.team?.id;
			const leaves = theirs.filter(on);
			const [first] = leaves;
			if (!first) continue;
			const asked = tonnesOf(leaves);
			const before = tonnesOf(written.flatMap(({ was }) => (was && on(was) ? [was] : [])));
			if (cmpDecimal(asked, before) <= 0) continue;
			const already = tonnesOf(
				others.filter((line) => {
					const order = orderOf.get(line.order);
					return order?.ordered_on === day && teamOf.get(order.owner) === limit.team?.id;
				})
			);
			const values = overLimit(limit, day, already, asked);
			if (values) return { row: first.row, values };
		}
	return null;
}

// ── Reservation auto-release selection & findings ──

type ReservedLine = QueryRow<'order_lines', 'schedule'>;

/** One reservation released automatically at 08:00 because no delivery order exists within threshold. */
export type ReleasedReservation = {
	readonly lineId: Id<'order_lines'>;
	readonly orderId: Id<'orders'>;
	readonly product: Id<'products'>;
	readonly productName: string;
	readonly ownerId: Id<'sys_user'> | null;
	readonly date: PlainDate;
	readonly releasedQty: string;
	readonly unit: string;
	readonly thresholdDays: number;
};

type ReservedLineInput = Pick<
	ReservedLine,
	'id' | 'revision' | 'product' | 'unit' | 'reserved' | '$approval'
> & {
	readonly group: { readonly estimated_delivery_date: PlainDate } | null;
	readonly order: {
		readonly id: Id<'orders'>;
		readonly estimated_delivery_date: PlainDate | null;
		readonly owner?: Id<'sys_user'> | null;
	} | null;
};

/** Selects lapsed reserved lines that are not currently held by a pending approval on the line or order. */
export function selectLapsedReservations<
	L extends Pick<ReservedLine, 'id' | 'revision' | '$approval'> & {
		readonly order: { readonly id: Id<'orders'> } | null;
	}
>(lines: readonly L[], heldOrderIds: ReadonlySet<Id<'orders'>>): readonly L[] {
	return lines.filter((row) => !row.$approval && !(row.order && heldOrderIds.has(row.order.id)));
}

/**
 * Pure kernel: selects approved, non-pending sales lines with `reserved > 0` whose planned delivery date
 * is on or before `today + thresholdDays` and that have NO delivery order (`onDeliveryOrder`) yet.
 */
export function selectReservationsWithoutDo<L extends ReservedLineInput>(input: {
	readonly lines: readonly L[];
	readonly heldOrderIds: ReadonlySet<Id<'orders'>>;
	readonly onDeliveryOrder: ReadonlySet<string>;
	readonly today: PlainDate;
	readonly thresholdDays: number;
}): readonly (L & { readonly dueDate: PlainDate })[] {
	const cutoff = PlainDate.addDays(input.today, input.thresholdDays);
	return input.lines.flatMap((line) => {
		if (line.$approval || !line.order || input.heldOrderIds.has(line.order.id)) return [];
		if (cmpDecimal(parseDecimalUnsafe(line.reserved), DECIMAL_ZERO) <= 0) return [];
		const date = line.group?.estimated_delivery_date ?? line.order.estimated_delivery_date ?? null;
		if (date === null || date > cutoff) return [];
		if (input.onDeliveryOrder.has(line.id)) return [];
		return [{ ...line, dueDate: date }];
	});
}

/** Converts released reservations into morning-digest `Finding` rows. */
export function releasedReservationFindings(
	released: readonly ReleasedReservation[],
	staff: Staff
): readonly Finding[] {
	return released.map((entry) => ({
		subject: `res_rel:${entry.lineId}`,
		order: entry.orderId,
		line: [
			entry.date,
			entry.productName,
			`−${amount(entry.releasedQty, entry.unit)}`,
			entry.thresholdDays === 0 ? 'No DO on delivery day' : `No DO within ${entry.thresholdDays}d`
		].join(' · '),
		people: concerned(staff, entry.ownerId)
	}));
}

/** Exact auto-release / expiry schedule for an active reservation if no Kingdee delivery order is posted. */
export type ReservationExpiry =
	| { readonly kind: 'undated' }
	| { readonly kind: 'lapsed'; readonly dueDate: PlainDate }
	| {
			readonly kind: 'at_risk_no_do';
			readonly releaseDate: PlainDate;
			readonly dueDate: PlainDate;
			readonly thresholdDays: number;
	  }
	| {
			readonly kind: 'no_do_cutoff';
			readonly releaseDate: PlainDate;
			readonly dueDate: PlainDate;
			readonly daysLeft: number;
			readonly thresholdDays: number;
	  }
	| {
			readonly kind: 'midnight_after_due';
			readonly releaseDate: PlainDate;
			readonly dueDate: PlainDate;
			readonly daysLeft: number;
	  };

/**
 * Pure kernel: computes when a reserved sales line will automatically release if unused (no Kingdee DO).
 * Mirrors `warnings` automation:
 * - At 08:00 daily, releases any reservation with `dueDate <= today + thresholdDays` and no DO
 *   (so the cutoff date is `dueDate - thresholdDays` at 08:00).
 * - At 00:00 midnight after `dueDate`, clears any unfulfilled lapsed reservation even if `thresholdDays` is null.
 */
export function reservationExpiry(
	deliveryDate: PlainDate | null,
	thresholdDays: number | null,
	today: PlainDate
): ReservationExpiry {
	if (deliveryDate === null) return { kind: 'undated' };
	if (deliveryDate < today) return { kind: 'lapsed', dueDate: deliveryDate };
	if (thresholdDays !== null) {
		const releaseDate = PlainDate.addDays(deliveryDate, -thresholdDays);
		if (releaseDate < today) {
			return { kind: 'at_risk_no_do', releaseDate, dueDate: deliveryDate, thresholdDays };
		}
		return {
			kind: 'no_do_cutoff',
			releaseDate,
			dueDate: deliveryDate,
			daysLeft: PlainDate.diffDays(releaseDate, today),
			thresholdDays
		};
	}
	const releaseDate = PlainDate.addDays(deliveryDate, 1);
	return {
		kind: 'midnight_after_due',
		releaseDate,
		dueDate: deliveryDate,
		daysLeft: PlainDate.diffDays(releaseDate, today)
	};
}

// ── Per-delivery reservation eligibility & action rules ──

export type ReservationKind = 'reserve' | 'release' | 'give';

export type TeamTreeNode = {
	readonly id: Id<'sys_team'>;
	readonly parent: Id<'sys_team'> | null;
	readonly policies: readonly string[];
};

/**
 * Pure kernel: returns whether `caller` is authorized to transfer a reservation away from `fromOwner`.
 * Only Admins or Commercial Managers (`policies.includes('manager')`) may execute reservation transfers;
 * non-admin managers are strictly scoped to their own team tree (same team, descendant teams, or own order).
 * Salespeople may never transfer reserved goods — not even between two of their own orders.
 */
export function canManageTransfer(input: {
	readonly caller: {
		readonly id: Id<'sys_user'>;
		readonly admin: boolean;
		readonly team: Id<'sys_team'> | null;
	} | null;
	readonly fromOwner: {
		readonly id: Id<'sys_user'>;
		readonly team: Id<'sys_team'> | null;
	} | null;
	readonly teams: readonly TeamTreeNode[];
}): boolean {
	const { caller, fromOwner, teams } = input;
	if (!caller || !fromOwner) return false;
	if (caller.admin) return true;
	if (caller.team === null) return false;
	const callerTeam = teams.find((team) => team.id === caller.team);
	if (!callerTeam || !callerTeam.policies.includes('manager')) return false;
	if (fromOwner.id === caller.id) return true;
	if (fromOwner.team === null) return false;
	const allowed = new Set<Id<'sys_team'>>([caller.team]);
	let grew = true;
	while (grew) {
		grew = false;
		for (const team of teams) {
			if (team.parent !== null && allowed.has(team.parent) && !allowed.has(team.id)) {
				allowed.add(team.id);
				grew = true;
			}
		}
	}
	return allowed.has(fromOwner.team);
}

/**
 * What a delivery's own warehouse can still let it reserve. A delivery due today is itself among what is due there, so
 * while Available is not negative its own unreserved quantity is not held against it (reserving moves it from due to
 * reserved). Once Available is negative, reserving anything still leaves Available negative and is refused.
 */
export const reservableQty = (
	delivery: Pick<Delivery, 'day' | 'rest'>,
	region: { readonly available: ScaledDecimal } | undefined,
	today: string
): ScaledDecimal => {
	if (!region || cmpDecimal(region.available, DECIMAL_ZERO) < 0) return DECIMAL_ZERO;
	return delivery.day === today ? addDecimal(region.available, delivery.rest) : region.available;
};

/**
 * Whether goods of a warehouse can still be reserved for a delivery: it ships from there, wants more, and no approval
 * holds it, since nothing of it changes until that is decided.
 */
export const wantsFrom = (delivery: Delivery, regionKey: string | null) =>
	regionKey !== null &&
	delivery.line.kind === 'order' &&
	delivery.line.orderId !== null &&
	delivery.line.regionKey === regionKey &&
	deliveryMoves[delivery.state].includes('reserve') &&
	cmpDecimal(delivery.rest, DECIMAL_ZERO) > 0;

/** A delivery of the reader's own. */
export const isOwn = ({ line }: Pick<Delivery, 'line'>, actorId: string | null) =>
	actorId !== null && line.kind === 'order' && line.ownerId === actorId;

/**
 * What a member may start from a delivery:
 * - On their own delivery: `reserve` and `release` (plus `give` ONLY when `canTransfer` is true, i.e. Commercial Manager / Admin).
 * - On a subordinate's reserved delivery: `give` ONLY when `canTransfer` is true.
 * Salespeople never transfer reserved goods (even between their own orders); managers execute all transfers.
 */
export const reservationActions = (
	delivery: Delivery,
	actorId: string | null,
	canTransfer = false
): readonly ReservationKind[] => {
	const { line } = delivery;
	if (actorId === null || line.kind !== 'order' || line.orderId === null) return [];
	const mayGive = canTransfer && deliveryMoves[delivery.state].includes('give');
	if (!isOwn(delivery, actorId)) return mayGive ? (['give'] as const) : [];
	const { regionKey } = line;
	return [
		...(wantsFrom(delivery, regionKey) ? (['reserve'] as const) : []),
		...(deliveryMoves[delivery.state].includes('release') ? (['release'] as const) : []),
		...(mayGive ? (['give'] as const) : [])
	];
};

// ── Reservation transfer (`give_reserved` & `give_targets`) pure planning and selection kernels ──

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

const localized = (
	key: MessageKey,
	values?: { readonly [name: string]: string | number }
): LocalizedMessage => (values === undefined ? { key } : { key, values });

const normalizeDecimalInput = (raw: string): string => {
	const trimmed = raw.trim();
	const withLead = trimmed.startsWith('.')
		? `0${trimmed}`
		: trimmed.startsWith('+.')
			? `+0${trimmed.slice(1)}`
			: trimmed.startsWith('-.')
				? `-0${trimmed.slice(1)}`
				: trimmed;
	return withLead.replace(/^([+-]?\d+)\.([eE][+-]?\d+)?$/, '$1$2');
};

export type TransferRequestRefusalKey =
	| 'errors.reserve_owner_only'
	| 'errors.order_archived'
	| 'errors.give_same_line'
	| 'errors.give_positive';

export type TransferRequestCheck =
	| { readonly ok: false; readonly key: TransferRequestRefusalKey }
	| {
			readonly ok: true;
			readonly giver: Id<'sys_user'>;
			readonly toLineId: Id<'order_lines'>;
			readonly amount: ScaledDecimal;
	  };

/** Pre-query request validation for `give_reserved`: authenticated member, valid distinct target line, positive amount. */
export function validateTransferRequest(input: {
	readonly giver: Id<'sys_user'> | null;
	readonly fromLineId: Id<'order_lines'>;
	readonly toLineId: Id<'order_lines'> | null;
	readonly amountRaw: string;
}): TransferRequestCheck {
	if (input.giver === null) return { ok: false, key: 'errors.reserve_owner_only' };
	if (input.toLineId === null) return { ok: false, key: 'errors.order_archived' };
	if (input.fromLineId === input.toLineId) return { ok: false, key: 'errors.give_same_line' };
	const parsed = parseDecimal(normalizeDecimalInput(input.amountRaw));
	if (parsed === undefined || cmpDecimal(parsed, DECIMAL_ZERO) <= 0)
		return { ok: false, key: 'errors.give_positive' };
	return {
		ok: true,
		giver: input.giver,
		toLineId: input.toLineId,
		amount: parsed
	};
}

export type TransferLineInput = {
	readonly id: Id<'order_lines'>;
	readonly revision: number;
	readonly product: Id<'products'>;
	readonly unit: string;
	readonly reserved: string;
	readonly open_qty: string | null;
	readonly $approval?: unknown;
	readonly group: {
		readonly sequence: number;
		readonly estimated_delivery_date: PlainDate;
	} | null;
};

export type TransferOrderInput = {
	readonly id: Id<'orders'>;
	readonly number: string;
	readonly direction: 'sales' | 'purchasing';
	readonly owner: Id<'sys_user'> | null;
	readonly warehouse: Id<'warehouses'> | null;
	readonly archived: boolean;
	readonly active: boolean;
	readonly estimated_delivery_date: PlainDate | null;
	readonly kingdee: {
		readonly status: 'draft' | 'issued' | 'void';
		readonly closed: boolean;
		readonly owner_verified?: boolean | null;
	} | null;
	readonly $approval?: unknown;
};

export type TransferWarehouseInput = {
	readonly id: Id<'warehouses'>;
	readonly name: string;
	readonly group_code?: string | null;
	readonly group_name?: string | null;
};

export type TransferUserInput = {
	readonly id: Id<'sys_user'>;
	readonly admin: boolean;
	readonly team: Id<'sys_team'> | null;
	readonly name?: string | null;
	readonly email?: string | null;
};

export type TransferPlanRefusalKey =
	| 'errors.order_archived'
	| 'errors.give_held'
	| 'errors.reserve_sales_only'
	| 'errors.give_manager_only'
	| 'errors.kingdee_ended'
	| 'errors.give_unbalanced'
	| 'errors.reserve_no_warehouse'
	| 'errors.give_region_mismatch'
	| 'errors.reserve_late'
	| 'errors.unit_mismatch'
	| 'errors.give_positive'
	| 'errors.give_exceeds_reserved'
	| 'errors.reserve_above_open';

export type TransferNotice = {
	readonly to: readonly { readonly user: Id<'sys_user'> }[];
	readonly title: LocalizedMessage;
	readonly description: LocalizedMessage;
	readonly link: { readonly path: string };
	readonly once: string;
};

export type ReservationTransferPlan =
	| { readonly ok: false; readonly key: TransferPlanRefusalKey }
	| {
			readonly ok: true;
			readonly fromNext: string;
			readonly toNext: string;
			readonly updates: readonly [
				{
					readonly target: { readonly id: Id<'order_lines'>; readonly revision: number };
					readonly set: { readonly reserved: string };
				},
				{
					readonly target: { readonly id: Id<'order_lines'>; readonly revision: number };
					readonly set: { readonly reserved: string };
				}
			];
			readonly notices: readonly TransferNotice[];
	  };

/**
 * Pure execution planner for `give_reserved`:
 * enforces approval locks, sales direction, Manager-only team authorization, active/non-archived state,
 * same product and warehouse region, non-lapsed delivery dates, unit conversion, reserve/open bounds,
 * exact zero-sum balance after 3-decimal storage rounding, and dual-party notification payloads.
 */
export function planReservationTransfer(input: {
	readonly giver: Id<'sys_user'>;
	readonly amount: ScaledDecimal;
	readonly unit: string;
	readonly today: PlainDate;
	readonly fromLine: TransferLineInput;
	readonly toLine: TransferLineInput;
	readonly fromOrder: TransferOrderInput | undefined;
	readonly toOrder: TransferOrderInput | undefined;
	readonly warehouses: readonly TransferWarehouseInput[];
	readonly callerUser: TransferUserInput | null;
	readonly fromOwnerUser: {
		readonly id: Id<'sys_user'>;
		readonly team: Id<'sys_team'> | null;
	} | null;
	readonly teams: readonly TeamTreeNode[];
	readonly product: { readonly id: Id<'products'>; readonly name: string } | null;
}): ReservationTransferPlan {
	const {
		giver,
		amount: amountVal,
		unit,
		today,
		fromLine,
		toLine,
		fromOrder,
		toOrder,
		warehouses,
		callerUser,
		fromOwnerUser,
		teams,
		product
	} = input;
	if (!fromOrder || !toOrder) return { ok: false, key: 'errors.order_archived' };
	if (fromLine.$approval || toLine.$approval || fromOrder.$approval || toOrder.$approval)
		return { ok: false, key: 'errors.give_held' };
	if (fromOrder.direction !== 'sales' || toOrder.direction !== 'sales')
		return { ok: false, key: 'errors.reserve_sales_only' };
	if (fromOrder.kingdee && fromOrder.kingdee.owner_verified !== true)
		return { ok: false, key: 'errors.give_manager_only' };
	if (!canManageTransfer({ caller: callerUser, fromOwner: fromOwnerUser, teams }))
		return { ok: false, key: 'errors.give_manager_only' };
	if (fromOrder.archived || toOrder.archived) return { ok: false, key: 'errors.order_archived' };
	if (!fromOrder.active || !toOrder.active || kingdeeEnded(fromOrder) || kingdeeEnded(toOrder))
		return { ok: false, key: 'errors.kingdee_ended' };
	if (fromLine.product !== toLine.product) return { ok: false, key: 'errors.give_unbalanced' };

	const regionOf = new Map(warehouses.map((warehouse) => [warehouse.id, regionKeyOf(warehouse)]));
	const fromRegion = fromOrder.warehouse ? (regionOf.get(fromOrder.warehouse) ?? null) : null;
	const toRegion = toOrder.warehouse ? (regionOf.get(toOrder.warehouse) ?? null) : null;
	if (fromRegion === null || toRegion === null)
		return { ok: false, key: 'errors.reserve_no_warehouse' };
	if (fromRegion !== toRegion) return { ok: false, key: 'errors.give_region_mismatch' };

	const fromDate =
		fromLine.group?.estimated_delivery_date ?? fromOrder.estimated_delivery_date ?? null;
	const toDate = toLine.group?.estimated_delivery_date ?? toOrder.estimated_delivery_date ?? null;
	if (fromDate === null || fromDate < today || toDate === null || toDate < today)
		return { ok: false, key: 'errors.reserve_late' };

	const drop = toBaseQty(amountVal, unit, fromLine.unit);
	const add = toBaseQty(amountVal, unit, toLine.unit);
	if (drop === null || add === null) return { ok: false, key: 'errors.unit_mismatch' };
	if (cmpDecimal(drop, DECIMAL_ZERO) <= 0 || cmpDecimal(add, DECIMAL_ZERO) <= 0)
		return { ok: false, key: 'errors.give_positive' };

	const fromBefore = parseDecimalUnsafe(fromLine.reserved);
	const toBefore = parseDecimalUnsafe(toLine.reserved);
	const toOpen = parseDecimalUnsafe(toLine.open_qty ?? '0');
	if (cmpDecimal(drop, fromBefore) > 0) return { ok: false, key: 'errors.give_exceeds_reserved' };
	const toAfter = addDecimal(toBefore, add);
	if (cmpDecimal(toAfter, toOpen) > 0) return { ok: false, key: 'errors.reserve_above_open' };

	const fromAfter = subDecimal(fromBefore, drop);
	const fromNext = fixedQty3(fromAfter);
	const toNext = fixedQty3(toAfter);

	const balance = evaluateTransferBalance([
		{
			row: 0,
			product: fromLine.product,
			regionKey: fromRegion,
			unit: fromLine.unit,
			before: fromLine.reserved,
			after: fromNext
		},
		{
			row: 1,
			product: toLine.product,
			regionKey: toRegion,
			unit: toLine.unit,
			before: toLine.reserved,
			after: toNext
		}
	]);
	if (balance.kind !== 'balanced')
		return { ok: false, key: balance.kind === 'invalid' ? balance.key : 'errors.give_unbalanced' };

	const notices: TransferNotice[] = [];
	const recipient = toOrder.owner;
	const originalHolder = fromOrder.owner;
	if (product) {
		const rawQty = formatQty(amountVal);
		const shownQty = qtyToDisplay(rawQty, unit) ?? rawQty;
		const shownUnit = displayUnit(unit, 'en') || unit;
		const fromBatch = fromLine.group ? ` B${fromLine.group.sequence}` : '';
		const toBatch = toLine.group ? ` B${toLine.group.sequence}` : '';
		const said = {
			sender: callerUser?.name?.trim() || (callerUser?.email ?? ''),
			quantity: `${shownQty} ${shownUnit}`,
			product: product.name,
			region: regionLabelOf(fromRegion, warehouses) ?? '',
			from_order: `${fromOrder.number}${fromBatch}`,
			to_order: `${toOrder.number}${toBatch}`
		};
		if (recipient !== null && recipient !== giver) {
			notices.push({
				to: [{ user: recipient }],
				title: localized('notifications.stock.given_title', said),
				description: localized('notifications.stock.given_body', said),
				link: { path: `/app/logistics/warehouse/stock?tab=stock&product=${product.id}` },
				once: `give:${giver}:${recipient}:${fromLine.id}:${toLine.id}:${fromLine.revision}`
			});
		}
		if (originalHolder !== null && originalHolder !== giver && originalHolder !== recipient) {
			notices.push({
				to: [{ user: originalHolder }],
				title: localized('notifications.stock.transferred_from_title', said),
				description: localized('notifications.stock.transferred_from_body', said),
				link: { path: `/app/logistics/warehouse/stock?tab=stock&product=${product.id}` },
				once: `give-from:${giver}:${originalHolder}:${fromLine.id}:${toLine.id}:${fromLine.revision}`
			});
		}
	}

	return {
		ok: true,
		fromNext,
		toNext,
		updates: [
			{ target: { id: fromLine.id, revision: fromLine.revision }, set: { reserved: fromNext } },
			{ target: { id: toLine.id, revision: toLine.revision }, set: { reserved: toNext } }
		],
		notices
	};
}

export type TransferSourceRefusalKey =
	| 'errors.order_archived'
	| 'errors.reserve_sales_only'
	| 'errors.give_manager_only'
	| 'errors.kingdee_ended'
	| 'errors.reserve_no_warehouse'
	| 'errors.reserve_late'
	| 'errors.give_held';

export type TransferSourceCheck =
	| { readonly kind: 'refuse'; readonly key: TransferSourceRefusalKey }
	| { readonly kind: 'empty' }
	| { readonly kind: 'ready'; readonly fromRegion: string };

/**
 * Pure source-line eligibility validator for `give_targets`:
 * verifies sales direction, Kingdee owner verification, Manager-only team scope, active/non-archived state,
 * warehouse region, delivery date >= today, no pending approval, and positive reserved quantity.
 */
export function validateTransferSource(input: {
	readonly fromLine: Pick<TransferLineInput, 'reserved' | '$approval' | 'group'>;
	readonly fromOrder: TransferOrderInput | undefined;
	readonly callerUser: TransferUserInput | null;
	readonly ownerUser: { readonly id: Id<'sys_user'>; readonly team: Id<'sys_team'> | null } | null;
	readonly teams: readonly TeamTreeNode[];
	readonly warehouses: readonly TransferWarehouseInput[];
	readonly today: PlainDate;
}): TransferSourceCheck {
	const { fromLine, fromOrder, callerUser, ownerUser, teams, warehouses, today } = input;
	if (!fromOrder) return { kind: 'refuse', key: 'errors.order_archived' };
	if (fromOrder.direction !== 'sales') return { kind: 'refuse', key: 'errors.reserve_sales_only' };
	if (fromOrder.kingdee && fromOrder.kingdee.owner_verified !== true)
		return { kind: 'refuse', key: 'errors.give_manager_only' };
	if (!canManageTransfer({ caller: callerUser, fromOwner: ownerUser, teams }))
		return { kind: 'refuse', key: 'errors.give_manager_only' };
	if (fromOrder.archived) return { kind: 'refuse', key: 'errors.order_archived' };
	if (!fromOrder.active || kingdeeEnded(fromOrder))
		return { kind: 'refuse', key: 'errors.kingdee_ended' };

	const regionOf = new Map(warehouses.map((warehouse) => [warehouse.id, regionKeyOf(warehouse)]));
	const fromRegion = fromOrder.warehouse ? (regionOf.get(fromOrder.warehouse) ?? null) : null;
	if (fromRegion === null) return { kind: 'refuse', key: 'errors.reserve_no_warehouse' };

	const fromDate =
		fromLine.group?.estimated_delivery_date ?? fromOrder.estimated_delivery_date ?? null;
	if (fromDate === null || fromDate < today) return { kind: 'refuse', key: 'errors.reserve_late' };
	if (fromLine.$approval || fromOrder.$approval) return { kind: 'refuse', key: 'errors.give_held' };
	if (cmpDecimal(parseDecimalUnsafe(fromLine.reserved), DECIMAL_ZERO) <= 0)
		return { kind: 'empty' };
	return { kind: 'ready', fromRegion };
}

export type TransferTargetCandidateLine = {
	readonly id: Id<'order_lines'>;
	readonly order: { readonly id: Id<'orders'> } | null;
	readonly unit: string;
	readonly open_qty: string | null;
	readonly reserved: string;
	readonly created_at: string;
	readonly $approval?: unknown;
	readonly group: {
		readonly sequence: number;
		readonly estimated_delivery_date: PlainDate;
	} | null;
};

export type TransferTargetCandidateOrder = TransferOrderInput & {
	readonly owner_name: string | null;
	readonly ordered_on: PlainDate | null;
};

export type TransferTargetRow = {
	readonly line: Id<'order_lines'>;
	readonly order_number: string;
	readonly batch_label: string;
	readonly date: PlainDate;
	readonly owner_name: string;
	readonly own: boolean;
	readonly unit: string;
	readonly open_qty: string;
	readonly reserved: string;
	readonly rest: string;
	readonly ordered_on: string;
	readonly created_at: string;
};

/**
 * Pure target selection & deterministic ordering for `give_targets`:
 * keeps active, non-held, non-ended, same-region, unit-compatible sales deliveries dated >= `today`
 * with positive remaining unreserved open quantity (`open_qty - reserved > 0`), ordered by
 * `(date, ordered_on || '9999-12-31', created_at, naturalCompare(order_number))`.
 */
export function selectTransferTargets(input: {
	readonly fromLineId: Id<'order_lines'>;
	readonly fromUnit: string;
	readonly fromRegion: string;
	readonly caller: Id<'sys_user'>;
	readonly today: PlainDate;
	readonly warehouses: readonly TransferWarehouseInput[];
	readonly candidates: readonly TransferTargetCandidateLine[];
	readonly orders: readonly TransferTargetCandidateOrder[];
}): readonly TransferTargetRow[] {
	const { fromLineId, fromUnit, fromRegion, caller, today, warehouses, candidates, orders } = input;
	const regionOf = new Map(warehouses.map((warehouse) => [warehouse.id, regionKeyOf(warehouse)]));
	const orderById = new Map(orders.map((order) => [order.id, order]));

	return candidates
		.flatMap((row): readonly TransferTargetRow[] => {
			if (row.id === fromLineId || row.$approval) return [];
			const order = row.order ? orderById.get(row.order.id) : undefined;
			if (!order || order.$approval || order.archived || !order.active || kingdeeEnded(order))
				return [];
			const region = order.warehouse ? (regionOf.get(order.warehouse) ?? null) : null;
			if (region !== fromRegion) return [];
			const date = row.group?.estimated_delivery_date ?? order.estimated_delivery_date ?? null;
			if (date === null || date < today) return [];
			if (toBaseQty('1', fromUnit, row.unit) === null) return [];
			const open = parseDecimalUnsafe(row.open_qty ?? '0');
			const reserved = parseDecimalUnsafe(row.reserved);
			const rest = subDecimal(open, reserved);
			if (cmpDecimal(rest, DECIMAL_ZERO) <= 0) return [];
			return [
				{
					line: row.id,
					order_number: order.number,
					batch_label: row.group ? `B${row.group.sequence}` : '',
					date,
					owner_name: order.owner_name ?? '',
					own: order.owner === caller,
					unit: row.unit,
					open_qty: row.open_qty ?? '0',
					reserved: row.reserved,
					rest: formatQty(rest),
					ordered_on: order.ordered_on ?? '',
					created_at: new Date(row.created_at).toISOString()
				}
			];
		})
		.toSorted(
			(a, b) =>
				compareAscii(a.date, b.date) ||
				compareAscii(a.ordered_on || '9999-12-31', b.ordered_on || '9999-12-31') ||
				compareAscii(a.created_at, b.created_at) ||
				naturalCompare(a.order_number, b.order_number)
		);
}
