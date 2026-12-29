import type { WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import {
	entriesUndone,
	entryPostings,
	entryRead
} from '../../employee_profile/employee_balance/service/entry_postings.js';
import { refusing } from '../../payroll_run/service/refusals.js';
import { jsonObject } from '../../../../service/foundation/+service.js';

/** The entries priced on their one day (`incurred_on`). */
type Dated = 'claim_catalog_entry' | 'adhoc_catalog_entry';

/**
 * The sets of a create or an update, with what the entries post. The approving decision asks again only for what they
 * post: what they checked stands. An ad hoc entry's row judges it again: a run pays nothing for one it no longer allows.
 */
export const entryWrite = Effect.fnUntraced(function* <M extends Dated, S>(
	ctx: WriteCtx<M>,
	model: M,
	verb: 'create' | 'update',
	changes: readonly {
		readonly set: S;
		readonly before?: object | null;
		readonly after: object;
	}[]
) {
	const entries = changes.map((change) => jsonObject(change.after));
	const known = yield* entryRead(
		ctx.query,
		model,
		entries,
		ctx.approving && model !== 'adhoc_catalog_entry' ? undefined : verb,
		changes.map(({ before }) => (before == null ? undefined : jsonObject(before)))
	).pipe(refusing(ctx));
	return {
		sets: changes.map(({ set }) => set),
		on_approved: yield* entryPostings(known, model, entries).pipe(refusing(ctx))
	};
});

/** What a delete carries: the inverse of what the entries posted. */
export const entryDelete = Effect.fnUntraced(function* <M extends Dated>(
	ctx: WriteCtx<M>,
	model: M,
	changes: readonly { readonly before: object }[]
) {
	const entries = changes.map((change) => jsonObject(change.before));
	const known = yield* entryRead(
		ctx.query,
		model,
		entries,
		ctx.approving ? undefined : 'delete'
	).pipe(refusing(ctx));
	return { on_approved: entriesUndone(known, model, entries) };
});
