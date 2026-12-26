import type { Cursor, Page } from '@norbital-ai/fuselage';

/** One page of a page's live read, as `ctx.query.<model>({ …, limit, after })` hands it out. */
type LivePage<Row, E> = {
	readonly current: Page<Row> | undefined;
	readonly error: E | undefined;
};

/**
 * Every row of a live read, however many pages it takes: `page` reads one from its cursor (`null`: the first). `current`
 * is undefined until the last page is in, never part of the rows; while a changed page is read again it stays the last
 * whole answer, as a single read's does. Bind it once, or in a `$derived` when its inputs are reactive.
 */
export function everyRow<Row, E>(page: (after: Cursor | null) => LivePage<Row, E>) {
	// the first page is made here, so that a `$derived` around this follows the inputs `page` reads
	const held = new Map<Cursor | null, LivePage<Row, E>>([[null, page(null)]]);
	let whole: readonly Row[] | undefined;
	const walk = (): E | undefined => {
		const rows: Row[] = [];
		const walked = new Set<Cursor | null>();
		let after: Cursor | null = null;
		do {
			const read: LivePage<Row, E> = held.get(after) ?? page(after);
			held.set(after, read);
			walked.add(after);
			const { current, error } = read;
			if (error !== undefined || current === undefined) return error;
			rows.push(...current.rows);
			after = current.next;
		} while (after !== null);
		for (const cursor of held.keys()) if (!walked.has(cursor)) held.delete(cursor);
		whole = rows;
		return undefined;
	};
	return {
		get current(): readonly Row[] | undefined {
			walk();
			return whole;
		},
		get error(): E | undefined {
			return walk();
		}
	};
}
