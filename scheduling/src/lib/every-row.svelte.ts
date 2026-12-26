import { Effect } from 'effect';
import type { Cursor, Page } from '@norbital-ai/fuselage';
import { observe_once } from '@norbital-ai/ui/effect';

/** A page's bound read: live through its getters, read once as an Effect. */
type PageRead<Row, E> = Effect.Effect<Page<Row>, E> & {
	readonly current: Page<Row> | undefined;
	readonly error: E | undefined;
};

const restOf = Effect.fnUntraced(function* <Row, E>(
	first: Cursor,
	read: (after: Cursor) => Effect.Effect<Page<Row>, E>
) {
	const rows: Row[] = [];
	for (let after: Cursor | null = first; after !== null;) {
		const page: Page<Row> = yield* read(after);
		rows.push(...page.rows);
		after = page.next;
	}
	return rows;
});

/**
 * Every row of a read a workspace may outgrow one page of, for a figure or a list that must miss none: `rows` stays
 * undefined until the last page is in. The first page is live, and a change in it reads the later pages again.
 */
export function everyRow<Row, E>(
	source: () => ((after: Cursor | null) => PageRead<Row, E>) | null
) {
	const read = $derived(source());
	const first = $derived(read === null ? null : read(null));
	const rest = observe_once(() => {
		const next = first?.current?.next;
		return read === null || next == null ? null : restOf(next, read);
	});
	return {
		get rows(): readonly Row[] | undefined {
			const page = first?.current;
			if (page === undefined || page.next === null) return page?.rows;
			return rest.current === undefined ? undefined : [...page.rows, ...rest.current];
		},
		get error() {
			return first?.error ?? rest.error;
		}
	};
}
