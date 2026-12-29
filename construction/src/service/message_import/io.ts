import { Effect, Schema } from 'effect';
import {
	id_of,
	message_import_allows,
	message_import_where,
	type MessageImportAccount,
	type MessageImportCtx,
	type MessageImportSource
} from '@norbital-ai/fuselage';
import { ActConflict, ActRefused } from '@norbital-ai/fuselage/errors';
import { selectNewestRows, type MessageLane } from './+service.ts';

class InvalidMessageInstant extends Schema.TaggedError<InvalidMessageInstant>()(
	'InvalidMessageInstant',
	{ raw: Schema.String }
) {}

/** A message's `conversation` is its conversation's key held as text (no ref): the id a `sys_conversation` read filters by. */
export const conversationId = Schema.decodeUnknownSync(id_of('sys_conversation'));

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

export const newestOf = Effect.fnUntraced(function* <R extends MessageLane>(
	rows: readonly R[],
	take: number
) {
	const selected = selectNewestRows(rows, take);
	if (!selected.ok) return yield* new InvalidMessageInstant({ raw: selected.raw });
	return [...selected.rows];
});
