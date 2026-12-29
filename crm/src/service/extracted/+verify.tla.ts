// Direct-import formal verification of manual-vs-generated provenance preservation and scalar manual_fields tracking.
import { manualFields, markManual, mergeGenerated } from './+service.ts';

type EditMode = 'unchanged' | 'person_edit' | 'clear_scalar';
type TermItem = {
	readonly term: string;
	readonly meaning: string;
	readonly origin?: 'generated' | 'manual' | null;
	readonly sources?: readonly string[] | null;
};

let editMode: EditMode = 'unchanged';

export function setEditMode(next: EditMode) {
	editMode = next;
}

/** Manual edits survive fresh extractions, uncited sources are stripped, and cleared scalars release back to AI. */
export function extractionProvenancePreserved() {
	const before: readonly TermItem[] = [
		{ term: 'SLA', meaning: '24h', origin: 'generated', sources: ['a1'] }
	];
	const edited: readonly TermItem[] =
		editMode === 'person_edit'
			? [{ term: 'SLA', meaning: '12h', origin: 'generated', sources: ['a1'] }]
			: [{ term: 'SLA', meaning: '24h', origin: 'generated', sources: ['a1'] }];
	const marked = markManual(edited, before);
	if (marked === null) return false;
	const expectedOrigin = editMode === 'person_edit' ? 'manual' : 'generated';
	if (marked[0]?.origin !== expectedOrigin) return false;

	const merged = mergeGenerated<TermItem>(
		marked,
		[
			{ term: 'SLA', meaning: '48h', sources: ['a1', 'bogus'] },
			{ term: 'UAT', meaning: '2 weeks', sources: ['a1', 'bogus'] }
		],
		(item) => item.term,
		new Set(['a1'])
	);
	if (merged === null) return false;
	const sla = merged.find((item) => item.term === 'SLA');
	const uat = merged.find((item) => item.term === 'UAT');
	if (sla === undefined || uat === undefined) return false;
	if (editMode === 'person_edit' && (sla.meaning !== '12h' || sla.origin !== 'manual'))
		return false;
	if (editMode !== 'person_edit' && sla.meaning !== '48h') return false;
	if (uat.sources?.includes('bogus')) return false;

	const fields = manualFields(
		[
			{
				field: 'overview',
				next: editMode === 'clear_scalar' ? '' : 'Custom overview',
				before: 'Old overview'
			}
		],
		['overview']
	);
	return editMode === 'clear_scalar' ? !fields.includes('overview') : fields.includes('overview');
}
