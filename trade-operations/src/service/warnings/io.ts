// Thin `ctx`-bound persistence and notification I/O adapter for operational alerts.
import { Effect } from 'effect';
import type { AutomationCtx, Id } from '@norbital-ai/fuselage';
import { attentionNotices, type AlertMemory, type SourceLedger } from './+service.js';

/** What a run remembers of what it told; once, however often it is tried again. */
export const remember = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'create' | 'update' | 'delete' | 'transaction'>,
	memory: readonly AlertMemory[]
) {
	const added = memory.flatMap((one) => one.added);
	const moved = memory.flatMap((one) => one.moved);
	const gone = memory.flatMap((one) => one.gone);
	if (added.length + moved.length + gone.length === 0) return;
	yield* ctx.transaction([
		...(added.length > 0 ? [ctx.create.check_alerts(added)] : []),
		...(moved.length > 0 ? [ctx.update.check_alerts(moved)] : []),
		...(gone.length > 0
			? [ctx.delete.check_alerts(gone.map(({ id, revision }) => ({ target: { id, revision } })))]
			: [])
	]);
});

/** Tells the administrators what a ledger's reads ask of them. */
export const tellAttention = Effect.fnUntraced(function* (
	ctx: Pick<AutomationCtx, 'notify' | 'today'>,
	ledgers: readonly SourceLedger[],
	admins: readonly Id<'sys_user'>[]
) {
	const asking = attentionNotices(ledgers, admins, ctx.today);
	if (asking.length > 0) yield* ctx.notify(asking);
});
