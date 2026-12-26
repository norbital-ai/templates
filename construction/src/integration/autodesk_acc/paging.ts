import { DateTime, Effect, Option, Schema } from 'effect';
import { id_of, type Id, type Json } from '@norbital-ai/fuselage';

/** Rows an ACC listing answers per request: the most its Sheets API takes (1 to 100). */
export const ACC_PAGE = 100;

const MAX_SEEN_AT_WATERMARK = 500;

export const accListing = <S extends Schema.Top>(item: S) =>
	Schema.Struct({
		results: Schema.Array(item),
		pagination: Schema.optional(Schema.Struct({ totalResults: Schema.optional(Schema.Number) }))
	});

export const accMore = (offset: number, count: number, total: number | undefined) =>
	total === undefined ? count >= ACC_PAGE : count > 0 && offset + count < total;

const ProjectWatermark = Schema.Struct({
	acc: Schema.String,
	since: Schema.NullOr(Schema.String),
	seenAtSince: Schema.optionalKey(Schema.Array(Schema.String))
});

const AccCursor = Schema.Struct({
	projects: Schema.Record(Schema.String, ProjectWatermark),
	page: Schema.NullOr(
		Schema.Struct({
			project: Schema.String,
			offset: Schema.Number,
			newest: Schema.NullOr(Schema.String),
			seenAtNewest: Schema.optionalKey(Schema.Array(Schema.String))
		})
	)
});
type AccCursor = typeof AccCursor.Type;
const decodeCursor = Schema.decodeUnknownEffect(AccCursor);
const projectId = Schema.decodeUnknownSync(id_of('projects'));

const epochMs = (raw: string | null | undefined): Option.Option<number> =>
	raw == null ? Option.none() : Option.map(DateTime.make(raw), DateTime.toEpochMillis);

export const later = (a: string | null, b: string | null): string | null => {
	const [x, y] = [epochMs(a), epochMs(b)];
	if (Option.isNone(y)) return Option.isSome(x) ? a : null;
	if (Option.isNone(x)) return b;
	return y.value > x.value ? b : a;
};

export function alreadySeenAtWatermark(
	itemId: string,
	itemUpdatedAt: string | null,
	since: string | null,
	seenAtSince: ReadonlySet<string>
): boolean {
	if (since === null || itemUpdatedAt === null) return false;
	const itemMs = epochMs(itemUpdatedAt);
	const sinceMs = epochMs(since);
	if (Option.isNone(itemMs) || Option.isNone(sinceMs)) return false;
	if (itemMs.value < sinceMs.value) return true;
	if (itemMs.value === sinceMs.value) return seenAtSince.has(itemId);
	return false;
}

function collectIdsAtInstant(
	currentInstant: string | null,
	currentIds: readonly string[],
	rows: readonly { readonly $id: string; readonly $version?: string }[],
	nextInstant: string | null
): readonly string[] {
	if (nextInstant === null) return [];
	const targetMs = epochMs(nextInstant);
	if (Option.isNone(targetMs)) return [];
	const base =
		currentInstant !== null &&
		Option.isSome(epochMs(currentInstant)) &&
		Option.getOrThrow(epochMs(currentInstant)) === targetMs.value
			? currentIds
			: [];
	const set = new Set<string>(base);
	for (const row of rows) {
		const ms = epochMs(row.$version ?? null);
		if (Option.isSome(ms) && ms.value === targetMs.value) {
			set.add(row.$id);
			if (set.size >= MAX_SEEN_AT_WATERMARK) break;
		}
	}
	return [...set].slice(0, MAX_SEEN_AT_WATERMARK);
}

export const accPage = Effect.fnUntraced(function* <
	Row extends { readonly $id: string; readonly $version?: string },
	E1,
	E2
>(
	input: { readonly cursor: Json | null; readonly local_unchanged: boolean },
	linked: Effect.Effect<readonly { readonly id: string; readonly acc: string }[], E1>,
	fetch: (
		project: Id<'projects'>,
		acc: string,
		since: string | null,
		offset: number
	) => Effect.Effect<
		{
			readonly rows: readonly Row[];
			readonly count: number;
			readonly more: boolean;
			readonly newest: string | null;
		},
		E2
	>
) {
	const stored = input.cursor === null ? null : yield* decodeCursor(input.cursor);
	const projects: Record<
		string,
		{
			readonly acc: string;
			readonly since: string | null;
			readonly seenAtSince?: readonly string[];
		}
	> =
		stored !== null && input.local_unchanged
			? { ...stored.projects }
			: Object.fromEntries(
					(yield* linked).map((p) => {
						const known = stored?.projects[p.id];
						return [
							p.id,
							known?.acc === p.acc
								? {
										acc: p.acc,
										since: known.since,
										...(known.seenAtSince ? { seenAtSince: known.seenAtSince } : {})
									}
								: { acc: p.acc, since: null }
						];
					})
				);
	const order = Object.keys(projects).sort();
	const first = order[0];
	const page =
		stored?.page != null && projects[stored.page.project] !== undefined
			? stored.page
			: first === undefined
				? null
				: { project: first, offset: 0, newest: null };
	const current = page === null ? undefined : projects[page.project];
	if (page === null || current === undefined) {
		const cursor: AccCursor = { projects, page: null };
		return { rows: [], cursor, more: false };
	}
	const got = yield* fetch(projectId(page.project), current.acc, current.since, page.offset);
	const priorSeen = new Set(current.seenAtSince ?? []);
	const emittedRows = got.rows.filter(
		(row) => !alreadySeenAtWatermark(row.$id, row.$version ?? null, current.since, priorSeen)
	);
	const newest = later(page.newest, got.newest);
	const seenAtNewest = collectIdsAtInstant(page.newest, page.seenAtNewest ?? [], got.rows, newest);
	if (got.more) {
		const cursor: AccCursor = {
			projects,
			page: {
				project: page.project,
				offset: page.offset + got.count,
				newest,
				...(seenAtNewest.length > 0 ? { seenAtNewest } : {})
			}
		};
		return { rows: emittedRows, cursor, more: true };
	}
	const finalSince = later(current.since, newest);
	const finalSeen = collectIdsAtInstant(
		current.since,
		current.seenAtSince ?? [],
		got.rows,
		finalSince
	);
	const mergedSeen =
		finalSince !== null && finalSince === newest
			? [...new Set([...finalSeen, ...seenAtNewest])].slice(0, MAX_SEEN_AT_WATERMARK)
			: finalSeen;
	projects[page.project] = {
		acc: current.acc,
		since: finalSince,
		...(mergedSeen.length > 0 ? { seenAtSince: mergedSeen } : {})
	};
	const next = order[order.indexOf(page.project) + 1];
	const cursor: AccCursor = {
		projects,
		page: next === undefined ? null : { project: next, offset: 0, newest: null }
	};
	return { rows: emittedRows, cursor, more: next !== undefined };
});
