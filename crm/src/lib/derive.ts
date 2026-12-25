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
/** The same, asked of the database. */
export const EVIDENCE = {
	or: [{ markdown_body: { is_null: false } }, { attachment: { is_null: false } }]
} as const;

/** How long new evidence settles before its job and customer are extracted again: a busy thread is read once. */
const DERIVE_AFTER = Duration.minutes(10);

/**
 * Queues `update_requirements` once per job and `research_lead` (merged research + profile extraction)
 * once per customer the evidence rows name, `DERIVE_AFTER` from the first new evidence: later evidence joins the
 * queued run (`keep`), so each extraction reads a settled thread once rather than once per message.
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
			{ at, key: `hq:update-requirements:${project}`, conflict: 'keep' }
		);
	for (const company of new Set(rows.flatMap((row) => row.company ?? [])))
		yield* ctx.schedule(
			'research_lead',
			{ company },
			{ at, key: `hq:research:${company}`, conflict: 'keep' }
		);
});
