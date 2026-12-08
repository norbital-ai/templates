/**
 * 512-d ArcFace embedding math, quality-weighted fusion, curated multi-template bank selection,
 * and 1:N gallery matching with second-best impostor margin enforcement.
 */
import { Option, Schema } from 'effect';
import {
	ARCFACE_EMBEDDING_DIM,
	ARCFACE_MODEL_ID,
	KIOSK_IMPOSTOR_MARGIN,
	KIOSK_MATCH_MIN_SIMILARITY
} from './config.js';

const FaceTemplateBankSchema = Schema.Struct({
	model: Schema.String,
	vectors: Schema.Array(
		Schema.Struct({
			tag: Schema.String,
			embedding: Schema.Array(Schema.Number),
			quality: Schema.Number
		})
	)
});

export type FaceTemplateVector = Readonly<{
	tag: string;
	embedding: readonly number[];
	quality: number;
}>;

export type FaceTemplateBank = Readonly<{
	model: string;
	vectors: readonly FaceTemplateVector[];
}>;

/** Unit-length L2 normalization; returns empty array if unusable. */
export const l2Normalize = (vector: readonly number[]): number[] => {
	let sumSq = 0;
	for (const value of vector) {
		if (!Number.isFinite(value)) return [];
		sumSq += value * value;
	}
	const norm = Math.sqrt(sumSq);
	if (!Number.isFinite(norm) || norm <= 1e-12) return [];
	return vector.map((value) => value / norm);
};

/** Cosine similarity in [-1, 1]; NaN when vectors are empty or mismatched. */
export const cosineSimilarity = (left: readonly number[], right: readonly number[]): number => {
	if (left.length === 0 || left.length !== right.length) return Number.NaN;
	let dot = 0;
	let leftNorm = 0;
	let rightNorm = 0;
	for (let i = 0; i < left.length; i += 1) {
		const a = left[i];
		const b = right[i];
		if (a === undefined || b === undefined) return Number.NaN;
		dot += a * b;
		leftNorm += a * a;
		rightNorm += b * b;
	}
	const denom = Math.sqrt(leftNorm * rightNorm);
	return Number.isFinite(denom) && denom > 1e-12 ? dot / denom : Number.NaN;
};

/** Cosine distance (`1 - cosineSimilarity`) in [0, 2]; NaN when unusable. */
export const faceDistance = (left: readonly number[], right: readonly number[]): number => {
	const sim = cosineSimilarity(left, right);
	return Number.isFinite(sim) ? 1 - sim : Number.NaN;
};

/** Plain unweighted mean embedding, L2-normalized. */
export const meanEmbedding = (vectors: ReadonlyArray<readonly number[]>): number[] =>
	weightedMeanEmbedding(vectors.map((embedding) => ({ embedding, quality: 1 })));

/** Quality-weighted mean embedding, L2-normalized (favors sharpest, best-lit frames). */
export const weightedMeanEmbedding = (
	items: ReadonlyArray<Readonly<{ embedding: readonly number[]; quality: number }>>
): number[] => {
	const dim = items[0]?.embedding.length ?? 0;
	if (dim === 0) return [];
	const acc = new Array<number>(dim).fill(0);
	let totalWeight = 0;
	for (const item of items) {
		if (item.embedding.length !== dim) continue;
		const w = Math.max(0.05, Number.isFinite(item.quality) ? item.quality : 0.5);
		totalWeight += w;
		for (let i = 0; i < dim; i += 1) acc[i] = (acc[i] ?? 0) + (item.embedding[i] ?? 0) * w;
	}
	if (totalWeight <= 0) return [];
	return l2Normalize(acc.map((v) => v / totalWeight));
};

/**
 * Curates a compact multi-template prototype bank (up to 8 vectors) from circular enrollment shots:
 * - Always includes the quality-weighted frontal anchor (`frontal`).
 * - Adds up to 5 maximally diverse / high-quality directional prototypes from the 360° sweep
 *   (greedy farthest-point selection in embedding space weighted by frame quality).
 * - Adds up to 2 prototypes from an optional second appearance pass (e.g. without spectacles).
 */
export const buildFaceTemplateBank = (input: {
	readonly frontalShots: ReadonlyArray<Readonly<{ embedding: readonly number[]; quality: number }>>;
	readonly sweepShots: ReadonlyArray<
		Readonly<{ tag: string; embedding: readonly number[]; quality: number }>
	>;
	readonly secondaryShots?: ReadonlyArray<
		Readonly<{ tag: string; embedding: readonly number[]; quality: number }>
	>;
	readonly model?: string;
}): Readonly<{ primary: number[]; bank: FaceTemplateBank }> => {
	const model = input.model ?? ARCFACE_MODEL_ID;
	const primary = weightedMeanEmbedding(input.frontalShots);
	const frontalQuality =
		input.frontalShots.length > 0 ? Math.max(...input.frontalShots.map((s) => s.quality)) : 0;
	const selected: FaceTemplateVector[] =
		primary.length === ARCFACE_EMBEDDING_DIM
			? [{ tag: 'frontal', embedding: primary, quality: Math.round(frontalQuality * 1000) / 1000 }]
			: [];

	const pickDiverse = (
		pool: ReadonlyArray<Readonly<{ tag: string; embedding: readonly number[]; quality: number }>>,
		limit: number
	) => {
		const remaining = pool
			.map((item) => ({
				tag: item.tag,
				embedding: l2Normalize(item.embedding),
				quality: Math.round(item.quality * 1000) / 1000
			}))
			.filter((item) => item.embedding.length === ARCFACE_EMBEDDING_DIM);

		for (let step = 0; step < limit && remaining.length > 0; step += 1) {
			let bestIdx = -1;
			let bestScore = -Infinity;
			for (let i = 0; i < remaining.length; i += 1) {
				const candidate = remaining[i];
				if (candidate === undefined) continue;
				const maxSim =
					selected.length === 0
						? 0
						: Math.max(...selected.map((s) => cosineSimilarity(candidate.embedding, s.embedding)));
				// Balance new angle/appearance diversity (1 - maxSim) with frame sharpness/quality.
				const score = (1 - maxSim) * 0.65 + candidate.quality * 0.35;
				if (score > bestScore) {
					bestScore = score;
					bestIdx = i;
				}
			}
			if (bestIdx < 0) break;
			const [picked] = remaining.splice(bestIdx, 1);
			if (picked !== undefined) selected.push(picked);
		}
	};

	pickDiverse(input.sweepShots, 5);
	if (input.secondaryShots && input.secondaryShots.length > 0) {
		const altFrontal = weightedMeanEmbedding(input.secondaryShots);
		if (altFrontal.length === ARCFACE_EMBEDDING_DIM) {
			const q = Math.max(...input.secondaryShots.map((s) => s.quality));
			selected.push({
				tag: 'alt_mean',
				embedding: altFrontal,
				quality: Math.round(q * 1000) / 1000
			});
		}
		pickDiverse(input.secondaryShots, 1);
	}

	const fallbackPrimary =
		primary.length === ARCFACE_EMBEDDING_DIM ? primary : [...(selected[0]?.embedding ?? [])];
	return {
		primary: fallbackPrimary,
		bank: { model, vectors: selected }
	};
};

export type GalleryHolder<ID extends string = string> = Readonly<{
	id: ID;
	name: string;
	face_embedding?: readonly number[] | null | undefined;
	face_templates?: unknown;
}>;

export type GalleryMatchResult<ID extends string = string> =
	| Readonly<{ _tag: 'match'; id: ID; name: string; score: number; margin: number }>
	| Readonly<{ _tag: 'ambiguous'; bestScore: number; margin: number }>
	| Readonly<{ _tag: 'unknown'; bestScore: number }>;

const extractBankVectors = (
	holder: GalleryHolder,
	expectedModel: string
): readonly (readonly number[])[] => {
	const out: (readonly number[])[] = [];
	const decoded = Schema.decodeUnknownOption(FaceTemplateBankSchema)(holder.face_templates);
	if (Option.isSome(decoded) && decoded.value.model === expectedModel) {
		for (const entry of decoded.value.vectors) {
			if (
				entry.embedding.length === ARCFACE_EMBEDDING_DIM &&
				entry.embedding.every((v) => Number.isFinite(v))
			) {
				out.push(entry.embedding);
			}
		}
	}
	if (
		out.length === 0 &&
		holder.face_embedding != null &&
		holder.face_embedding.length === ARCFACE_EMBEDDING_DIM
	) {
		out.push(holder.face_embedding);
	}
	return out;
};

/**
 * 1:N gallery matching with multi-template top-2 fusion and impostor margin verification.
 * Fuses each holder's best matching prototype (65%) with their top-2 average (35%) so a single
 * outlier template cannot cause a false accept while valid pose/glasses variations score high.
 */
export const matchFaceGallery = <ID extends string>(
	probe: readonly number[],
	holders: ReadonlyArray<GalleryHolder<ID>>,
	options?: Readonly<{
		minSimilarity?: number;
		minMargin?: number;
		model?: string;
	}>
): GalleryMatchResult<ID> => {
	const minSimilarity = options?.minSimilarity ?? KIOSK_MATCH_MIN_SIMILARITY;
	const minMargin = options?.minMargin ?? KIOSK_IMPOSTOR_MARGIN;
	const expectedModel = options?.model ?? ARCFACE_MODEL_ID;
	const normProbe = l2Normalize(probe);
	if (normProbe.length !== ARCFACE_EMBEDDING_DIM) return { _tag: 'unknown', bestScore: 0 };

	let best: { id: ID; name: string; score: number } | null = null;
	let secondScore = -1;
	let evaluatedCount = 0;

	for (const holder of holders) {
		const templates = extractBankVectors(holder, expectedModel);
		if (templates.length === 0) continue;
		evaluatedCount += 1;
		let top1 = -1;
		let top2 = -1;
		for (const vec of templates) {
			const sim = cosineSimilarity(normProbe, vec);
			if (!Number.isFinite(sim)) continue;
			if (sim > top1) {
				top2 = top1;
				top1 = sim;
			} else if (sim > top2) {
				top2 = sim;
			}
		}
		if (top1 < 0) continue;
		const fused = top2 >= 0 ? top1 * 0.65 + ((top1 + top2) / 2) * 0.35 : top1;
		if (best === null || fused > best.score) {
			if (best !== null) secondScore = Math.max(secondScore, best.score);
			best = { id: holder.id, name: holder.name, score: fused };
		} else if (fused > secondScore) {
			secondScore = fused;
		}
	}

	if (best === null || best.score < minSimilarity) {
		return { _tag: 'unknown', bestScore: Math.max(0, best?.score ?? 0) };
	}
	const margin = evaluatedCount >= 2 && secondScore >= 0 ? best.score - secondScore : 1;
	if (evaluatedCount >= 2 && margin < minMargin) {
		return { _tag: 'ambiguous', bestScore: best.score, margin };
	}
	return { _tag: 'match', id: best.id, name: best.name, score: best.score, margin };
};
