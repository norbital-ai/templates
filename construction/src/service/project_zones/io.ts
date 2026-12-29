import type { Id, WriteCtx } from '@norbital-ai/fuselage';
import { collectZonedEntries, findInvalidZone } from './+service.ts';

type ZonedModel = 'tasks' | 'project_files';

/**
 * Validates that every non-null `zone` in a write batch matches a declared `projects.zones[].code`
 * on its parent project (when the project defines spatial zones). Reads with `as_of: 'write'` in one batch.
 */
export function* validateProjectZones<M extends ZonedModel>(
	changes: readonly {
		readonly after: { readonly project_id: Id<'projects'>; readonly zone?: string | null };
	}[],
	ctx: Pick<WriteCtx<M>, 'query'> & {
		refuse: (
			code: 'errors.invalid_zone',
			options: {
				readonly values: { readonly zone: string };
				readonly row: number;
				readonly field: 'zone';
			}
		) => ReturnType<WriteCtx<M>['refuse']>;
	}
) {
	const { entries, projectIds } = collectZonedEntries(changes);
	if (entries.length === 0) return;
	const projects = yield* ctx.query.projects({
		name: 'directory',
		where: { id: { in: [...projectIds] } },
		limit: projectIds.length,
		as_of: 'write'
	});
	const violation = findInvalidZone(entries, projects.rows);
	if (violation !== null) {
		return yield* ctx.refuse('errors.invalid_zone', {
			values: { zone: violation.zone },
			row: violation.row,
			field: 'zone'
		});
	}
}
