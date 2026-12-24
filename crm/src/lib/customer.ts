import { Effect } from 'effect';
import type { Id, WorkspaceQuery } from '@norbital-ai/fuselage';

type Filing = { company?: Id<'companies'> | null; project_id?: Id<'projects'> | null };

/** Project-owned records follow their project customer; customer-only records retain their explicit filing. */
export function customerForProject(
	after: Filing,
	projects: readonly { id: Id<'projects'>; company_id: Id<'companies'> | null }[]
) {
	return after.project_id != null
		? (projects.find((row) => row.id === after.project_id)?.company_id ?? null)
		: (after.company ?? null);
}

/** Derive each change's customer from its row after the write, with one project read. */
export const projectCustomerRows = Effect.fnUntraced(function* <R>(
	changes: readonly { readonly set: R; readonly after: Filing }[],
	ctx: WorkspaceQuery
) {
	const { rows: projects } = (yield* ctx.query({
		projects: {
			where: {
				id: {
					in: changes.flatMap(({ after }) => (after.project_id == null ? [] : [after.project_id]))
				}
			},
			fields: ['company_id']
		}
	})).projects;
	return changes.map(({ set, after }) => ({
		...set,
		company: customerForProject(after, projects)
	}));
});
