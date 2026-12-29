// Pure zero-dependency voice embedding normalization, cosine similarity, enrollment averaging,
// and separated threshold/margin speaker matching shared by CRM server automations and browser inference.

export const VOICE_MATCH_THRESHOLD = 0.75;
const VOICE_MATCH_MARGIN = 0.05;
const VOICE_AUTO_MATCH_THRESHOLD = 0.8;
const VOICE_AUTO_MATCH_MARGIN = 0.1;
export const VOICE_PROFILE_LIMIT = 100;

export type VoiceProfile = {
	readonly id: string;
	readonly name: string;
	readonly embedding: readonly number[];
};

export const unit = (vector: readonly number[]): number[] => {
	const norm = Math.hypot(...vector);
	return norm === 0 ? [...vector] : vector.map((value) => value / norm);
};

export const cosine = (a: readonly number[], b: readonly number[]): number => {
	let dot = 0;
	let na = 0;
	let nb = 0;
	for (let i = 0; i < a.length; i += 1) {
		const x = a[i] ?? 0;
		const y = b[i] ?? 0;
		dot += x * y;
		na += x * x;
		nb += y * y;
	}
	return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
};

export const enrol = (
	profile: readonly number[] | null | undefined,
	samples: number,
	next: readonly number[]
): number[] => {
	const added = unit(next);
	if (profile == null || samples <= 0) return added;
	return unit(profile.map((value, i) => (value * samples + (added[i] ?? 0)) / (samples + 1)));
};

const separated = <P extends VoiceProfile>(
	embedding: readonly number[],
	profiles: readonly P[],
	threshold: number,
	margin: number
): (P & { readonly score: number }) | null => {
	const [best, next] = profiles
		.map((profile) => ({ ...profile, score: cosine(embedding, profile.embedding) }))
		.sort((a, b) => b.score - a.score);
	return best !== undefined && best.score >= threshold && best.score - (next?.score ?? 0) >= margin
		? best
		: null;
};

export const suggest = <P extends VoiceProfile>(
	embedding: readonly number[],
	profiles: readonly P[],
	threshold = VOICE_MATCH_THRESHOLD
) => separated(embedding, profiles, threshold, VOICE_MATCH_MARGIN);

export const recognise = <P extends VoiceProfile>(
	embedding: readonly number[],
	profiles: readonly P[]
) => separated(embedding, profiles, VOICE_AUTO_MATCH_THRESHOLD, VOICE_AUTO_MATCH_MARGIN);
