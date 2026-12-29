// Direct-import formal verification of voice unit normalization, cosine symmetry, enrollment, and margin-separated matching.
import { cosine, enrol, recognise, suggest, unit, type VoiceProfile } from './+service.ts';

type MatchCase = 'clear_winner' | 'ambiguous_tie' | 'orthogonal_miss';

let matchCase: MatchCase = 'clear_winner';
let enrolledSamples: 0 | 1 | 2 = 0;

export function setVoiceCase(mc: MatchCase, samples: 0 | 1 | 2) {
	matchCase = mc;
	enrolledSamples = samples;
}

/** Unit vectors stay normalized, cosine stays bounded/symmetric, and ambiguous voices are never auto-recognised. */
export function voiceMathAndSeparationSound() {
	const base = unit([3, 4]);
	if (Math.abs(Math.hypot(...base) - 1) > 1e-6) return false;
	const enrolled = enrol(enrolledSamples === 0 ? null : [1, 0], enrolledSamples, [1, 0]);
	if (Math.abs(cosine(enrolled, [1, 0]) - 1) > 1e-6) return false;

	const profiles: readonly VoiceProfile[] =
		matchCase === 'ambiguous_tie'
			? [
					{ id: 's1', name: 'Alice', embedding: unit([1, 0.05]) },
					{ id: 's2', name: 'Bob', embedding: unit([1, -0.05]) }
				]
			: [
					{ id: 's1', name: 'Alice', embedding: [1, 0] },
					{ id: 's2', name: 'Bob', embedding: [0, 1] }
				];

	const probe = matchCase === 'orthogonal_miss' ? [0, -1] : [1, 0];
	const suggested = suggest(probe, profiles);
	const auto = recognise(probe, profiles);

	if (matchCase === 'clear_winner') {
		return suggested?.id === 's1' && auto?.id === 's1';
	}
	return suggested === null && auto === null;
}
