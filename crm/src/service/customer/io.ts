// Thin ctx/Effect adapter deriving each write change's customer from its project in one batched read.
import { Effect } from 'effect';
import type { Id, WorkspaceQuery } from '@norbital-ai/fuselage';
import { customerForProject, type CustomerFiling } from './+service.js';

type Filing = CustomerFiling<Id<'companies'>, Id<'projects'>>;

/** Derive each change's customer from its row after the write, with one project read. */
export const projectCustomerRows = Effect.fnUntraced(function* <R>(
	changes: readonly { readonly set: R; readonly after: Filing }[],
	ctx: WorkspaceQuery
) {
	const { rows: projects } = yield* ctx.query.projects({
		name: 'card',
		where: {
			id: {
				in: changes.flatMap(({ after }) => (after.project_id == null ? [] : [after.project_id]))
			}
		}
	});
	return changes.map(({ set, after }) => ({
		...set,
		company: customerForProject(after, projects)
	}));
});
