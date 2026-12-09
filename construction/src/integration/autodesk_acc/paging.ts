import { DateTime, Effect, Option, Schema } from 'effect';
import { id_of, type Id, type Json } from '@norbital-ai/fuselage';

/** Rows an ACC listing answers per request: the most its Sheets API takes (1 to 100). */
export const ACC_PAGE = 100;

/** An ACC listing's answer: its items, and the `pagination` beside them that says how many there are in all. */
export const accListing = <S extends Schema.Top>(item: S) =>
	Schema.Struct({
		results: Schema.Array(item),
		pagination: Schema.optional(Schema.Struct({ totalResults: Schema.optional(Schema.Number) }))
	});

/** Whether a listing goes on past the `count` items it answered at `offset`: by its total, else by a full page. */
export const accMore = (offset: number, count: number, total: number | undefined) =>
	total === undefined ? count >= ACC_PAGE : count > 0 && offset + count < total;

/**
 * Where an ACC read stands: each linked project (workspace id → its ACC id) with the newest upstream `updatedAt` read
 * from it so far, never our clock, and the listing under way: its project, the offset of its next page and the newest
 * `updatedAt` it has seen. A project linked later has no watermark, so its listing starts from its first activity.
 */
const AccCursor = Schema.Struct({
	projects: Schema.Record(
		Schema.String,
		Schema.Struct({ acc: Schema.String, since: Schema.NullOr(Schema.String) })
	),
	page: Schema.NullOr(
		Schema.Struct({
			project: Schema.String,
			offset: Schema.Number,
			newest: Schema.NullOr(Schema.String)
		})
	)
});
type AccCursor = typeof AccCursor.Type;
const decodeCursor = Schema.decodeUnknownEffect(AccCursor);
const projectId = Schema.decodeUnknownSync(id_of('projects'));

/** The later of two upstream instants; one that does not parse never wins. */
export const later = (a: string | null, b: string | null): string | null => {
	const at = (raw: string | null) =>
		raw === null ? Option.none() : Option.map(DateTime.make(raw), DateTime.toEpochMillis);
	const [x, y] = [at(a), at(b)];
	if (Option.isNone(y)) return Option.isSome(x) ? a : null;
	if (Option.isNone(x)) return b;
	return y.value > x.value ? b : a;
};

/**
 * One page of an ACC listing over the linked projects, one project after another: the rows `fetch` answers for the
 * project under way (from its watermark, at the page's offset), the cursor that resumes after them, and `more` while
 * this run has pages left. The linked projects come from the cursor while nothing was written in the workspace
 * (`local_unchanged`), else from `linked`; a project whose ACC id changed starts again from no watermark.
 */
export const accPage = Effect.fnUntraced(function* <Row, E1, E2>(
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
	const projects: Record<string, { readonly acc: string; readonly since: string | null }> =
		stored !== null && input.local_unchanged
			? { ...stored.projects }
			: Object.fromEntries(
					(yield* linked).map((p) => {
						const known = stored?.projects[p.id];
						return [p.id, { acc: p.acc, since: known?.acc === p.acc ? known.since : null }];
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
	const newest = later(page.newest, got.newest);
	if (got.more) {
		const cursor: AccCursor = {
			projects,
			page: { project: page.project, offset: page.offset + got.count, newest }
		};
		return { rows: got.rows, cursor, more: true };
	}
	// the project's listing is read through: its watermark moves to the newest change it held
	projects[page.project] = { acc: current.acc, since: later(current.since, newest) };
	const next = order[order.indexOf(page.project) + 1];
	const cursor: AccCursor = {
		projects,
		page: next === undefined ? null : { project: next, offset: 0, newest: null }
	};
	return { rows: got.rows, cursor, more: next !== undefined };
});
