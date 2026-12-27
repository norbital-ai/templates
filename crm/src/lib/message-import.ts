import { Effect } from 'effect';
import {
	classifier_verdicts,
	message_import_allows,
	message_import_where,
	type ClassifierConfig,
	type LayerWhere,
	type MessageImportAccount,
	type MessageImportCtx,
	type MessageImportSource,
	type Row
} from '@norbital-ai/fuselage';
import { ActConflict, ActRefused } from '@norbital-ai/fuselage/errors';

/** How a `sys_message` is sent and read, and its stored forms beside its text: they move while a run works on the message. */
export const DELIVERY = [
	'content',
	'preview',
	'message',
	'meta',
	'state',
	'status',
	'delivery',
	'attempts',
	'next_attempt_at',
	'claimed_at',
	'presume_at',
	'error',
	'read_by',
	'delivered_turn',
	'provider_id',
	'refused'
] as const;
/** What a `sys_message` read leaves out when it asks where a message came from and when, not what it says. */
export const BEYOND_SOURCE = ['text', 'email', 'addressed', ...DELIVERY] as const;

/** How long what follows a message that got through is let in with it, in a chat. In a mail thread, always. */
const FOLLOWS_MS = 30 * 60_000;
type Said = Pick<Row<'sys_message'>, 'text' | 'sent_at' | 'created_at' | 'addressed'>;
/**
 * Whether the words of a connection's filter keep an older message out, read after the `earlier` ones of its conversation,
 * oldest first. Fuselage asks them of a new message itself: one it let in (`addressed`) stays in.
 */
export const wordsKeepOut = (
	config: ClassifierConfig,
	message: Said & { readonly email: boolean },
	earlier: readonly Said[]
): boolean => {
	let out = false;
	/** When a message of the conversation last got through. */
	let through = Number.NEGATIVE_INFINITY;
	for (const one of [...earlier, message]) {
		const at = Date.parse(one.sent_at ?? one.created_at);
		const going = at - through <= (message.email ? Number.MAX_VALUE : FOLLOWS_MS);
		const [verdict] = classifier_verdicts(config, [one.text ?? ''], { going });
		out = one.addressed !== true && verdict === 'out';
		if (!out) through = at;
	}
	return out;
};

const IMPORT_OPTIONS = { refuse_key: 'errors.invalid_import_start' } as const;

export const messageImportAllows = (
	account: MessageImportAccount,
	source: MessageImportSource,
	ctx: MessageImportCtx
) => message_import_allows(account, source, ctx, IMPORT_OPTIONS);

/** Native values stay provider-owned; only raw messages admitted after that selection can enter CRM. */
/** The import boundary over a message, as an activity's `source_message` layer reads it (and so any `sys_message` read). */
export type MessageImportWhere = LayerWhere<'activities', 'activities.source_message'>;

export const messageImportWhere = (
	accounts: readonly MessageImportAccount[],
	ctx: MessageImportCtx
) => message_import_where(accounts, ctx, IMPORT_OPTIONS);

/**
 * A message write that lost a race is skipped, never the whole run: a concurrent write moved its rows (conflict),
 * or the connection's import selection changed after the run read it (refused on `source_message`). The messages keep
 * their state, so the next run reconsiders them against the current rows.
 */
export const skipRacedWrite = <A, E, R>(write: Effect.Effect<A, E | ActConflict | ActRefused, R>) =>
	write.pipe(
		Effect.catch((error) =>
			error instanceof ActConflict ||
			(error instanceof ActRefused && error.field === 'source_message')
				? Effect.succeed(null)
				: Effect.fail(error)
		)
	);

type Lane = {
	readonly id: string;
	readonly seq: number;
	readonly source_at: string | null;
	readonly created_at: string;
};
/** Newest messages first, by source time when known, then arrival. */
export const newestOf = <R extends Lane>(rows: readonly R[], take: number) => {
	const at = (row: R) => Date.parse(row.source_at ?? row.created_at);
	return [...rows].sort((a, b) => at(b) - at(a) || b.seq - a.seq).slice(0, take);
};

/**
 * One run's batch: fresh messages get a bounded share, round-robin across providers' newest lanes; the larger half
 * advances old history in sequence order. Messages in `taken` are already filed. Returned in sequence order.
 */
export const selectBatch = <R extends Lane>(
	oldest: readonly R[],
	recent: readonly (readonly R[])[],
	taken: ReadonlySet<string | null>,
	batch: number
) => {
	const unfiled = (rows: readonly R[]) => rows.filter((row) => !taken.has(row.id));
	const selected = new Map<string, R>();
	const fresh = Math.floor((batch - 1) / 2);
	const lanes = recent.map(unfiled);
	const depth = Math.max(0, ...lanes.map((lane) => lane.length));
	for (let i = 0; i < depth && selected.size < fresh; i++)
		for (const lane of lanes) {
			const row = lane[i];
			if (row !== undefined) selected.set(row.id, row);
			if (selected.size >= fresh) break;
		}
	for (const row of unfiled(oldest)) {
		if (selected.size >= batch) break;
		selected.set(row.id, row);
	}
	return [...selected.values()].sort((a, b) => a.seq - b.seq);
};
