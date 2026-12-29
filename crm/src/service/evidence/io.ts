// Thin ctx/Effect scheduler for debounced requirements extraction (`update_requirements`).
import { Effect } from 'effect';
import type { EffectCtx, Id } from '@norbital-ai/fuselage';
import { collectDeriveTargets, deriveScheduleAt } from './+service.js';

type Assigned = {
	readonly project_id?: Id<'projects'> | null;
	readonly company?: Id<'companies'> | null;
};

/**
 * Queues `update_requirements` per affected job and per affected customer, 10 minutes after
 * the first new evidence so a busy thread settles and is read once.
 */
export const deriveFrom = Effect.fnUntraced(function* (
	rows: readonly Assigned[],
	ctx: Pick<EffectCtx, 'schedule' | 'now'>
) {
	const at = deriveScheduleAt(ctx.now);
	const { projects, companies } = collectDeriveTargets(rows);
	for (const project of projects)
		yield* ctx.schedule(
			'update_requirements',
			{ project },
			{ at, key: `hq:update-requirements:project:${project}`, conflict: 'keep' }
		);
	for (const company of companies)
		yield* ctx.schedule(
			'update_requirements',
			{ company },
			{ at, key: `hq:update-requirements:company:${company}`, conflict: 'keep' }
		);
});
