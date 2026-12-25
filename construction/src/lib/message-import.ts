import { DateTime, Effect, Option, Schema } from 'effect';
import {
	message_import_allows,
	message_import_where,
	type MessageImportAccount,
	type MessageImportCtx,
	type MessageImportSource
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
	'addressed',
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
