import { bills, directionsOf, type Direction } from './bills.js';
import {
	fallbackOrderUuid,
	importedOrderIdentity,
	importedOrderKey,
	queryIdForOrderUuid
} from './order-identity.js';
import { BigDecimal, Effect, Result, Schema } from 'effect';
import { msg, type Id, type InstanceId, type Json, type Row } from '@norbital-ai/fuselage';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import { hash } from '../../service/commercial/io.js';
import {
	parseKingdeePurchaseLinks,
	splitKingdeePurchaseRefs
} from '../../service/purchase_link/+service.js';
import { kingdeeWriteTarget } from './configuration.js';
import { columns, formatDecimal, SourceRowInvalid, type SqlRow } from './polling.js';
import {
	checked,
	exactId,
	familyProjection,
	flag,
	headerUuidWindow,
	headerWindow,
	kingdeeOrder,
	nextOwned,
	nullableText,
	orderWindow,
	distinctOrders,
	inChunks,
	ownedByUuid,
	pairLines,
	quietOwnedPage,
	readOwned,
	readSourceOrderFamilies,
	selectByIds,
	text,
	type CursorAttention,
	type KingdeeOrder,
	type OrderSourceContext
} from './order-source.js';
import { sourceEntryIds, type OrderPayload } from './order-batch.js';
import {
	kingdeeStatusTransition,
	SourceOrderConflict,
	sourceOrderUuid,
	submitOrder,
	transitionKingdeeOrderStatus,
	writeOrderNotes
} from './submission.js';

type KingdeeLine = KingdeeOrder['lines'][number];
// What one page of the orders feed takes, inside the processing time a read has: Kingdee headers that moved,
// imported drafts to confirm, and orders held here that a sweep goes through.
const HEADERS = 200;
const STAGED = 100;
const ORDERS_BATCH = 100;
type Terms = Pick<
	Row<'order_lines'>,
	| 'product_code'
	| 'unit'
	| 'quantity'
	| 'unit_price'
	| 'discount_pct'
	| 'tax_rate'
	| 'net'
	| 'tax'
	| 'total'
>;
/** The id map's identity for an owned order: `<direction>:<branch>:<FInterID>:<source_order_key>`. */
const binding = (direction: Direction, branch: string, fid: string, key: string) =>
	`${direction}:${branch}:${fid}:${key}`;
/** What a batch is known by within its order, in the id map and to the write that answers for it. */
const groupKey = (group: Pick<Row<'order_groups'>, 'source_key' | 'estimated_delivery_date'>) =>
	group.source_key ?? group.estimated_delivery_date;
const groupIdentity = (order: string, key: string) => `${order}:group:${key}`;
/** The order header the order mirrors; its hash is the order row's `$version`. */
const headerVersion = ({ lines: _, uuid: __, ...header }: KingdeeOrder) => hash(header);
/** A line and the currency its order is in; its hash is the line row's `$version`. */
const lineVersion = ({ detail: _, ...line }: KingdeeLine, currency: string) =>
	hash({ ...line, currency });
const effective = (line: Pick<Terms, 'unit_price' | 'discount_pct'>) =>
	BigDecimal.scale(
		BigDecimal.round(
			BigDecimal.divideUnsafe(
				BigDecimal.multiply(
					BigDecimal.fromStringUnsafe(line.unit_price),
					BigDecimal.subtract(
						BigDecimal.fromBigInt(100n),
						BigDecimal.fromStringUnsafe(line.discount_pct)
					)
				),
				BigDecimal.fromBigInt(100n)
			),
			{ scale: 12 }
		),
		12
	);
const fitScale = (value: BigDecimal.BigDecimal | string, maxScale: number) => {
	const d = typeof value === 'string' ? BigDecimal.fromStringUnsafe(value) : value;
	return formatDecimal(
		d.scale > maxScale ? BigDecimal.scale(BigDecimal.round(d, { scale: maxScale }), maxScale) : d
	);
};
const kingdeePrice = (line: KingdeeLine, inclusive: boolean) =>
	BigDecimal.fromStringUnsafe(inclusive ? line.inclusive : line.exclusive);
const priceOf = (value: BigDecimal.BigDecimal) => BigDecimal.round(value, { scale: 4 });
/** Kingdee's entry says what the line says. */
const sameLine = (line: Terms, entry: KingdeeLine, inclusive: boolean) =>
	entry.item === line.product_code &&
	entry.unit === line.unit &&
	BigDecimal.equals(
		BigDecimal.fromStringUnsafe(entry.quantity),
		BigDecimal.fromStringUnsafe(line.quantity)
	) &&
	// the line keeps four decimals of the price Kingdee computes; the amounts below are exact
	BigDecimal.equals(priceOf(kingdeePrice(entry, inclusive)), priceOf(effective(line))) &&
	(['tax_rate', 'net', 'tax', 'total'] as const).every((field) =>
		BigDecimal.equals(
			BigDecimal.fromStringUnsafe(entry[field]),
			BigDecimal.fromStringUnsafe(line[field])
		)
	);
/** When an order of this ledger last changed here: an approval's decision changes what it held. */
const decidedAt = (ctx: OrderSourceContext, instance: InstanceId<'kingdee'>) =>
	Effect.all(
		{
			orders: ctx.query.orders({
				name: 'default',
				where: { ledger: { eq: instance } },
				aggregate: { max: ['updated_at'] }
			}),
			order_lines: ctx.query.order_lines({
				name: 'default',
				where: { order: { is: { ledger: { eq: instance } } } },
				aggregate: { max: ['updated_at'] }
			})
		},
		{ concurrency: 'unbounded' }
	).pipe(
		Effect.map(({ orders, order_lines }) => [
			orders.max?.updated_at ?? null,
			order_lines.max?.updated_at ?? null
		])
	);
/** The state of a record's last write that Kingdee has yet to take, or refused. */
type Unsettled = 'pending' | 'failed';
/** The records whose last write stands so: found by a filter, since a delivery moves no row a read could notice. */
const whoseWrite = (states: readonly Unsettled[]) => ({
	$sync: { kingdee: { status: { in: states } } }
});
/**
 * The batches of this ledger's orders whose last edit Kingdee has not taken (`pending`) or refused (`failed`), with the Kingdee
 * entries of their lines: what those entries are due on is not yet, or no longer, what the batch says here.
 */
const unsettledGroups = Effect.fnUntraced(function* (
	ctx: OrderSourceContext,
	instance: InstanceId<'kingdee'>
) {
	const groups: (Pick<
		Row<'order_groups'>,
		'id' | 'order' | 'revision' | 'estimated_delivery_date' | 'source_key'
	> & { readonly write: Unsettled; readonly entries: Set<string> })[] = [];
	yield* ctx.query.order_groups(
		{
			name: 'default',
			omit: ['lines'],
			where: {
				order: { is: { ledger: { eq: instance }, archived: { eq: false } } },
				...whoseWrite(['pending', 'failed'])
			},
			limit: 1000
		},
		function* (batch) {
			for (const { order, ...group } of batch)
				if (order)
					groups.push({
						...group,
						order: order.id,
						write: group.$sync?.kingdee?.status === 'failed' ? 'failed' : 'pending',
						entries: new Set()
					});
		}
	);
	const byId = new Map(groups.map((group) => [group.id, group]));
	if (groups.length > 0)
		yield* ctx.query.order_lines(
			{
				name: 'row',
				where: {
					or: inChunks([...byId.keys()]).map((ids) => ({ group: { in: ids } })),
					source_entry_id: { is_null: false }
				},
				limit: 1000
			},
			function* (batch) {
				for (const { group, source_entry_id } of batch)
					if (group && source_entry_id) byId.get(group)?.entries.add(source_entry_id);
			}
		);
	return groups;
});
/** Changes when one of them is edited, sent or refused: what an order that waits on a batch waits for. */
const groupsStand = (groups: Effect.Success<ReturnType<typeof unsettledGroups>>) =>
	hash(groups.map(({ id, revision, write }) => [id, revision, write]).sort());
/** An order the read holds back, and why. */
type Waiting = { readonly order: string; readonly reason: string };
const ORDERS_NAMED = 3;
const REASONS_SAID = 3;
/**
 * What the read holds back, once per reason with its first orders: a sentence per order outgrows the connection's
 * health line and every notice that quotes it.
 */
export const sourceAttention = (issues: readonly Waiting[]): CursorAttention | undefined => {
	const reasons = [...Map.groupBy(issues, (issue) => issue.reason)];
	const said = reasons.slice(0, REASONS_SAID).map(([reason, held]) => {
		const named = held
			.slice(0, ORDERS_NAMED)
			.map((issue) => issue.order)
			.join(', ');
		const more = held.length > ORDERS_NAMED ? ` and ${held.length - ORDERS_NAMED} more` : '';
		return `${reason}: ${held.length === 1 ? '1 order' : `${held.length} orders`} (${named}${more}).`;
	});
	const rest = reasons.length - REASONS_SAID;
	const all = [
		...said,
		...(rest > 0 ? [`${rest} more reason${rest === 1 ? '' : 's'} hold other orders.`] : [])
	];
	return all.length ? { code: 'orderSource', message: all.join(' ') } : undefined;
};
/** A header row with no lines read: what the SO's header alone says. */
const headerOnly = (live: SqlRow, direction: Direction) =>
	checked(() =>
		kingdeeOrder(
			{ live, headers: [live], reference: text(live, 'reference'), lines: [] },
			direction
		)
	);
const isDeletedDraftSentinel = (header: SqlRow) =>
	nullableText(header, 'reference') === null && header['fid'] != null;
// An order entered in Kingdee's own client may carry no UUID (a PO never does): its FInterID makes one.
const uuidOf = (header: SqlRow, direction?: Direction) =>
	checked(() => {
		if (flag(header, 'archive')) return null;
		const raw = nullableText(header, 'uuid')?.toLowerCase();
		if (raw) return raw;
		return header['fid'] == null
			? null
			: fallbackOrderUuid(
					direction ?? (header['direction'] === 'purchasing' ? 'purchasing' : 'sales'),
					exactId(header, 'fid')
				);
	});

/**
 * The SO and PO headers this ledger's orders mirror, read by one rowversion window: a header that moved updates its
 * confirmed order; a live one no order holds yet arrives as a draft and is confirmed by the next read, so a
 * Kingdee-created order needs no listing of the branch. A party or employee changed there moves the order.
 */
export const readKingdeeOrders = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: OrderSourceContext,
	unchanged: boolean
) {
	const directions = directionsOf(ctx.configuration);
	// Kingdee first: a quiet window, with nothing changed here, asks the workspace nothing
	const window = yield* orderWindow(
		ctx,
		cursor,
		HEADERS,
		(initial) => headerWindow(directions, initial),
		// POs switched on, or orders let in, begin the read again: every one Kingdee already holds arrives
		{
			extent: `${directions.join('+')}${kingdeeWriteTarget(ctx.configuration) === null ? '' : ':orders:all:names'}`
		}
	);
	if (unchanged && window.quiet) return quietOwnedPage(cursor);
	const {
		orders: drafts,
		parties: partyCount,
		settlements: settlementCount,
		user_profiles
	} = yield* Effect.all(
		{
			orders: ctx.query.orders({
				name: 'row',
				where: {
					ledger: { eq: instance },
					direction: { in: [...directions] },
					linked: { eq: false },
					source_order_key: { is_null: false }
				},
				limit: STAGED
			}),
			parties: ctx.query.parties({
				name: 'default',
				where: { source: { eq: instance }, active: { eq: true } },
				aggregate: { count: true }
			}),
			settlements: ctx.query.settlements({
				name: 'default',
				where: { source: { eq: instance } },
				aggregate: { count: true }
			}),
			user_profiles: ctx.query.user_profiles({
				name: 'row',
				where: { kingdee_employee_id: { is_null: false } },
				limit: 10_000
			})
		},
		{ concurrency: 'unbounded' }
	);
	const staged = new Map(
		drafts.rows.flatMap((row) => {
			const uuid = importedOrderIdentity(row.source_order_key ?? '')?.uuid;
			return uuid && row.source_order_key ? [[uuid, row.source_order_key] as const] : [];
		})
	);
	// A profile edit does not change Kingdee's rowversion. Revisit owned headers on a binding
	// change, even if an earlier import succeeded via the default owner. Keep the source bookmark.
	const profiled = user_profiles.rows.map((profile) => profile.user_id);
	const activeUsers = profiled.length
		? (yield* ctx.query.sys_user({
				name: 'default',
				where: { active: { eq: true }, id: { in: profiled } },
				limit: profiled.length
			})).rows
		: [];
	const active = new Set(activeUsers.map((user) => user.id));
	const ownerNameById = new Map(activeUsers.map((user) => [user.id, user.name]));
	const profiles = user_profiles.rows.filter((p) => active.has(p.user_id));
	const bindings = hash(
		profiles
			.map((p): readonly [string, string] => [p.user_id, p.kingdee_employee_id ?? ''])
			.sort(([a], [b]) => a.localeCompare(b))
	);
	const rebind = window.first && !window.initial && !window.before?.startsWith(bindings + '|');
	const { retry, close } = window.with(
		bindings +
			'|' +
			hash([
				partyCount.count ?? 0,
				settlementCount.count ?? 0,
				ctx.configuration.defaultEmployeeId ?? null,
				window.waits ? yield* decidedAt(ctx, instance) : null
			])
	);
	// an edit Kingdee refused is over: the order is read again, though Kingdee never moved, and its own terms return
	const refused = window.first
		? yield* readOwned(ctx, instance, directions, {
				kingdee: { is_null: false },
				...whoseWrite(['failed'])
			})
		: [];
	if (
		window.headers.length === 0 &&
		!rebind &&
		!window.initial &&
		window.ownedAfter === null &&
		staged.size === 0 &&
		retry.length === 0 &&
		refused.length === 0
	) {
		return { rows: [], ...(yield* close([], window.drafts)) };
	}
	const settlements = yield* ctx.query.settlements({
		name: 'default',
		where: { source: { eq: instance } },
		limit: 10_000
	});
	const target = kingdeeWriteTarget(ctx.configuration);
	const sentinelDeletedFids = new Set<string>();
	const realWindowHeaders: SqlRow[] = [];
	for (const row of window.headers) {
		if (isDeletedDraftSentinel(row)) {
			const dir = yield* checked(() => columns(row).one('direction', ['sales', 'purchasing']));
			const fid = yield* checked(() => exactId(row, 'fid'));
			sentinelDeletedFids.add(`${dir}:${fid}`);
		} else {
			realWindowHeaders.push(row);
		}
	}
	const moved = yield* Effect.forEach(realWindowHeaders, (row) => uuidOf(row));
	const forced = window.first ? [...staged.keys(), ...retry] : [];
	// the owned orders this page can name: every one on the initial window; else those the window holds (by FInterID,
	// or not read back yet), the drafts Kingdee may delete, and on the first page those waiting by UUID
	const windowFids = yield* checked(() => window.headers.map((row) => exactId(row, 'fid')));
	const named = yield* readOwned(ctx, instance, directions, {
		or: [
			...inChunks([...new Set(windowFids)]).map((fids) => ({ kingdee_fid: { in: fids } })),
			{ kingdee: { is_null: true } },
			{ kingdee: { contains: { status: 'draft' } } }
		]
	});
	// a first read, and one after a salesperson's binding changed, go through every order held here, a page at a time
	const swept =
		(window.initial && window.first) || rebind
			? yield* readOwned(ctx, instance, directions, {}, undefined, {
					after: window.ownedAfter,
					size: ORDERS_BATCH + 1
				})
			: [];
	const found = [...named, ...swept, ...refused];
	const ownedOrders = distinctOrders([
		...found,
		...(yield* ownedByUuid(
			ctx,
			instance,
			directions,
			retry.filter((uuid) => !staged.has(uuid) && !moved.includes(uuid)),
			found
		))
	]);
	const sides = directions.map((direction) => {
		const owned = ownedOrders.filter((order) => order.direction === direction);
		return {
			bill: bills[direction],
			owned,
			anchors: owned.map((order) => ({ order: order.id, uuid: order.uuid }))
		};
	});
	const anchors = sides.flatMap((side) => side.anchors);
	const deletedDraftUuids = sides.flatMap(({ bill, owned, anchors: own }) =>
		owned
			.filter(
				(order) =>
					order.kingdee?.status === 'draft' &&
					sentinelDeletedFids.has(`${bill.direction}:${order.kingdee.fid}`)
			)
			.flatMap((order) => own.find((a) => a.order === order.id)?.uuid ?? [])
	);
	const wanted = [
		...new Set([
			...moved.flatMap((uuid) => uuid ?? []),
			...forced,
			...deletedDraftUuids,
			...swept.map((order) => order.uuid),
			...refused.map((order) => order.uuid)
		])
	];
	// a waiting or staged order that did not move is read by its UUID; the rest are the window's own rows
	const absent = forced.filter(
		(uuid) => !anchors.some((anchor) => anchor.uuid === uuid) && !moved.includes(uuid)
	);
	const issues: Waiting[] = [];
	const waiting: string[] = [];
	const newlyStaged: string[] = [];
	let confirmed = false;
	const rows = [];
	const byEmployee = Map.groupBy(profiles, (p) => p.kingdee_employee_id);
	const owner = (employee: string | null) => {
		const people = employee ? byEmployee.get(employee) : undefined;
		return people?.length === 1 ? people[0]?.user_id : undefined;
	};
	/** Who sold or bought it: the member whose employee Kingdee names, else the name Kingdee gives them. */
	const soldBy = (source: KingdeeOrder, person: Id<'sys_user'> | undefined) =>
		person === undefined ? source.employee_name : (ownerNameById.get(person) ?? null);
	// a settlement method lookup for headers being synced
	const settlement = (code: string) => settlements.rows.find((row) => row.code === code)?.id;
	const header = (
		source: KingdeeOrder,
		payment_terms: Id<'settlements'>,
		owner_verified: boolean
	) => ({
		kingdee: {
			fid: source.fid,
			reference: source.reference,
			version: source.version,
			status: source.status,
			closed: source.closed,
			...(source.employee === null ? {} : { employee_id: source.employee }),
			owner_verified,
			exchange_rate: source.exchange_rate
		},
		...(source.status === 'void' || source.closed ? { kingdee_action: null } : {}),
		currency: source.currency,
		payment_terms,
		ordered_on: source.ordered_on
	});
	const { batch: due, next: nextOwnedAfter } = nextOwned(
		ownedOrders.filter((order) => wanted.includes(order.uuid)),
		window.ownedAfter,
		ORDERS_BATCH
	);
	const ownedMore = nextOwnedAfter !== undefined;
	const anchorBatch = due.map((order) => ({
		direction: order.direction,
		anchor: { order: order.id, uuid: order.uuid }
	}));
	const lives: (readonly [Direction, SqlRow])[] = yield* checked(() =>
		realWindowHeaders.map(
			(row) => [columns(row).one('direction', ['sales', 'purchasing']), row] as const
		)
	);
	// Fetch any missing owned/absent Kingdee headers before querying local parties, so we load only referenced party codes.
	const liveByDirection = new Map<Direction, Map<string, SqlRow[]>>();
	const indexLiveRow = (
		liveByUuid: Map<string, SqlRow[]>,
		direction: Direction,
		row: SqlRow,
		uuid: string
	) => {
		const add = (key: string) => {
			const list = liveByUuid.get(key) ?? [];
			if (!list.includes(row)) list.push(row);
			liveByUuid.set(key, list);
		};
		add(uuid);
		if (row['fid'] != null) {
			const fidKey = fallbackOrderUuid(direction, exactId(row, 'fid'));
			if (fidKey !== uuid) add(fidKey);
		}
	};
	for (const { bill } of sides) {
		const { direction } = bill;
		const wantedAnchors = anchorBatch
			.filter((entry) => entry.direction === direction)
			.map((entry) => entry.anchor);
		const liveByUuid = new Map<string, SqlRow[]>();
		for (const [rowDirection, row] of lives) {
			if (rowDirection !== direction) continue;
			const uuid = yield* uuidOf(row, direction);
			if (!uuid) continue;
			yield* checked(() => indexLiveRow(liveByUuid, direction, row, uuid));
		}
		const missingQueryIds = wantedAnchors
			.map((anchor) => anchor.uuid.toLowerCase())
			.filter((uuid) => !liveByUuid.has(uuid))
			.flatMap((uuid) => {
				const qid = queryIdForOrderUuid(uuid, direction);
				return qid === null ? [] : [qid];
			});
		if (missingQueryIds.length > 0) {
			for (const row of yield* selectByIds(
				ctx,
				familyProjection(bill),
				missingQueryIds,
				ctx.configuration.branchNo
			)) {
				const uuid = yield* uuidOf(row, direction);
				if (!uuid) continue;
				yield* checked(() => indexLiveRow(liveByUuid, direction, row, uuid));
			}
		}
		liveByDirection.set(direction, liveByUuid);
		const absentQueryIds = !ownedMore
			? absent.flatMap((uuid) => {
					const qid = queryIdForOrderUuid(uuid, direction);
					return qid === null ? [] : [qid];
				})
			: [];
		if (absentQueryIds.length > 0)
			for (const row of yield* selectByIds(
				ctx,
				familyProjection(bill),
				absentQueryIds,
				ctx.configuration.branchNo
			))
				lives.push([direction, row]);
	}
	const referencedPartyCodes = [
		...new Set(
			[
				...lives.map(([, row]) => row),
				...[...liveByDirection.values()].flatMap((byUuid) => [...byUuid.values()].flat())
			].flatMap((row) => {
				const raw = row['party_id'];
				if (raw === null || raw === undefined) return [];
				const code = String(raw).trim();
				return code ? [code] : [];
			})
		)
	];
	const partyRows = (yield* Effect.forEach(inChunks(referencedPartyCodes), (codes) =>
		ctx.query.parties({
			name: 'default',
			where: {
				source: { eq: instance },
				external_code: { in: codes }
			},
			limit: codes.length
		})
	)).flatMap(({ rows }) => rows);
	// a customer for an SO, a supplier for a PO
	const counterparty = (direction: Direction, code: string) =>
		partyRows.find(
			(row) =>
				row.external_code === code && row.kind !== (direction === 'sales' ? 'supplier' : 'customer')
		);
	const observedStatusByOrder = new Map<
		Id<'orders'>,
		{ readonly status: 'draft' | 'issued' | 'void'; readonly closed: boolean; readonly fid: string }
	>();
	for (const { bill, owned } of sides) {
		const { direction } = bill;
		const wantedAnchors = anchorBatch
			.filter((entry) => entry.direction === direction)
			.map((entry) => entry.anchor);
		const liveByUuid = liveByDirection.get(direction) ?? new Map<string, SqlRow[]>();
		for (const anchor of wantedAnchors) {
			const matched = liveByUuid.get(anchor.uuid.toLowerCase());
			const order = owned.find((row) => row.id === anchor.order);
			if (!order) continue;
			if (!matched || matched.length === 0) {
				if (order.kingdee?.status === 'draft') {
					const voided = { ...order.kingdee, status: 'void' as const };
					observedStatusByOrder.set(order.id, {
						status: 'void',
						closed: voided.closed,
						fid: voided.fid
					});
					rows.push({
						$id: binding(
							direction,
							ctx.configuration.branchNo,
							order.kingdee.fid,
							order.source_order_key
						),
						source_order_key: order.source_order_key,
						$version: hash([voided, order.owner]),
						kingdee: voided,
						kingdee_action: null
					});
				}
				continue;
			}
			const named = order.kingdee?.reference ?? anchor.uuid;
			if (matched.length > 1 || matched[0] === undefined) {
				issues.push({
					order: named,
					reason: `Multiple live Kingdee ${bill.label}s carry the same owned UUID`
				});
				waiting.push(anchor.uuid);
				continue;
			}
			const read = yield* Effect.result(headerOnly(matched[0], direction));
			if (Result.isFailure(read)) {
				issues.push({
					order: named,
					reason: `Kingdee ${read.failure.column} is incomplete; the order waits`
				});
				waiting.push(anchor.uuid);
				continue;
			}
			const source = read.success;
			observedStatusByOrder.set(order.id, {
				status: source.status,
				closed: source.closed,
				fid: source.fid
			});
			// Kingdee keeps the header: a party or employee changed there moves the order
			const party =
				source.party === order.party?.external_code ? null : counterparty(direction, source.party);
			if (party === undefined) {
				issues.push({
					order: source.reference,
					reason: `Kingdee party ${source.party} is not synchronized`
				});
				waiting.push(source.uuid);
				continue;
			}
			const terms = settlement(source.payment_terms);
			if (terms === undefined) {
				issues.push({
					order: source.reference,
					reason: `Kingdee settlement ${source.payment_terms} is not synchronized`
				});
				waiting.push(source.uuid);
				continue;
			}
			const person = owner(source.employee);
			// Header edits made here stand until Kingdee receives them (on both unaudited and audited open orders)
			const editing = order.write === 'pending' && source.status !== 'void' && !source.closed;
			const { kingdee, currency, ...agreed } = header(
				source,
				terms,
				person !== undefined && (!editing || person === order.owner)
			);
			rows.push({
				$id: binding(direction, ctx.configuration.branchNo, source.fid, order.source_order_key),
				source_order_key: order.source_order_key,
				// the employee binding is ours: one added later still moves the order; what an unsent or refused edit here hides of
				// Kingdee is read again after it
				$version: hash([
					headerVersion(source),
					kingdee.owner_verified,
					person ?? null,
					soldBy(source, person),
					...(order.write === 'pending' || order.write === 'failed' ? [order.revision] : [])
				]),
				kingdee,
				...(editing
					? {}
					: {
							currency,
							...(party ? { party: party.id, party_name: party.name } : {}),
							...(person && person !== order.owner ? { owner: person } : {}),
							owner_name: soldBy(source, person),
							...agreed
						}),
				// a date set here and not yet sent stands
				...(source.delivery_on === null ||
				source.delivery_on === order.estimated_delivery_date ||
				order.write === 'pending'
					? {}
					: { estimated_delivery_date: source.delivery_on }),
				...(order.write === 'pending' ? {} : { party_order_no: source.party_order_no })
			});
		}
	}
	// a live order no order here holds: Kingdee created it. It arrives as a draft, and the read after confirms it.
	const known = new Set(anchors.map((anchor) => anchor.uuid));
	const importable = !ownedMore && target && target.account === window.account ? lives : [];
	// a live row in the bill family of an order here (an amendment that archived the original) is that order's: the
	// orders holding the bill numbers of the rows no order holds by UUID
	const unheld: string[] = [];
	for (const [direction, live] of importable) {
		const uuid = yield* uuidOf(live, direction);
		const reference = live['reference'];
		if (uuid && !known.has(uuid) && typeof reference === 'string' && reference.trim())
			unheld.push(reference.trim());
	}
	const byReference =
		unheld.length > 0
			? yield* readOwned(ctx, instance, directions, {
					or: [...new Set(unheld)].map((reference) => ({ kingdee: { contains: { reference } } }))
				})
			: [];
	for (const order of byReference) known.add(order.uuid);
	const families = new Set(
		[...ownedOrders, ...byReference].flatMap((order) =>
			order.kingdee ? [`${order.direction}:${order.kingdee.reference}`] : []
		)
	);
	for (const [direction, live] of importable) {
		const uuid = yield* uuidOf(live, direction);
		if (
			!uuid ||
			known.has(uuid) ||
			!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid) ||
			// every order arrives, whatever its age or state, but the copy an amendment leaves of one held here
			(!staged.has(uuid) &&
				families.has(`${direction}:${yield* checked(() => text(live, 'reference'))}`))
		)
			continue;
		known.add(uuid);
		// a header Kingdee has not completed (no settlement, say) waits rather than failing the read
		const read = yield* Effect.result(headerOnly(live, direction));
		if (Result.isFailure(read)) {
			issues.push({
				order: uuid,
				reason: `Kingdee ${read.failure.column} is incomplete; import waits`
			});
			waiting.push(uuid);
			continue;
		}
		const source = read.success;
		const party = counterparty(direction, source.party);
		const employee = owner(source.employee);
		const person = employee ?? owner(ctx.configuration.defaultEmployeeId?.trim() || null);
		const terms = settlement(source.payment_terms);
		if (!party || !person || !target || !terms) {
			issues.push({
				order: source.reference,
				reason: !party
					? `Kingdee party ${source.party} is not synchronized`
					: !terms
						? `Kingdee settlement ${source.payment_terms} is not synchronized`
						: Number(source.employee) > 0
							? `Kingdee employee ${source.employee} is in nobody's profile here`
							: 'Kingdee names no salesperson'
			});
			waiting.push(uuid);
			continue;
		}
		const key = staged.get(uuid) ?? importedOrderKey(target.account, target.branch, uuid);
		if (staged.has(uuid)) confirmed = true;
		else newlyStaged.push(uuid);
		rows.push({
			$id: binding(direction, ctx.configuration.branchNo, source.fid, key),
			source_order_key: key,
			$version: hash([
				headerVersion(source),
				person,
				employee !== undefined,
				soldBy(source, employee),
				staged.has(uuid)
			]),
			direction,
			party: party.id,
			party_name: party.name,
			owner: person,
			owner_name: soldBy(source, employee),
			ledger: instance,
			write_target: target,
			tax_inclusive: source.tax_inclusive,
			...header(source, terms, employee !== undefined),
			...(staged.has(uuid)
				? { linked: true }
				: {
						linked: false,
						party_order_no: source.party_order_no,
						trade: { kind: 'domestic' as const },
						...(source.delivery_on === null ? {} : { estimated_delivery_date: source.delivery_on })
					})
		});
	}
	const watchedDraftOrders = [
		...new Set(
			sides.flatMap(({ bill, owned }) =>
				owned.flatMap((order) => {
					const latest = observedStatusByOrder.get(order.id) ?? order.kingdee;
					return latest && latest.status === 'draft' && !latest.closed
						? [`${bill.direction}:${latest.fid}:${latest.fid}`]
						: [];
				})
			)
		)
	].sort();
	const closed = yield* close(
		waiting,
		watchedDraftOrders,
		nextOwnedAfter,
		sourceAttention(issues),
		// more drafts than one read confirms: the read goes on while it gets some done
		confirmed && drafts.rows.length >= STAGED
			? [...newlyStaged, ...[...staged.keys()].slice(0, 1)]
			: newlyStaged,
		retry.filter(
			(uuid) =>
				anchors.some((anchor) => anchor.uuid === uuid) &&
				!anchorBatch.some(({ anchor }) => anchor.uuid === uuid)
		)
	);
	return { rows, ...closed };
});

/** How many orders one page of the delivery batches takes. */
const GROUPS_ORDER_BATCH = 60;
/**
 * Syncs dated delivery/arrival batches (`order_groups`) for confirmed Kingdee orders from their entries' `FDate`.
 * Each distinct `(order, FDate)` upserts 1:1 via `unique(order, estimated_delivery_date)`; a batch left empty on a date
 * Kingdee no longer holds is deleted. An order one of whose batches has yet to take its new date to Kingdee waits for
 * it, and a batch whose new date Kingdee refused goes back to the date its lines have there.
 */
export const readKingdeeOrderGroups = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: OrderSourceContext,
	unchanged: boolean
) {
	const directions = directionsOf(ctx.configuration);
	const window = yield* orderWindow(
		ctx,
		cursor,
		100,
		(initial) => headerUuidWindow(directions, initial),
		{
			skipInitialScan: true
		}
	);
	if (unchanged && window.quiet) return quietOwnedPage(cursor);
	const edited = yield* unsettledGroups(ctx, instance);
	const refused = edited.filter(({ write }) => write === 'failed');
	const { retry, close } = window.with(
		JSON.stringify([window.waits ? [yield* decidedAt(ctx, instance), groupsStand(edited)] : null])
	);
	const moved = yield* Effect.forEach(window.headers, (row) => uuidOf(row));
	const initialSweep = window.initial && window.first;
	const windowFids = yield* checked(() => window.headers.map((row) => exactId(row, 'fid')));
	const page = { after: window.ownedAfter, size: GROUPS_ORDER_BATCH + 1 };
	const named = initialSweep
		? yield* readOwned(ctx, instance, directions, {}, undefined, page)
		: windowFids.length > 0
			? yield* readOwned(ctx, instance, directions, {
					or: [
						...inChunks([...new Set(windowFids)]).map((fids) => ({ kingdee_fid: { in: fids } })),
						{ kingdee: { is_null: true } }
					]
				})
			: [];
	const ungrouped =
		window.first && !initialSweep
			? yield* readOwned(
					ctx,
					instance,
					directions,
					{ groups: { count: { eq: 0 } } },
					undefined,
					page
				)
			: [];
	// batches no line is left in (synced from Kingdee or already pushed to Kingdee), except newly added local
	// unsynced batches waiting for lines: gone once Kingdee holds no line due on their date
	const vacated = new Map<
		Id<'orders'>,
		Pick<Row<'order_groups'>, 'estimated_delivery_date' | 'source_key'>[]
	>();
	if (window.first && !initialSweep)
		yield* ctx.query.order_groups(
			{
				name: 'default',
				omit: ['lines'],
				where: {
					// only an order still open has its lines moved between batches
					order: {
						is: { ledger: { eq: instance }, linked: { eq: true }, active: { eq: true } }
					},
					lines: { none: {} },
					or: [{ created_by: { is_null: true } }, { $sync: { kingdee: { status: { eq: 'ok' } } } }]
				},
				limit: 1000
			},
			function* (batch) {
				for (const { order, ...group } of batch)
					if (order) vacated.set(order.id, [...(vacated.get(order.id) ?? []), group]);
			}
		);
	const outdated =
		window.first && !initialSweep
			? [...new Set([...vacated.keys(), ...refused.map(({ order }) => order)])]
			: [];
	const behind =
		outdated.length > 0
			? yield* readOwned(ctx, instance, directions, {
					or: inChunks(outdated).map((ids) => ({ id: { in: ids } }))
				})
			: [];
	const found = distinctOrders([...named, ...ungrouped, ...behind]);
	const ownedOrders =
		window.first && !initialSweep && retry.length > 0
			? distinctOrders([
					...found,
					...(yield* ownedByUuid(
						ctx,
						instance,
						directions,
						retry.filter((uuid) => !moved.includes(uuid)),
						found
					))
				])
			: found;
	const wanted = new Set([
		...moved.flatMap((uuid) => uuid ?? []),
		...(initialSweep ? ownedOrders.map((order) => order.uuid) : []),
		...ungrouped.map((order) => order.uuid),
		...behind.map((order) => order.uuid),
		...(window.first ? retry : [])
	]);
	const { batch, next: nextOwnedAfter } = nextOwned(
		ownedOrders.filter((order) => wanted.has(order.uuid)),
		window.ownedAfter,
		GROUPS_ORDER_BATCH
	);
	const anchorBatch = batch.map((order) => ({
		direction: order.direction,
		anchor: { order: order.id, uuid: order.uuid }
	}));
	const issues: Waiting[] = [];
	const waiting: string[] = [];
	const rows = [];
	const ownedById = new Map(ownedOrders.map((order) => [order.id, order]));
	const pendingBatchOrders = new Set(
		// a batch whose lines are due in Kingdee on another date than it has here until its own date is sent
		edited.flatMap(({ order, write, entries }) =>
			write === 'pending' && entries.size > 0 ? [order] : []
		)
	);
	for (const { anchor } of anchorBatch)
		if (pendingBatchOrders.has(anchor.order)) waiting.push(anchor.uuid);
	const groupsOf = new Map<
		Id<'orders'>,
		Pick<Row<'order_groups'>, 'id' | 'estimated_delivery_date' | 'source_key'>[]
	>();
	if (anchorBatch.length > 0)
		yield* ctx.query.order_groups(
			{
				name: 'row',
				where: { order: { in: anchorBatch.map(({ anchor }) => anchor.order) } },
				limit: 1000
			},
			function* (batch) {
				for (const group of batch)
					groupsOf.set(group.order, [...(groupsOf.get(group.order) ?? []), group]);
			}
		);
	const sources = (yield* Effect.forEach(directions, (direction) =>
		readSourceOrderFamilies(
			bills[direction],
			anchorBatch.flatMap((entry) =>
				entry.direction === direction && !pendingBatchOrders.has(entry.anchor.order)
					? [entry.anchor]
					: []
			),
			ctx
		).pipe(
			Effect.map(({ orders, broken }) => {
				for (const { order, reference, reason } of broken) {
					issues.push({ order: reference, reason });
					const uuid = ownedById.get(order)?.uuid;
					if (uuid) waiting.push(uuid);
				}
				return orders.map((entry) => ({ direction, ...entry }));
			})
		)
	)).flat();
	for (const { direction, order: ownedId, source } of sources) {
		const owned = ownedById.get(ownedId);
		if (!owned) continue;
		const id = binding(direction, ctx.configuration.branchNo, source.fid, owned.source_order_key);
		const entriesOn = Map.groupBy(source.lines, (entry) => entry.delivery_on ?? source.ordered_on);
		const dates = [...entriesOn.keys()].sort();
		const here = groupsOf.get(owned.id) ?? [];
		const keys = new Set(here.map(groupKey));
		// the batches that go back to a date of Kingdee's: those no line there is due on
		const returning = refused.filter(
			(group) => group.order === owned.id && !dates.includes(group.estimated_delivery_date)
		);
		for (const [i, date] of dates.entries()) {
			const back = here.some((group) => group.estimated_delivery_date === date)
				? -1
				: returning.findIndex(({ entries }) =>
						entriesOn.get(date)?.some(({ entry }) => entries.has(entry))
					);
			const group =
				back === -1
					? here.find((own) => own.estimated_delivery_date === date)
					: returning.splice(back, 1)[0];
			// a new batch is known by its date, unless one that has left that date still is
			let key = group?.source_key ?? date;
			for (let n = 2; !group && keys.has(key); n++) key = `${date}#${n}`;
			keys.add(key);
			// an unchanged date has the version the id map holds: a refused batch needs another to be written
			const undone = refused.find((own) => own.id === group?.id);
			rows.push({
				$id: groupIdentity(id, key),
				$version: hash({
					order: owned.id,
					date,
					sequence: i + 1,
					...(undone ? { refused: undone.revision } : {})
				}),
				order: owned.id,
				sequence: i + 1,
				estimated_delivery_date: date,
				...(group || key === date ? {} : { source_key: key })
			});
		}
		for (const group of vacated.get(owned.id) ?? []) {
			const date = group.estimated_delivery_date;
			if (!dates.includes(date))
				rows.push({
					$id: groupIdentity(id, groupKey(group)),
					// another version than the batch held, so the date can come back
					$version: hash({ order: owned.id, date, gone: true }),
					$deleted: true as const,
					order: owned.id,
					estimated_delivery_date: date
				});
		}
	}
	const closed = yield* close(
		waiting,
		undefined,
		nextOwnedAfter,
		sourceAttention(issues),
		undefined,
		retry.filter(
			(uuid) =>
				ownedOrders.some((order) => order.uuid === uuid) &&
				!anchorBatch.some(({ anchor }) => anchor.uuid === uuid)
		)
	);
	return { rows, ...closed };
});

/** How many orders, and about how many lines, one page of the lines takes. */
const LINES_ORDER_BATCH = 60;
const LINES_ESTIMATE_CAP = 200;
/** What a line holds of Kingdee: a change reads every order's lines once more. `batched`: the batch its entry is due in. */
const LINE_BASIS = 'batched:';

/**
 * The lines of the confirmed orders this ledger receives, read for the Kingdee orders whose header moved: a changed
 * entry updates its line, a new entry adds one, and a line whose entry left the order is deleted. A line not yet sent
 * keeps its local terms. An order with a line no entry is bound to yet, or one a write was refused on, is read without waiting
 * for Kingdee to move.
 */
export const readKingdeeOrderLines = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: OrderSourceContext,
	unchanged: boolean
) {
	const directions = directionsOf(ctx.configuration);
	// Kingdee first: a quiet window, with nothing changed here, asks the workspace nothing
	const window = yield* orderWindow(
		ctx,
		cursor,
		100,
		(initial) => headerUuidWindow(directions, initial),
		{
			skipInitialScan: true,
			localTokenPrefix: LINE_BASIS
		}
	);
	if (unchanged && window.quiet) return quietOwnedPage(cursor);
	const edited = yield* unsettledGroups(ctx, instance);
	const { products: productCount, packagings } = yield* Effect.all(
		{
			products: ctx.query.products({
				name: 'default',
				where: { source: { eq: instance } },
				aggregate: { count: true }
			}),
			packagings: ctx.query.packagings({
				name: 'default',
				where: { source: { eq: instance } },
				limit: 1000
			})
		},
		{ concurrency: 'unbounded' }
	);
	const packagingByCode = new Map(packagings.rows.map((row) => [row.external_code, row.id]));
	// a waiting order waits on an item or its packaging arriving, an approval's decision, or a batch's date being sent
	const { retry, close } = window.with(
		`lines|${LINE_BASIS}${JSON.stringify([
			productCount.count ?? 0,
			packagingByCode.size,
			window.waits ? [yield* decidedAt(ctx, instance), groupsStand(edited)] : null
		])}`
	);
	const moved = yield* Effect.forEach(window.headers, (row) => uuidOf(row));
	// the owned orders this page can name: every one on the initial window; else those the window holds (by FInterID,
	// or not read back yet), and on the first page the unsettled ones and those waiting by UUID
	const initialSweep = window.initial && window.first;
	const windowFids = yield* checked(() => window.headers.map((row) => exactId(row, 'fid')));
	const page = { after: window.ownedAfter, size: LINES_ORDER_BATCH + 1 };
	const named = initialSweep
		? yield* readOwned(ctx, instance, directions, {}, undefined, page)
		: windowFids.length > 0
			? yield* readOwned(ctx, instance, directions, {
					or: [
						...inChunks([...new Set(windowFids)]).map((fids) => ({ kingdee_fid: { in: fids } })),
						{ kingdee: { is_null: true } }
					]
				})
			: [];
	// an order with no line, a line no entry is bound to or outside the batch its entry is due in, one whose own write or
	// batch Kingdee refused, or one still in the currency its order left, is read again
	const behind = new Set(edited.flatMap(({ order, write }) => (write === 'failed' ? [order] : [])));
	if (window.first && !initialSweep) {
		yield* ctx.query.order_lines(
			{
				name: 'default',
				omit: ['product', 'group'],
				where: {
					order: {
						is: {
							ledger: { eq: instance },
							direction: { in: [...directions] },
							archived: { eq: false }
						}
					},
					...whoseWrite(['failed'])
				},
				limit: 1000
			},
			function* (batch) {
				for (const { order } of batch) if (order) behind.add(order.id);
			}
		);
		yield* ctx.query.order_lines(
			{
				name: 'default',
				where: {
					order: {
						is: {
							ledger: { eq: instance },
							direction: { in: [...directions] },
							active: { eq: true }
						}
					}
				},
				limit: 1000,
				omit: ['product', 'group']
			},
			function* (batch) {
				for (const { order, currency } of batch)
					if (order && currency !== order.currency) behind.add(order.id);
			}
		);
	}
	const unsettled =
		window.first && !initialSweep
			? yield* readOwned(
					ctx,
					instance,
					directions,
					{
						or: [
							{ lines: { count: { eq: 0 } } },
							{
								lines: {
									some: {
										or: [
											{ source_entry_id: { is_null: true } },
											{ shipped_quantity: { is_null: true } },
											{ group: { is_null: true } }
										]
									}
								}
							},
							...inChunks([...behind]).map((ids) => ({ id: { in: ids } }))
						]
					},
					undefined,
					page
				)
			: [];
	const found = distinctOrders([...named, ...unsettled]);
	const ownedOrders =
		window.first && !initialSweep && retry.length > 0
			? distinctOrders([
					...found,
					...(yield* ownedByUuid(
						ctx,
						instance,
						directions,
						retry.filter((uuid) => !moved.includes(uuid)),
						found
					))
				])
			: found;
	const wanted = new Set([
		...moved.flatMap((uuid) => uuid ?? []),
		...(initialSweep ? ownedOrders.map((order) => order.uuid) : []),
		...unsettled.map((order) => order.uuid),
		...(window.first ? retry : [])
	]);
	const { batch: due, next } = nextOwned(
		ownedOrders.filter((order) => wanted.has(order.uuid)),
		window.ownedAfter,
		LINES_ORDER_BATCH
	);
	// orders with many lines end the page sooner
	let estimatedLines = 0;
	const fitting = due.findIndex(
		(order, i) =>
			(estimatedLines += Math.max(1, order.line_count ?? 1)) > LINES_ESTIMATE_CAP && i > 0
	);
	const taken = fitting === -1 ? due : due.slice(0, fitting);
	const nextOwnedAfter = fitting === -1 ? next : taken.at(-1)?.source_order_key;
	const anchorBatch = taken.map((order) => ({
		direction: order.direction,
		anchor: { order: order.id, uuid: order.uuid }
	}));
	const issues: Waiting[] = [];
	const waiting: string[] = [];
	const rows = [];
	// the batch's lines, and where each line's own write to Kingdee stands: one still pending keeps its local terms
	const batchIds = anchorBatch.map((entry) => entry.anchor.order);
	const batchLines: Pick<
		Row<'order_lines'>,
		| 'id'
		| 'order'
		| 'group'
		| 'revision'
		| 'line_key'
		| 'source_entry_id'
		| 'product'
		| 'quantity'
		| 'product_code'
		| 'product_name'
		| 'product_spec'
		| 'unit_price'
		| 'discount_pct'
		| 'floor_net'
		| 'floor_on'
	>[] = [];
	const groupByOrderDate = new Map<string, Id<'order_groups'>>();
	const lineStatus = new Map<string, string | undefined>();
	if (batchIds.length > 0) {
		yield* ctx.query.order_groups(
			{
				name: 'row',
				where: { order: { in: batchIds } },
				limit: 1000
			},
			function* (batch) {
				for (const g of batch) {
					groupByOrderDate.set(`${g.order}\0${g.estimated_delivery_date}`, g.id);
				}
			}
		);
		yield* ctx.query.order_lines(
			{
				name: 'row',
				where: { order: { in: batchIds } },
				limit: 1000
			},
			function* (batch) {
				for (const line of batch) {
					batchLines.push(line);
					lineStatus.set(line.id, line.$sync?.kingdee?.status);
				}
			}
		);
	}
	const editedById = new Map(edited.map((group) => [group.id, group]));
	const linesOf = Map.groupBy(batchLines, (line) => line.order);
	const state = (line: { readonly id: string }) => lineStatus.get(line.id);
	const ownedById = new Map(ownedOrders.map((order) => [order.id, order]));
	// Kingdee's families first: their entries name the items to read
	const sources = (yield* Effect.forEach(directions, (direction) =>
		readSourceOrderFamilies(
			bills[direction],
			anchorBatch.flatMap((entry) => (entry.direction === direction ? [entry.anchor] : [])),
			ctx
		).pipe(
			Effect.map(({ orders, broken }) => {
				for (const { order, reference, reason } of broken) {
					issues.push({ order: reference, reason });
					const uuid = ownedById.get(order)?.uuid;
					if (uuid) waiting.push(uuid);
				}
				return orders.map((entry) => ({ direction, ...entry }));
			})
		)
	)).flat();
	const items = [
		...new Set(sources.flatMap(({ source }) => source.lines.map((entry) => entry.item)))
	];
	const productByCode = new Map(
		(yield* Effect.forEach(inChunks(items), (codes) =>
			ctx.query.products({
				name: 'row',
				where: { source: { eq: instance }, external_code: { in: codes } },
				limit: codes.length
			})
		))
			.flatMap(({ rows }) => rows)
			.map((product) => [product.external_code, product] as const)
	);
	// Auto-link Kingdee SEOrderEntry.FEntrySelfS0173 (`purchase_order_no`, 1 or `&`-joined N POs) to mirrored purchasing orders.
	const poRefs = [
		...new Set(
			sources.flatMap(({ direction, source }) =>
				direction === 'sales'
					? source.lines.flatMap((entry) => splitKingdeePurchaseRefs(entry.purchase_order_no))
					: []
			)
		)
	];
	const linkedPoCandidates =
		poRefs.length > 0
			? yield* Effect.gen(function* () {
					const matchedPos = (yield* ctx.query.orders({
						name: 'row',
						where: {
							ledger: { eq: instance },
							direction: { eq: 'purchasing' },
							archived: { eq: false },
							or: poRefs.flatMap((ref) => [
								{ kingdee: { contains: { reference: ref } } },
								{ number: { eq: ref } }
							])
						},
						limit: 500
					})).rows;
					if (matchedPos.length === 0) return [];
					const poIds = matchedPos.map((po) => po.id);
					const poLines = (yield* ctx.query.order_lines({
						name: 'row',
						where: { order: { in: poIds } },
						limit: 2000
					})).rows;
					const linesByPo = Map.groupBy(poLines, (l) => l.order);
					return matchedPos.map((po) => ({
						id: po.id,
						number: po.number,
						kingdee: po.kingdee,
						lines: (linesByPo.get(po.id) ?? []).map((l) => ({ id: l.id, product: l.product }))
					}));
				})
			: [];
	for (const { direction, order: ownedId, reference, source } of sources) {
		const owned = ownedById.get(ownedId);
		if (!owned) continue;
		const order = { ...owned, lines: linesOf.get(owned.id) ?? [] };
		const id = binding(direction, ctx.configuration.branchNo, source.fid, order.source_order_key);
		const unsent = order.lines.filter((line) => state(line) === 'pending');
		// a write Kingdee refused for good is over: its terms return, and a line it never took leaves
		const refused = order.lines.filter((line) => state(line) === 'failed');
		const orphans = refused.filter((line) => !line.source_entry_id);
		// paired as the writer pairs them: a pending line Kingdee took before its reply was lost holds its entry
		const pairs = pairLines(
			order.lines.filter((line) => !orphans.includes(line)),
			source.lines
		);
		const held = new Set(
			[...pairs].flatMap(([entry, line]) => (unsent.includes(line) ? [entry] : []))
		);
		for (const line of orphans)
			rows.push({
				$id: `${id}:refused:${line.id}`,
				$deleted: true as const,
				order: order.id,
				line_key: line.line_key
			});
		for (const entry of source.lines) {
			if (held.has(entry.entry)) continue;
			const line = pairs.get(entry.entry);
			const product = productByCode.get(entry.item);
			const price = kingdeePrice(entry, order.tax_inclusive);
			const changedItem = line !== undefined && line.product_code !== entry.item;
			const productId = changedItem ? product?.id : (line?.product ?? product?.id);
			if (!productId) {
				issues.push({
					order: reference,
					reason: `Kingdee item ${entry.item} is not synchronized`
				});
				waiting.push(source.uuid);
				continue;
			}
			const packaging = entry.packaging === null ? null : packagingByCode.get(entry.packaging);
			if (packaging === undefined) {
				issues.push({
					order: reference,
					reason: `Kingdee packaging ${entry.packaging} is not synchronized`
				});
				waiting.push(source.uuid);
				continue;
			}
			// the local price and discount stand while they give the SO's price
			const kept = line && BigDecimal.equals(price, effective(line));
			const entryDate = entry.delivery_on ?? source.ordered_on;
			// a batch not read yet leaves the line outside any, to be read again once it is; one whose own new date is still
			// to be sent, or was refused and has yet to go back, keeps its lines
			const own = line?.group ? editedById.get(line.group) : undefined;
			const due = groupByOrderDate.get(`${order.id}\0${entryDate}`);
			const matchedGroup = own?.write === 'pending' ? own.id : (due ?? own?.id ?? null);
			if (matchedGroup !== null && matchedGroup !== due) waiting.push(source.uuid);
			const parsedLinks =
				direction === 'sales'
					? parseKingdeePurchaseLinks({
							purchaseOrderNo: entry.purchase_order_no,
							product: productId,
							purchaseOrders: linkedPoCandidates
						})
					: [];
			const firstMatchedLink = parsedLinks.find((link) => link.purchase_order !== null) ?? null;
			const matchedPo = {
				purchase_order: firstMatchedLink?.purchase_order ?? null,
				purchase_order_line: firstMatchedLink?.purchase_order_line ?? null
			};
			// the line's own transform prices it; a sync page names every field it writes
			rows.push({
				$id: `${id}:${entry.entry}`,
				// an unchanged entry has the version the id map holds: a refused line needs another to be written
				$version:
					line && refused.includes(line)
						? hash({
								...entry,
								group: matchedGroup,
								purchase_order: matchedPo.purchase_order,
								purchase_order_line: matchedPo.purchase_order_line,
								refused: line.revision
							})
						: hash([
								lineVersion(entry, order.currency),
								matchedGroup,
								matchedPo.purchase_order,
								matchedPo.purchase_order_line
							]),
				order: order.id,
				group: matchedGroup,
				line_key: line?.line_key ?? `kingdee:${entry.entry}`,
				product: productId,
				source_entry_id: entry.entry,
				quantity: fitScale(entry.quantity, 3),
				shipped_quantity: fitScale(entry.shipped_quantity, 3),
				line_closed: entry.line_closed,
				unit_price: kept ? line.unit_price : fitScale(price, 4),
				discount_pct: kept ? line.discount_pct : '0',
				tax_rate: fitScale(entry.tax_rate, 2),
				packaging,
				...(matchedPo.purchase_order !== null
					? {
							purchase_order: matchedPo.purchase_order,
							purchase_order_line: matchedPo.purchase_order_line
						}
					: {}),
				purchase_order_no: entry.purchase_order_no,
				product_code: entry.item,
				product_name:
					(changedItem ? product?.name : line?.product_name) ?? product?.name ?? entry.item,
				product_spec: changedItem
					? (product?.spec ?? null)
					: line
						? line.product_spec
						: (product?.spec ?? null),
				unit: entry.unit,
				currency: order.currency,
				net: fitScale(entry.net, 2),
				tax: fitScale(entry.tax, 2),
				total: fitScale(entry.total, 2),
				floor_net: changedItem ? null : (line?.floor_net ?? null),
				floor_on: changedItem ? null : (line?.floor_on ?? null)
			});
		}
		for (const line of order.lines)
			if (
				line.source_entry_id &&
				!unsent.includes(line) &&
				!source.lines.some((entry) => entry.entry === line.source_entry_id)
			)
				rows.push({
					$id: `${id}:${line.source_entry_id}`,
					$deleted: true as const,
					order: order.id,
					line_key: line.line_key
				});
	}
	const closed = yield* close(
		waiting,
		undefined,
		nextOwnedAfter,
		sourceAttention(issues),
		undefined,
		retry.filter(
			(uuid) =>
				ownedOrders.some((order) => order.uuid === uuid) &&
				!anchorBatch.some(({ anchor }) => anchor.uuid === uuid)
		)
	);
	return { rows, ...closed };
});

/** One order waits on Kingdee or its next read: sent again, while the rest of its batch goes. */
class OrderWaits extends Schema.TaggedError<OrderWaits>()('OrderWaits', {
	message: Schema.String
}) {}
const defer = (message: string) => new OrderWaits({ message });
// Keep the diagnostic in the outbox. Only workspace-authored causes supply a translated receipt.
class OrderRefusal extends Schema.TaggedError<OrderRefusal>()('OrderRefusal', {
	message: Schema.String,
	key: Schema.Literals([
		'sync.refusal.settlement',
		'sync.refusal.missing_so',
		'sync.refusal.missing_po',
		'sync.refusal.closed_so',
		'sync.refusal.closed_po',
		'sync.refusal.readonly',
		'sync.refusal.branch',
		'sync.refusal.import_so',
		'sync.refusal.import_po',
		'sync.refusal.owner_incomplete'
	])
}) {}
const refuse = (message: string) => new FacilityFailure({ kind: 'invalid', message });
/**
 * A write batch's orders, read once with their lines, party and settlement method, and their owners' Kingdee bindings;
 * the PO schema is probed at most once. `send` sends one confirmed order to its Kingdee SO or PO: creates it, or changes
 * its header and lines where they differ. An audited SO is amended into a new version, its header untouched; a PO
 * changes only while it is unaudited, as in Kingdee. The packaging and order
 * numbers people note on an order change at any time, with no version. `changed` names what changed of the order itself:
 * only those of its party, owner, date and terms are sent, the rest staying as Kingdee holds them, and its trade gives
 * every line outside a delivery batch the order's own delivery date. The lines and batch dates still to be sent go with
 * whichever of the order, a batch or a line is written first, so one save makes one Kingdee version and the writes after
 * it find Kingdee the same. A line its approvers hold stays here until they decide. It answers the identity and its
 * entries as Kingdee now holds them, `failed` for an order Kingdee refused or that waits, or `null` for one this sync
 * does not send.
 */
export const orderWriter = Effect.fnUntraced(function* (
	ids: readonly Id<'orders'>[],
	ctx: OrderSourceContext,
	/** The Kingdee entries of the lines deleted here, by order. */
	removed: ReadonlyMap<Id<'orders'>, ReadonlySet<string>> = new Map(),
	/** What changed of each line written here, by line. */
	edits: ReadonlyMap<string, readonly string[]> = new Map()
) {
	const notes: readonly string[] = ['packaging', 'purchase_order_no'];
	const noted = (line: string) => edits.get(line)?.some((field) => notes.includes(field)) === true;
	const onlyNoted = (line: string) =>
		noted(line) && edits.get(line)?.every((field) => notes.includes(field)) === true;
	const regrouped = (line: string) => edits.get(line)?.includes('group') === true;
	// a line carries where its own write stands, which only a root read answers
	const batch = yield* Effect.forEach(inChunks([...new Set(ids)]), (chunk) =>
		Effect.all(
			{
				orders: ctx.query.orders({
					name: 'kingdee',
					omit: ['groups', 'lines'],
					where: { id: { in: chunk } },
					limit: chunk.length
				}),
				order_groups: ctx.query.order_groups({
					name: 'row',
					where: { order: { in: chunk } },
					limit: 10_000
				}),
				order_lines: ctx.query.order_lines({
					name: 'row',
					where: { order: { in: chunk } },
					limit: 10_000
				})
			},
			{ concurrency: 'unbounded' }
		)
	);
	const orders = new Map(
		batch.flatMap((page) => page.orders.rows).map((order) => [order.id, order] as const)
	);
	const groupById = new Map(
		batch.flatMap((page) => page.order_groups.rows).map((group) => [group.id, group] as const)
	);
	const linesOf = Map.groupBy(
		batch.flatMap((page) => page.order_lines.rows),
		(line) => line.order
	);
	const profileUserIds = [
		...new Set(
			[...orders.values()].flatMap((order) =>
				order.logistics_handler ? [order.owner, order.logistics_handler] : [order.owner]
			)
		)
	];
	const profiles = new Map(
		(yield* Effect.forEach(inChunks(profileUserIds), (chunk) =>
			ctx.query.user_profiles({
				name: 'row',
				where: { user_id: { in: chunk } },
				limit: chunk.length
			})
		))
			.flatMap(({ rows }) => rows)
			.map((profile) => [profile.user_id, profile] as const)
	);
	const push = Effect.fnUntraced(function* (
		id: Id<'orders'>,
		instance: InstanceId<'kingdee'>,
		changed: readonly string[]
	) {
		const order = orders.get(id);
		if (
			!order ||
			// a PO is sent once the ledger's purchase documents are verified; until then it stays local
			!directionsOf(ctx.configuration).includes(order.direction) ||
			!order.linked ||
			order.ledger !== instance ||
			!order.write_target ||
			!order.source_order_key ||
			!order.party ||
			!order.payment_terms
		)
			return null;
		const ownerProfile = profiles.get(order.owner);
		// 制单 (FBillerID) is who has the logistics: an order naming nobody is made by its owner, or the connection's maker
		const logisticsBillerId = order.logistics_handler
			? profiles.get(order.logistics_handler)?.kingdee_biller_id
			: undefined;
		const resolvedBillerId = logisticsBillerId ?? ownerProfile?.kingdee_biller_id;
		const ownerBinding =
			ownerProfile?.kingdee_employee_id && ownerProfile.kingdee_department_id
				? {
						employeeId: ownerProfile.kingdee_employee_id,
						departmentId: ownerProfile.kingdee_department_id,
						...(resolvedBillerId ? { billerId: resolvedBillerId } : {})
					}
				: undefined;
		const { direction } = order;
		const key = order.source_order_key;
		const identity = importedOrderIdentity(key);
		if (
			identity &&
			(identity.account !== order.write_target.account ||
				identity.branch !== encodeURIComponent(order.write_target.branch))
		)
			return yield* new OrderRefusal({
				key: direction === 'sales' ? 'sync.refusal.import_so' : 'sync.refusal.import_po',
				message: `The imported ${bills[direction].label} belongs to another account or branch.`
			});
		const uuid = yield* sourceOrderUuid(order.id, key);
		const observe = () =>
			Effect.gen(function* () {
				const {
					orders: [held],
					broken: [fault]
				} = yield* readSourceOrderFamilies(bills[direction], [{ order: order.id, uuid }], ctx);
				return fault ? yield* new SourceRowInvalid(fault) : (held?.source ?? null);
			});
		const sourceRefused = (cause: SourceRowInvalid) =>
			Effect.fail(
				cause.column === 'settlementRules'
					? new OrderRefusal({
							key: 'sync.refusal.settlement',
							message: cause.reason
						})
					: refuse(cause.reason)
			);
		const ordered = linesOf.get(order.id) ?? [];
		if (!order.kingdee && (order.$approval || ordered.some((line) => line.$approval)))
			return yield* defer('Waiting for the order to be approved.');
		const status = (line: (typeof ordered)[number]) => line.$sync?.kingdee?.status;
		// a new line Kingdee refused for good is over, and one its approvers hold has yet to begin: neither pairs
		const lines = ordered
			.filter((line) => line.source_entry_id || (status(line) !== 'failed' && !line.$approval))
			.sort((a, b) => a.id.localeCompare(b.id));
		/** A line edited or added here, approved and not yet taken by Kingdee; every other line is Kingdee's. */
		const unsent = (line: (typeof lines)[number]) =>
			!line.$approval &&
			(!line.source_entry_id || (status(line) === 'pending' && !onlyNoted(line.id)));
		const due = order.estimated_delivery_date ?? undefined;
		const headerDateChanged = changed.includes('estimated_delivery_date') || !order.kingdee;
		// the lines keep the dates Kingdee holds unless the order's own date or their batch date changes here
		const delivery = headerDateChanged ? due : undefined;
		/** The delivery date set here for a line, for Kingdee to take; `undefined` leaves the one Kingdee holds. */
		const dateSetHere = (line: (typeof lines)[number]) => {
			if (line.$approval) return undefined;
			const group = line.group ? groupById.get(line.group) : undefined;
			if (group === undefined) return delivery;
			return !line.source_entry_id ||
				regrouped(line.id) ||
				group.$sync?.kingdee?.status === 'pending'
				? group.estimated_delivery_date
				: undefined;
		};
		const own = { party: order.party.external_code, terms: order.payment_terms.code };
		/** The order's header as it should stand: what changed here, over what Kingdee holds. */
		const headerOf = (before: KingdeeOrder | null) => {
			const ours = (field: string) => before === null || changed.includes(field);
			return {
				party: before && !ours('party') ? before.party : own.party,
				terms: before && !ours('payment_terms') ? before.payment_terms : own.terms,
				ordered_on: before && !ours('ordered_on') ? before.ordered_on : order.ordered_on,
				currency: before && !ours('currency') ? before.currency : order.currency,
				// Kingdee's own salesperson stands until the owner changes here; it may hold none (0)
				owner:
					before && !ours('owner') && Number(before.employee) > 0 && Number(before.department) > 0
						? {
								...ownerBinding,
								employeeId: String(before.employee),
								departmentId: String(before.department)
							}
						: ownerBinding
			};
		};
		const writeTarget = order.write_target;
		const ownLine = (
			line: (typeof lines)[number],
			entry?: KingdeeLine
		): OrderPayload['lines'][number] => {
			const lineDue = dateSetHere(line) ?? entry?.delivery_on ?? due;
			return {
				id: line.id,
				...(entry ? { source_entry_id: entry.entry } : {}),
				product_code: line.product_code,
				unit: line.unit,
				quantity: line.quantity,
				unit_price: line.unit_price,
				discount_pct: line.discount_pct,
				tax_rate: line.tax_rate,
				net: line.net,
				tax: line.tax,
				total: line.total,
				...(lineDue ? { delivery_on: lineDue } : {})
			};
		};
		/** A line as Kingdee holds it. */
		const heldLine = (entry: KingdeeLine, id: string): OrderPayload['lines'][number] => ({
			id,
			source_entry_id: entry.entry,
			product_code: entry.item,
			unit: entry.unit,
			quantity: entry.quantity,
			unit_price: order.tax_inclusive ? entry.inclusive : entry.exclusive,
			discount_pct: '0',
			tax_rate: entry.tax_rate,
			net: entry.net,
			tax: entry.tax,
			total: entry.total,
			held: { exclusive: entry.exclusive, inclusive: entry.inclusive },
			...(entry.delivery_on ? { delivery_on: entry.delivery_on } : {})
		});
		/**
		 * The whole order to send: Kingdee's as just read, with the lines edited, added and deleted here over it, and the
		 * delivery dates set here. An edit in Kingdee no read has brought in yet stands.
		 */
		const buildPayload = (
			before: KingdeeOrder | null,
			pairs: ReadonlyMap<string, (typeof lines)[number]>
		): OrderPayload => {
			const paired = new Set([...pairs.values()]);
			const gone = removed.get(order.id);
			const header = headerOf(before);
			return {
				order_id: order.id,
				key,
				reference: before?.reference ?? order.number,
				direction,
				...(header.owner ? { owner_binding: header.owner } : {}),
				ordered_on: header.ordered_on,
				currency: header.currency,
				tax_inclusive: order.tax_inclusive,
				party_code: header.party,
				payment_terms: header.terms,
				...(delivery ? { delivery_on: delivery } : {}),
				party_order_no: order.party_order_no,
				write_target: writeTarget,
				lines: [
					...(before?.lines ?? []).flatMap((entry) => {
						if (gone?.has(entry.entry)) return [];
						const line = pairs.get(entry.entry);
						if (line && unsent(line) && !sameLine(line, entry, order.tax_inclusive))
							return [ownLine(line, entry)];
						const dated = line ? dateSetHere(line) : undefined;
						return [
							{
								...heldLine(entry, line?.id ?? `kingdee:${entry.entry}`),
								...(dated === undefined ? {} : { delivery_on: dated })
							}
						];
					}),
					...lines
						.filter((line) => !paired.has(line) && (before === null || unsent(line)))
						.map((line) => ownLine(line))
				]
			};
		};
		const bound = (so: KingdeeOrder) => {
			const written = pairLines(lines, so.lines);
			return {
				$id: binding(direction, ctx.configuration.branchNo, so.fid, key),
				fid: so.fid,
				lines: so.lines.map((entry) => ({
					line: written.get(entry.entry)?.id,
					entry: entry.entry,
					due: entry.delivery_on ?? so.ordered_on
				}))
			};
		};
		const committed = (fid: string, payload: OrderPayload) => ({
			$id: binding(direction, ctx.configuration.branchNo, fid, key),
			fid,
			lines: sourceEntryIds(payload).map((entry, i) => ({
				line: entry.local_line_id,
				entry: entry.entry_id,
				due: payload.lines[i]?.delivery_on ?? payload.delivery_on ?? payload.ordered_on
			}))
		});
		/** Writes in place what is no contract term: packaging and numbers that changed here, and who has the logistics. */
		const annotated = Effect.fnUntraced(function* (
			sent: ReturnType<typeof committed> | ReturnType<typeof bound>,
			fid: string,
			before: KingdeeOrder | null
		) {
			const own = sent.lines.flatMap(({ line: id, entry }) => {
				const line = lines.find((candidate) => candidate.id === id);
				return line && !line.$approval && (!line.source_entry_id || noted(line.id))
					? [{ line, entry }]
					: [];
			});
			const named = [...new Set(own.flatMap(({ line }) => line.packaging ?? []))];
			const packagings =
				named.length === 0
					? []
					: (yield* ctx.query.packagings({
							name: 'default',
							where: { id: { in: named } },
							limit: named.length
						})).rows;
			const notes = own
				.map(({ line, entry }) => {
					return {
						entry,
						packaging: packagings.find((row) => row.id === line.packaging)?.external_code ?? null,
						purchase_order_no: direction === 'sales' ? line.purchase_order_no : null
					};
				})
				.filter((note) => {
					const held = before?.lines.find((line) => line.entry === note.entry);
					return (
						note.packaging !== (held?.packaging ?? null) ||
						note.purchase_order_no !== (held?.purchase_order_no ?? null)
					);
				});
			const renumbered =
				before !== null &&
				changed.includes('party_order_no') &&
				order.party_order_no !== before.party_order_no;
			// a void or closed order keeps the 制单 it has
			const biller =
				changed.includes('logistics_handler') && before?.status !== 'void' && !before?.closed
					? (logisticsBillerId ?? undefined)
					: undefined;
			if (notes.length === 0 && !renumbered && biller === undefined) return sent;
			if (before && (before.status === 'void' || before.closed))
				return yield* new OrderRefusal({
					key: direction === 'sales' ? 'sync.refusal.closed_so' : 'sync.refusal.closed_po',
					message: `The Kingdee ${bills[direction].label} is void or closed.`
				});
			const target = kingdeeWriteTarget(ctx.configuration);
			if (target === null)
				return yield* new OrderRefusal({
					key: 'sync.refusal.readonly',
					message: 'Kingdee is read-only here: order writes are switched off.'
				});
			if (target.account !== writeTarget.account || target.branch !== writeTarget.branch)
				return yield* new OrderRefusal({
					key: 'sync.refusal.branch',
					message: 'The order belongs to another Kingdee account or branch.'
				});
			yield* writeOrderNotes(ctx, direction, writeTarget, fid, {
				lines: notes,
				...(renumbered ? { party_order_no: order.party_order_no } : {}),
				...(biller === undefined ? {} : { biller })
			}).pipe(
				Effect.catchTag('SourceRowInvalid', sourceRefused),
				Effect.catchTag('SourceOrderConflict', conflictToFacility)
			);
			return sent;
		});
		const conflictToFacility = (cause: SourceOrderConflict) =>
			Effect.fail(cause.reason === 'moved' ? defer(cause.message) : refuse(cause.message));
		// Guarded Void/Close transition requested on `orders.kingdee_action`, pushed through `orders/+kingdee.sync.ts`.
		if (order.kingdee_action && order.kingdee) {
			if (order.kingdee.status === 'void' || order.kingdee.closed) {
				return {
					$id: binding(direction, ctx.configuration.branchNo, order.kingdee.fid, key),
					fid: order.kingdee.fid,
					lines: []
				};
			}
			const target = kingdeeWriteTarget(ctx.configuration);
			if (target === null)
				return yield* new OrderRefusal({
					key: 'sync.refusal.readonly',
					message: 'Kingdee is read-only here: order writes are switched off.'
				});
			if (target.account !== writeTarget.account || target.branch !== writeTarget.branch)
				return yield* new OrderRefusal({
					key: 'sync.refusal.branch',
					message: 'The order belongs to another Kingdee account or branch.'
				});
			const transition = yield* kingdeeStatusTransition(
				{
					order_id: order.id,
					key,
					direction,
					fid: order.kingdee.fid,
					action: order.kingdee_action,
					check_date: ctx.today,
					biller_override: ownerProfile?.kingdee_biller_id ?? null,
					write_target: writeTarget
				},
				ctx.configuration
			).pipe(Effect.catchTag('SourceRowInvalid', sourceRefused));
			yield* transitionKingdeeOrderStatus(transition, ctx);
			return {
				$id: binding(direction, ctx.configuration.branchNo, order.kingdee.fid, key),
				fid: order.kingdee.fid,
				lines: []
			};
		}
		// Brand-new unlinked orders go straight to submitOrder (its SERIALIZABLE FUUID check is idempotent);
		// fall back to observe() only if a prior crash left a divergent Kingdee row.
		if (!order.kingdee && !identity) {
			const freshPayload = buildPayload(null, new Map());
			const direct = yield* submitOrder(freshPayload, ctx).pipe(
				Effect.catchTag('SourceRowInvalid', sourceRefused),
				Effect.catchTag('SourceOrderConflict', () => Effect.succeed(null))
			);
			if (direct !== null) return yield* annotated(committed(direct, freshPayload), direct, null);
		}
		const before = yield* observe();
		const pairs = before
			? pairLines(lines, before.lines)
			: new Map<string, (typeof lines)[number]>();
		const payload = buildPayload(before, pairs);
		if (!before && (identity || order.kingdee))
			return yield* new OrderRefusal({
				key: direction === 'sales' ? 'sync.refusal.missing_so' : 'sync.refusal.missing_po',
				message: `The Kingdee ${bills[direction].label} is missing; it will not be recreated.`
			});
		if (!before) {
			const fid = yield* submitOrder(payload, ctx).pipe(
				Effect.catchTag('SourceRowInvalid', sourceRefused),
				Effect.catchTag('SourceOrderConflict', conflictToFacility)
			);
			return yield* annotated(committed(fid, payload), fid, null);
		}
		const wanted = headerOf(before);
		const termsDiffer =
			before.party !== wanted.party ||
			before.payment_terms !== wanted.terms ||
			before.ordered_on !== wanted.ordered_on ||
			before.currency !== wanted.currency;
		const headerDiffers =
			termsDiffer ||
			(changed.includes('owner') &&
				wanted.owner !== undefined &&
				(before.employee !== wanted.owner.employeeId ||
					before.department !== wanted.owner.departmentId));
		if (!changed.includes('currency') && before.currency !== order.currency)
			return yield* defer(
				`Waiting for the next read of the Kingdee ${bills[direction].label} header.`
			);
		const dueOnEntry = new Map(before.lines.map((entry) => [entry.entry, entry.delivery_on]));
		const sameLines =
			payload.lines.length === before.lines.length &&
			payload.lines.every(
				(line) =>
					line.held &&
					(line.delivery_on ?? null) === (dueOnEntry.get(line.source_entry_id ?? '') ?? null)
			);
		const same = !headerDiffers && sameLines;
		// nothing to send: what was just read is what Kingdee holds
		if (same) return yield* annotated(bound(before), before.fid, before);
		if (before.status === 'void' || before.closed)
			return yield* new OrderRefusal({
				key: direction === 'sales' ? 'sync.refusal.closed_so' : 'sync.refusal.closed_po',
				message: `The Kingdee ${bills[direction].label} is void or closed.`
			});
		// Never fill a missing source employee or department from the routing owner's profile.
		if (
			!changed.includes('owner') &&
			!(Number(before.employee) > 0 && Number(before.department) > 0)
		)
			return yield* new OrderRefusal({
				key: 'sync.refusal.owner_incomplete',
				message: 'Check the employee and department on the Kingdee order before editing it.'
			});
		const amended: OrderPayload = {
			...payload,
			previous: {
				audited: before.status === 'issued',
				source_id: before.fid,
				source_uuid: before.uuid,
				source_version: before.version,
				source_currency: before.currency,
				source_exchange_rate: before.exchange_rate,
				lines: before.lines.map(({ detail: _, ...entry }) => entry)
			}
		};
		const fid = yield* submitOrder(amended, ctx).pipe(
			Effect.catchTag('SourceRowInvalid', sourceRefused),
			Effect.catchTag('SourceOrderConflict', conflictToFacility)
		);
		return yield* annotated(committed(fid, amended), fid, before);
	});
	/**
	 * A line the import created with its Kingdee entry holds what Kingdee holds: its identity is the order's Kingdee order
	 * and that entry, with no read of Kingdee. Any other line answers `null` and is sent.
	 */
	const importedLineId = (line: Pick<Row<'order_lines'>, 'order' | 'source_entry_id'>) => {
		if (!line.source_entry_id) return null;
		const order = orders.get(line.order);
		return order?.source_order_key && order.kingdee && importedOrderIdentity(order.source_order_key)
			? `${binding(order.direction, ctx.configuration.branchNo, order.kingdee.fid, order.source_order_key)}:${line.source_entry_id}`
			: null;
	};
	/**
	 * What a batch's own write answers once its order was `sent`: taken only when Kingdee holds its date on every line of
	 * it there, and `null` where Kingdee holds none of them.
	 */
	const groupAck = (
		group: Pick<Row<'order_groups'>, 'id' | 'order' | 'source_key' | 'estimated_delivery_date'>,
		sent: {
			readonly $id: string;
			readonly lines: readonly { readonly line: string | undefined; readonly due: string }[];
		}
	) => {
		const lines = (linesOf.get(group.order) ?? []).filter((line) => line.group === group.id);
		const held = sent.lines.filter((entry) => lines.some(({ id }) => id === entry.line));
		if (held.length === 0) return null;
		// the date it has now: a later edit of it goes with this one
		const date = groupById.get(group.id)?.estimated_delivery_date;
		return held.every(({ due }) => due === date)
			? { $id: groupIdentity(sent.$id, groupKey(group)) }
			: {
					failed: {
						kind: 'upstream' as const,
						message: 'Waiting for a line of the batch to be approved.'
					}
				};
	};
	/** `push`, with what stops this order alone as its answer: what stops every order (the link) still fails the write. */
	const send = (
		id: Id<'orders'>,
		instance: InstanceId<'kingdee'>,
		changed: readonly string[] = []
	) => {
		// the person whose change it was reads this: it says which order
		const named = orders.get(id)?.number;
		const stopped = (kind: 'invalid' | 'upstream', message: string, key?: OrderRefusal['key']) =>
			Effect.succeed({
				failed: {
					kind,
					message: named === undefined ? message : `${named}: ${message}`,
					...(key && named ? { i18n: msg(key, { record: named }) } : {})
				}
			} as const);
		return push(id, instance, changed).pipe(
			Effect.catchTags({
				OrderWaits: ({ message }) => stopped('upstream', message),
				OrderRefusal: ({ message, key }) => stopped('invalid', message, key),
				SourceRowInvalid: ({ message }) => stopped('invalid', message),
				FacilityFailure: (failure) =>
					failure.kind === 'invalid' ? stopped('invalid', failure.message) : Effect.fail(failure)
			})
		);
	};
	return { send, importedLineId, groupAck };
});
