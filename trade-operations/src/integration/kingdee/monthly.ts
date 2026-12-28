// Reads a Kingdee book a month at a time. One checkpoint says what every month adds up to; only a month that adds up to
// something else than when it was last read is read again, whole, the newest first.
import { Effect, Option, Schema } from 'effect';
import { PlainDate, type InstanceId, type Json, type SyncCtx } from '@norbital-ai/fuselage';
import type { Direction } from './bills.js';
import { inChunks } from './order-source.js';

const Cursor = Schema.Struct({
	protocol: Schema.String,
	account: Schema.String,
	scope: Schema.String,
	/** What each month read added up to then. */
	months: Schema.Record(Schema.String, Schema.String),
	/** The last month this pass tried. */
	after: Schema.NullOr(Schema.String)
});
/** What a month of a book adds up to, and how many rows that is. Its key begins with the month. */
type Month = { readonly n: number; readonly digest: string };

export const readMonths = Effect.fnUntraced(function* <
	Row extends { readonly $id: string },
	Gone extends { readonly $id: string },
	E,
	R
>(input: {
	readonly cursor: Json | null;
	readonly protocol: string;
	readonly account: string;
	/** Another version of the read begins it again. */
	readonly scope: string;
	readonly now: ReadonlyMap<string, Month>;
	/** About as many rows as one page reads: whole months of them. */
	readonly page: number;
	readonly read: (months: readonly string[]) => Effect.Effect<
		{
			/** The codes of these months' rows held here. */
			readonly held: readonly string[];
			/** What Kingdee has now. What names something not here yet is not `whole`, and without it may have no row. */
			readonly found: readonly {
				readonly month: string;
				readonly whole: boolean;
				readonly row: Row | null;
			}[];
		},
		E,
		R
	>;
	/** What is told of a row held here that Kingdee has no longer. */
	readonly gone: (code: string) => Gone;
	readonly waits: (months: readonly string[]) => string;
}) {
	const { protocol, account, scope, now } = input;
	const held = Option.getOrNull(Schema.decodeUnknownOption(Cursor)(input.cursor));
	const prior =
		held?.protocol === protocol && held.account === account && held.scope === scope ? held : null;
	const moved = [...new Set([...now.keys(), ...Object.keys(prior?.months ?? {})])]
		.filter((key) => prior?.months[key] !== now.get(key)?.digest)
		.sort()
		.reverse()
		.filter((key) => prior?.after == null || key < prior.after);
	const page: string[] = [];
	let size = 0;
	for (const key of moved) {
		const n = now.get(key)?.n ?? 0;
		if (page.length > 0 && size + n > input.page) break;
		page.push(key);
		size += n;
	}
	const left = (months: Readonly<Record<string, string>>, after: string | null) => ({
		protocol,
		account,
		scope,
		months,
		after
	});
	if (page.length === 0)
		return {
			rows: [],
			cursor: prior && prior.after === null ? input.cursor : left(prior?.months ?? {}, null),
			more: false
		};
	const answer = yield* input.read(page);
	const waiting = new Set(answer.found.flatMap(({ month, whole }) => (whole ? [] : [month])));
	const months = Object.fromEntries([
		...Object.entries(prior?.months ?? {}).filter(([key]) => !page.includes(key)),
		...page.flatMap((key) => {
			const digest = now.get(key)?.digest;
			return digest === undefined || waiting.has(key) ? [] : [[key, digest] as const];
		})
	]);
	const rows = answer.found.flatMap(({ row }) => row ?? []);
	const present = new Set(rows.map(({ $id }) => $id));
	const more = moved.length > page.length;
	// once the pass is over, whatever month is not as Kingdee has it waits: one of any page
	const behind = more
		? []
		: [...now].flatMap(([key, { digest }]) => (months[key] === digest ? [] : [key]));
	return {
		rows: [
			...rows,
			...answer.held.flatMap((code) => (present.has(code) ? [] : [input.gone(code)]))
		],
		cursor: left(months, more ? (page.at(-1) ?? null) : null),
		more,
		...(behind.length > 0
			? {
					health: {
						state: 'attention' as const,
						code: 'monthsWaiting',
						message: input.waits(behind.sort().reverse().slice(0, 3))
					}
				}
			: {})
	};
});

/** A row Kingdee has no longer goes. */
export const deleted = (code: string) => ({
	$id: code,
	external_code: code,
	$deleted: true as const
});
/** Months as a list SQL compares with. */
export const monthsIn = (months: readonly string[]) =>
	months.map((month) => `'${month.replaceAll("'", '')}'`).join(',');

type Reader = Pick<SyncCtx<'kingdee'>, 'query'>;
export type OrderFloors = {
	readonly min: (direction: Direction) => number | undefined;
	readonly before: (direction: Direction, fid: string) => boolean;
};
export const noOrderFloors: OrderFloors = {
	min: () => undefined,
	before: () => false
};
const parseFid = (value: string | null | undefined): number | undefined => {
	if (!value || !/^[1-9]\d*$/.test(value)) return undefined;
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) ? parsed : undefined;
};
const RECENT_DAYS = 7;
const RECENT_FIDS = 20;
/**
 * Synced Kingdee `FInterID` bounds per direction on this ledger.
 * - `min`: the lowest synced `FInterID` (for filtering pre-cutover history in SQL).
 * - `before`: true for any `FInterID` that will never arrive in `orders` — either below `min`
 *   (predates a cutover workspace) or strictly below the recent tail of synced orders (older than
 *   `RECENT_DAYS` before the newest `FInterID`'s order date and at least `RECENT_FIDS` below it,
 *   e.g. a backdated pre-cutover order, deleted order, archived amendment copy, or another branch).
 */
export const orderFloors = Effect.fnUntraced(function* (
	ctx: Reader,
	instance: InstanceId<'kingdee'>,
	directions: readonly Direction[]
) {
	const readDirection = (direction: Direction, order: 'asc' | 'desc') =>
		directions.includes(direction)
			? ctx.query.orders({
					name: 'row',
					where: {
						ledger: { eq: instance },
						direction: { eq: direction },
						kingdee_fid: { is_null: false }
					},
					order_by: { ordered_on: order },
					limit: 200
				})
			: Effect.succeed({ rows: [] as const });
	const { salesAsc, salesDesc, purchasingAsc, purchasingDesc } = yield* Effect.all(
		{
			salesAsc: readDirection('sales', 'asc'),
			salesDesc: readDirection('sales', 'desc'),
			purchasingAsc: readDirection('purchasing', 'asc'),
			purchasingDesc: readDirection('purchasing', 'desc')
		},
		{ concurrency: 'unbounded' }
	);
	const mins = new Map<Direction, number>();
	const settled = new Map<Direction, number>();
	for (const [direction, asc, desc] of [
		['sales', salesAsc.rows, salesDesc.rows],
		['purchasing', purchasingAsc.rows, purchasingDesc.rows]
	] as const) {
		let lowest: number | undefined;
		for (const row of asc) {
			const fid = parseFid(row.kingdee_fid);
			if (fid !== undefined && (lowest === undefined || fid < lowest)) lowest = fid;
		}
		let highest: { readonly fid: number; readonly ordered_on: PlainDate } | undefined;
		for (const row of desc) {
			const fid = parseFid(row.kingdee_fid);
			if (fid !== undefined && (lowest === undefined || fid < lowest)) lowest = fid;
			if (fid !== undefined && (highest === undefined || fid > highest.fid))
				highest = { fid, ordered_on: row.ordered_on };
		}
		if (lowest === undefined) continue;
		mins.set(direction, lowest);
		if (!highest) {
			settled.set(direction, lowest);
			continue;
		}
		const recentCutoff = PlainDate.addDays(highest.ordered_on, -RECENT_DAYS);
		let recentMin: number | undefined;
		for (const row of desc) {
			if (row.ordered_on < recentCutoff) continue;
			const fid = parseFid(row.kingdee_fid);
			if (fid !== undefined && (recentMin === undefined || fid < recentMin)) recentMin = fid;
		}
		const tail = Math.min(recentMin ?? highest.fid, highest.fid - RECENT_FIDS);
		settled.set(direction, Math.max(lowest, tail));
	}
	return {
		min: (direction: Direction) => mins.get(direction),
		before: (direction: Direction, fid: string) => {
			const floor = settled.get(direction);
			const parsed = parseFid(fid);
			return floor !== undefined && parsed !== undefined && parsed < floor;
		}
	} satisfies OrderFloors;
});
/** The orders held here by `<direction>:<Kingdee id>`, of those ids. */
export const ordersHere = Effect.fnUntraced(function* (
	ctx: Reader,
	instance: InstanceId<'kingdee'>,
	ids: readonly string[]
) {
	const answers = yield* Effect.forEach(inChunks([...new Set(ids)]), (fids) =>
		ctx.query.orders({
			name: 'row',
			where: { ledger: { eq: instance }, kingdee_fid: { in: fids } },
			limit: 2 * fids.length
		})
	);
	return new Map(
		answers.flatMap(({ rows }) =>
			rows.map((order) => [`${order.direction}:${order.kingdee_fid}`, order.id] as const)
		)
	);
});
/** The settlement methods (结算方式) the numbers read name, by that number. */
export const settlementsHere = Effect.fnUntraced(function* (
	ctx: Reader,
	instance: InstanceId<'kingdee'>,
	codes: readonly string[]
) {
	const answers = yield* Effect.forEach(inChunks([...new Set(codes)]), (chunk) =>
		ctx.query.settlements({
			name: 'default',
			where: { source: { eq: instance }, code: { in: chunk } },
			limit: chunk.length
		})
	);
	return new Map(answers.flatMap(({ rows }) => rows.map(({ id, code }) => [code, id] as const)));
});
/** The customers and suppliers held here by their Kingdee ids, of those ids. */
export const partiesHere = Effect.fnUntraced(function* (
	ctx: Reader,
	instance: InstanceId<'kingdee'>,
	ids: readonly string[]
) {
	const answers = yield* Effect.forEach(inChunks([...new Set(ids)]), (codes) =>
		ctx.query.parties({
			name: 'default',
			where: { source: { eq: instance }, external_code: { in: codes } },
			limit: codes.length
		})
	);
	return new Map(
		answers.flatMap(({ rows }) => rows.map(({ id, external_code }) => [external_code, id] as const))
	);
});
