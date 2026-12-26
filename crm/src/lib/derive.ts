import { DateTime, Duration, Effect } from 'effect';
import { Instant, type EffectCtx, type Id } from '@norbital-ai/fuselage';

type Assigned = {
	readonly project_id?: Id<'projects'> | null;
	readonly company?: Id<'companies'> | null;
};

/** What extraction reads of a document: its text and its file. A linked Google Doc alone gives it nothing. */
export const readable = (row: {
	readonly markdown_body: string | null;
	readonly attachment: object | null;
}) => row.markdown_body !== null || row.attachment !== null;

export const EVIDENCE = {
	or: [{ markdown_body: { is_null: false } }, { attachment: { is_null: false } }]
} as const;

const DERIVE_AFTER = Duration.minutes(10);

/**
 * Queues `update_requirements` per affected job and per affected customer, 10 minutes after
 * the first new evidence so a busy thread settles and is read once.
 */
export const deriveFrom = Effect.fnUntraced(function* (
	rows: readonly Assigned[],
	ctx: Pick<EffectCtx, 'schedule' | 'now'>
) {
	const at = Instant.unsafe(
		DateTime.formatIso(DateTime.addDuration(DateTime.makeUnsafe(ctx.now), DERIVE_AFTER))
	);
	for (const project of new Set(rows.flatMap((row) => row.project_id ?? [])))
		yield* ctx.schedule(
			'update_requirements',
			{ project },
			{ at, key: `hq:update-requirements:project:${project}`, conflict: 'keep' }
		);
	for (const company of new Set(rows.flatMap((row) => row.company ?? [])))
		yield* ctx.schedule(
			'update_requirements',
			{ company },
			{ at, key: `hq:update-requirements:company:${company}`, conflict: 'keep' }
		);
});
