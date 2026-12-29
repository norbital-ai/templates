// Direct-import formal verification of suspicion review evidence pair extraction and deduplication (`./+service.ts`).
import type { Id, Row } from '@norbital-ai/fuselage';
import { reviewPairsFrom } from './+service.ts';

type Basis = Row<'suspicion_reviews'>['basis'];

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

let duplicateAcrossBases = false;
let includeDanglingOwn = false;
let omitFileNames = false;
let includeAssignmentTitle = true;

export function setEvidenceCase(
	dup: boolean,
	dangling: boolean,
	noNames: boolean,
	withTitle: boolean
) {
	duplicateAcrossBases = dup;
	includeDanglingOwn = dangling;
	omitFileNames = noNames;
	includeAssignmentTitle = withTitle;
}

/**
 * `reviewPairsFrom` deduplicates `(ownId, candidateId)` pairs across multiple review bases (first seen wins),
 * drops unmatched/dangling photo references, and falls back to `file_id` when `file_name` is absent.
 */
export function reviewPairsDeduplicationAndFallbackExact() {
	const makeBasis = (distance: number, extraCandidate: boolean): Basis => ({
		kind: 'review',
		assignment: {
			id: 'job_1',
			site_id: 'site_1',
			title: 'Site Visit',
			scheduled_for: '2026-06-15',
			description: 'Routine inspection',
			status: 'open'
		},
		photos: [
			{
				id: 'p_own_1',
				file_id: 'f_own_1',
				...(omitFileNames ? {} : { file_name: 'own-1.jpg' }),
				flags: [],
				matched_evidence_ids: []
			}
		],
		candidates: [
			{
				id: testId<'photo_evidence'>('p_cand_1'),
				file_id: 'f_cand_1',
				...(omitFileNames ? {} : { file_name: 'cand-1.jpg' }),
				...(includeAssignmentTitle ? { assignment_title: 'Prior Visit' } : {}),
				flags: [],
				distance,
				matched_photo_ids: includeDanglingOwn
					? [testId<'photo_evidence'>('p_own_1'), testId<'photo_evidence'>('p_missing')]
					: [testId<'photo_evidence'>('p_own_1')]
			},
			...(extraCandidate
				? [
						{
							id: testId<'photo_evidence'>('p_cand_2'),
							file_id: 'f_cand_2',
							...(omitFileNames ? {} : { file_name: 'cand-2.jpg' }),
							flags: [],
							distance: 0.22,
							matched_photo_ids: [testId<'photo_evidence'>('p_own_1')]
						}
					]
				: [])
		],
		communications: []
	});

	const bases: readonly Basis[] = duplicateAcrossBases
		? [makeBasis(0.08, false), makeBasis(0.19, true)]
		: [makeBasis(0.08, false)];

	const pairs = reviewPairsFrom(bases);
	const expectedCount = duplicateAcrossBases ? 2 : 1;
	if (pairs.length !== expectedCount) return false;

	// Every pair id is unique and dangling own photo ids never appear.
	const ids = new Set(pairs.map((p) => p.id));
	if (ids.size !== pairs.length) return false;
	if (pairs.some((p) => p.own.id === 'p_missing')) return false;

	// First basis's distance (0.08) wins over duplicate in second basis (0.19).
	const first = pairs[0];
	if (first === undefined) return false;
	if (first.id !== 'p_own_1:p_cand_1' || first.distance !== 0.08) return false;
	if (first.own.fileName !== (omitFileNames ? 'f_own_1' : 'own-1.jpg')) return false;
	if (first.candidate.fileName !== (omitFileNames ? 'f_cand_1' : 'cand-1.jpg')) return false;
	if (first.candidate.assignmentTitle !== (includeAssignmentTitle ? 'Prior Visit' : null)) {
		return false;
	}

	if (duplicateAcrossBases) {
		const second = pairs[1];
		if (
			second === undefined ||
			second.id !== 'p_own_1:p_cand_2' ||
			second.distance !== 0.22 ||
			second.candidate.assignmentTitle !== null
		) {
			return false;
		}
	}
	return true;
}
