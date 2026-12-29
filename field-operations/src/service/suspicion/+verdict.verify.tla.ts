// Direct-import formal verification of candidate nomination distinctiveness and verdict evidence grounding.
import {
	evaluateSuspicionVerdict,
	MAX_CANDIDATES,
	nominate,
	SCENE_MIN_DISTINCTIVENESS,
	synthesizeReviewDecision,
	type InspectedReviewPhoto,
	type ReviewFileLike
} from './+service.ts';

type GapKind = 'distinct' | 'ambiguous';
type VerdictCase =
	'clean' | 'cited_attached' | 'hallucinated_name' | 'hallucinated_with_reuse' | 'empty_reason';

let gapKind: GapKind = 'distinct';
let extraCandidates = false;
let verdictCase: VerdictCase = 'cited_attached';

export function setNominationAndVerdict(gap: GapKind, many: boolean, vc: VerdictCase) {
	gapKind = gap;
	extraCandidates = many;
	verdictCase = vc;
}

/** `nominate` suppresses ambiguous runner-ups within `SCENE_MIN_DISTINCTIVENESS` and caps winners at `MAX_CANDIDATES`. */
export function nominationDistinctivenessAndCap() {
	const runnerDist = gapKind === 'distinct' ? 0.1 + SCENE_MIN_DISTINCTIVENESS + 0.01 : 0.105;
	const hits = [
		{ probe: 'p1', distance: 0.1, candidate: { id: 'c1' } },
		{ probe: 'p1', distance: runnerDist, candidate: { id: 'c2' } },
		...(extraCandidates
			? [
					{ probe: 'p2', distance: 0.12, candidate: { id: 'c2' } },
					{ probe: 'p3', distance: 0.14, candidate: { id: 'c3' } }
				]
			: [])
	];
	const winners = nominate(extraCandidates ? ['p1', 'p2', 'p3'] : ['p1'], hits);
	if (winners.length > MAX_CANDIDATES) return false;
	if (!extraCandidates && gapKind === 'ambiguous') return winners.length === 0;
	if (!extraCandidates && gapKind === 'distinct') {
		return winners.length === 1 && winners[0]?.id === 'c1';
	}
	return winners.length <= MAX_CANDIDATES;
}

/** Verdict synthesis rejects empty reasons, suppresses ungrounded asset citations, and preserves cross-assignment reuse escalations. */
export function verdictGroundingAndReuseEscalation() {
	const attached = [{ id: 'a1', name: 'door.jpg' }];
	const out = evaluateSuspicionVerdict({
		suspicious: verdictCase !== 'clean',
		reason: verdictCase === 'empty_reason' ? '   ' : 'Wrong building sign.',
		evidenceAssetName: verdictCase === 'cited_attached' ? 'door.jpg' : 'invented.jpg',
		attachedAssets: attached,
		reusedOwnIds: verdictCase === 'hallucinated_with_reuse' ? ['a1'] : []
	});
	const rep: InspectedReviewPhoto<string, ReviewFileLike> = {
		id: 'a1',
		photo: { id: 'f1', name: 'door.jpg', mime: 'image/jpeg' },
		visual: { id: 'f1', name: 'door.jpg', mime: 'image/jpeg' },
		visualBytes: 1000,
		sha256: 'abc',
		flags: [],
		matched_evidence_ids: [],
		created_at: '2026-12-28T01:00:00Z',
		inspection: 'inspected'
	};
	const synth = synthesizeReviewDecision(
		[rep],
		{
			suspicious: verdictCase !== 'clean',
			reason: verdictCase === 'empty_reason' ? '   ' : 'Wrong building sign.',
			evidence_asset_name: verdictCase === 'cited_attached' ? 'door.jpg' : 'invented.jpg'
		},
		verdictCase === 'hallucinated_with_reuse'
			? [
					{
						own: rep,
						candidate: {
							id: 'c1',
							photo: { id: 'f2', name: 'old.jpg', mime: 'image/jpeg' },
							visual: { id: 'f2', name: 'old.jpg', mime: 'image/jpeg' },
							visualBytes: 1000,
							sha256: 'def',
							flags: [],
							distance: 0.1,
							matched_photo_ids: ['a1']
						},
						attached: true
					}
				]
			: []
	);
	if (verdictCase === 'empty_reason')
		return !out.ok && out.error === 'empty_reason' && !synth.ok && synth.error === 'empty_reason';
	if (!out.ok || !synth.ok) return false;
	if (verdictCase === 'clean')
		return !out.suspicious && out.evidenceId === null && !synth.suspicious;
	if (verdictCase === 'cited_attached')
		return out.suspicious && out.supported && out.evidenceId === 'a1' && synth.evidence_id === 'a1';
	if (verdictCase === 'hallucinated_name')
		return !out.suspicious && !out.supported && out.evidenceId === null && !synth.suspicious;
	return out.suspicious && !out.supported && out.evidenceId === 'a1' && synth.suspicious;
}
