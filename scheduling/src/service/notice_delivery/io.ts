// Thin ctx/Effect WhatsApp notice delivery & CAS revision-retry adapter.
import { Effect } from 'effect';
import type { Id, Row, WriteInput } from '@norbital-ai/fuselage';
import type { ActFailure } from '@norbital-ai/fuselage/errors';

type Notice = Pick<Row<'customer_notices'>, 'id' | 'revision' | 'subject' | 'body'> & {
	readonly customer: Pick<Row<'customers'>, 'phone'>;
};
type Status = Extract<WriteInput<'customer_notices.update'>, readonly unknown[]>[number];
type RevisionRow = { readonly id: Id<'customer_notices'>; readonly revision: number };
/** What a notice's WhatsApp send left: the queued message, or why nothing was queued; each replaces the other. */
type Outcome =
	| { readonly whatsapp_message: Id<'sys_message'>; readonly whatsapp_error: null }
	| { readonly whatsapp_message: null; readonly whatsapp_error: string };

/**
 * Send each notice once via WhatsApp and record the message it queued, or why it could not.
 * On an `ActConflict` (for example from a concurrent email delivery update), reload fresh
 * revisions and retry the write without resending WhatsApp.
 */
export const deliverNoticeRows = Effect.fnUntraced(function* <E, RE = never>(
	rows: readonly Notice[],
	send: (notice: Notice) => Effect.Effect<Id<'sys_message'>, E>,
	write: (set: Status[]) => Effect.Effect<unknown, ActFailure>,
	reload: (ids: readonly Id<'customer_notices'>[]) => Effect.Effect<readonly RevisionRow[], RE>
) {
	const results = yield* Effect.forEach(rows, (notice) =>
		send(notice).pipe(
			Effect.match({
				onSuccess: (message): Outcome => ({ whatsapp_message: message, whatsapp_error: null }),
				onFailure: (error): Outcome => ({
					whatsapp_message: null,
					whatsapp_error: error instanceof Error ? error.message : String(error)
				})
			}),
			Effect.map((set) => ({ id: notice.id, revision: notice.revision, set }))
		)
	);
	if (results.length === 0) return;
	const toUpdate = (revisions: ReadonlyMap<Id<'customer_notices'>, number>): Status[] =>
		results.flatMap((r) => {
			const revision = revisions.get(r.id);
			return revision === undefined ? [] : [{ target: { id: r.id, revision }, set: r.set }];
		});
	const initial = new Map(results.map((r) => [r.id, r.revision]));
	yield* write(toUpdate(initial)).pipe(
		Effect.catchTag('ActConflict', () =>
			reload(results.map((r) => r.id)).pipe(
				Effect.flatMap((fresh) => {
					const next = toUpdate(new Map(fresh.map((r) => [r.id, r.revision])));
					return next.length === 0 ? Effect.void : write(next);
				})
			)
		)
	);
});
