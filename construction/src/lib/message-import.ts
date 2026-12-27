import { DateTime, Effect, Option, Schema } from 'effect';
import {
	classifier_verdicts,
	message_import_allows,
	message_import_where,
	type ClassifierConfig,
	type MessageImportAccount,
	type MessageImportCtx,
	type MessageImportSource,
	type Row
} from '@norbital-ai/fuselage';
import { ActConflict, ActRefused } from '@norbital-ai/fuselage/errors';

class InvalidMessageInstant extends Schema.TaggedError<InvalidMessageInstant>()(
	'InvalidMessageInstant',
	{ raw: Schema.String }
) {}

const parseInstant = (raw: string): Effect.Effect<DateTime.Utc, InvalidMessageInstant> =>
	Option.match(DateTime.make(raw), {
		onNone: () => Effect.fail(new InvalidMessageInstant({ raw })),
		onSome: Effect.succeed
	});

/**
 * What a `sys_message` holds beside its text, mail, sender and times: no read here needs it, and a reply, a receipt or an
 * edit moves it while a run files the message.
 */
export const MESSAGE_PARTS = [
	'preview',
	'content',
	'message',
	'meta',
	'as',
	'about',
	'delivery',
	'role',
	'author',
	'mode',
	'state',
	'turn',
	'read_by',
	'delivered_turn',
	'provider_id',
	'version',
	'invocation',
	'refused',
	'deleted_at',
	'edited_at',
	'status',
	'attempts',
	'next_attempt_at',
	'claimed_at',
	'error',
	'epoch',
	'presume_at'
] as const;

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

export const messageImportWhere = (
	accounts: readonly MessageImportAccount[],
	ctx: MessageImportCtx
) => message_import_where(accounts, ctx, IMPORT_OPTIONS);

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

export const newestOf = Effect.fnUntraced(function* <R extends Lane>(
	rows: readonly R[],
	take: number
) {
	const keyed = yield* Effect.forEach(rows, (row) =>
		parseInstant(row.source_at ?? row.created_at).pipe(
			Effect.map((dt) => ({ row, epoch: DateTime.toEpochMillis(dt) }))
		)
	);
	return keyed
		.sort((a, b) => b.epoch - a.epoch || b.row.seq - a.row.seq)
		.slice(0, take)
		.map((entry) => entry.row);
});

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
