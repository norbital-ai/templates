// Thin ctx/Effect boundary adapters for message import filters and raced-write handling.
import { Effect } from 'effect';
import {
	message_import_allows,
	message_import_where,
	type LayerWhere,
	type MessageImportAccount,
	type MessageImportCtx,
	type MessageImportSource
} from '@norbital-ai/fuselage';
import { ActConflict, ActRefused } from '@norbital-ai/fuselage/errors';

const IMPORT_OPTIONS = { refuse_key: 'errors.invalid_import_start' } as const;

export const messageImportAllows = (
	account: MessageImportAccount,
	source: MessageImportSource,
	ctx: MessageImportCtx
) => message_import_allows(account, source, ctx, IMPORT_OPTIONS);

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
