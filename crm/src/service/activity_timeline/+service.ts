// Pure zero-runtime-dep activity timeline slicing and creation-choice types.
import type { Row } from '@norbital-ai/fuselage';

/** Discriminated union of the three user-authored activity creation flows. */
export type ActivityKindChoice = 'recording' | 'note' | 'meeting';

/** Conversation slices retain source records, account ownership and project boundaries. */
export type TimelineItem = Pick<Row<'activities'>, 'id' | 'kind' | 'subject' | 'occurred_at'> &
	Partial<
		Pick<
			Row<'activities'>,
			'source_key' | 'source_user' | 'thread_key' | 'project_id' | 'handle' | 'direction'
		>
	> & {
		project_name?: string | null;
	};

export type SliceableActivity = {
	readonly id: string;
	readonly kind: string;
	readonly occurred_at: string;
	readonly source_key?: string | null | undefined;
	readonly source_user?: string | null | undefined;
	readonly thread_key?: string | null | undefined;
	readonly project_id?: string | null | undefined;
};

const SLICE_GAP_MS = 30 * 60_000;

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function activitySlices<T extends SliceableActivity>(rows: readonly T[]) {
	const ordered = [...new Map(rows.map((row) => [row.id, row])).values()].sort(
		(a, b) => compareAscii(a.occurred_at, b.occurred_at) || compareAscii(a.id, b.id)
	);
	const slices: (Pick<T, 'id' | 'occurred_at' | 'kind'> & { messages: T[] })[] = [];
	const conversations = new Map<string, (typeof slices)[number]>();
	for (const row of ordered) {
		const key =
			row.kind === 'message' && row.thread_key != null
				? JSON.stringify([row.source_user, row.source_key, row.thread_key])
				: null;
		const previous = key === null ? undefined : conversations.get(key);
		if (
			previous !== undefined &&
			previous.messages.at(-1)?.project_id === row.project_id &&
			Date.parse(row.occurred_at) - Date.parse(previous.occurred_at) <= SLICE_GAP_MS
		) {
			const slice = {
				...previous,
				messages: [...previous.messages, row],
				occurred_at: row.occurred_at
			};
			slices[slices.indexOf(previous)] = slice;
			if (key !== null) conversations.set(key, slice);
		} else {
			const slice = { id: row.id, messages: [row], occurred_at: row.occurred_at, kind: row.kind };
			slices.push(slice);
			if (key !== null) conversations.set(key, slice);
		}
	}
	return slices.sort(
		(a, b) => compareAscii(b.occurred_at, a.occurred_at) || compareAscii(b.id, a.id)
	);
}
