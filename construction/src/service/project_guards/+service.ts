/**
 * Pure zero-dep project-scoped reference integrity checks shared across project child models
 * (`tasks`, `contracts`, `commercial_documents`).
 */

export type ProjectScopedRefViolation =
	| { readonly kind: 'self'; readonly row: number; readonly field: string }
	| { readonly kind: 'cross_project'; readonly row: number; readonly field: string };

export function findProjectScopedRefViolation(
	entries: readonly {
		readonly row: number;
		readonly selfId: string | null;
		readonly projectId: string;
		readonly targetId: string | null | undefined;
	}[],
	field: string,
	targetProjectById: ReadonlyMap<string, string>
): ProjectScopedRefViolation | null {
	for (const entry of entries) {
		const targetId = entry.targetId;
		if (targetId == null) continue;
		if (entry.selfId !== null && targetId === entry.selfId) {
			return { kind: 'self', row: entry.row, field };
		}
		const targetProject = targetProjectById.get(targetId);
		if (targetProject !== undefined && targetProject !== entry.projectId) {
			return { kind: 'cross_project', row: entry.row, field };
		}
	}
	return null;
}
