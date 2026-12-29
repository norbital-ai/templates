// Direct-import formal verification of project-scoped reference guards (`self` and `cross_project` detection).
import { findProjectScopedRefViolation } from './+service.ts';

type RefCase = 'null_target' | 'same_project' | 'self_ref' | 'cross_project' | 'unknown_target';
type RowIndex = 0 | 1;

let refCase: RefCase = 'same_project';
let rowIndex: RowIndex = 0;

export function setRefCase(nextCase: RefCase, nextRow: RowIndex) {
	refCase = nextCase;
	rowIndex = nextRow;
}

const TARGET_PROJECTS = new Map<string, string>([
	['doc_a', 'proj_1'],
	['doc_b', 'proj_2']
]);

/** Project-scoped ref checks always reject self-references and cross-project links while allowing valid same-project or absent targets. */
export function projectScopedRefGuardSound() {
	const targetId =
		refCase === 'null_target'
			? null
			: refCase === 'same_project'
				? 'doc_a'
				: refCase === 'self_ref'
					? 'doc_self'
					: refCase === 'cross_project'
						? 'doc_b'
						: 'doc_unknown';
	const entries = [
		...(rowIndex === 1
			? [{ row: 0, selfId: 'doc_0', projectId: 'proj_1', targetId: 'doc_a' }]
			: []),
		{ row: rowIndex, selfId: 'doc_self', projectId: 'proj_1', targetId }
	];

	const violation = findProjectScopedRefViolation(entries, 'parent_document_id', TARGET_PROJECTS);
	if (refCase === 'self_ref') {
		return (
			violation !== null &&
			violation.kind === 'self' &&
			violation.row === rowIndex &&
			violation.field === 'parent_document_id'
		);
	}
	if (refCase === 'cross_project') {
		return (
			violation !== null &&
			violation.kind === 'cross_project' &&
			violation.row === rowIndex &&
			violation.field === 'parent_document_id'
		);
	}
	return violation === null;
}
