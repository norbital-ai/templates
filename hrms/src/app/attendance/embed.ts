/**
 * 512-d ArcFace embedding math, quality-weighted fusion, curated multi-template bank selection,
 * and 1:N gallery matching with second-best impostor margin enforcement.
 */
import { Option, Schema } from 'effect';
import {
	buildFaceTemplateBank,
	cosineSimilarity,
	l2Normalize,
	weightedMeanEmbedding
} from '../../service/face_enrollment/+service.js';
import {
	ARCFACE_EMBEDDING_DIM,
	ARCFACE_MODEL_ID,
	KIOSK_IMPOSTOR_MARGIN,
	KIOSK_MATCH_MIN_SIMILARITY
} from './config.js';

export { buildFaceTemplateBank, cosineSimilarity, l2Normalize, weightedMeanEmbedding };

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

export type GalleryHolder<ID extends string = string> = Readonly<{
	id: ID;
	name: string;
	face_templates?: unknown;
}>;

/** A holder's usable templates, decoded once when the gallery loads rather than at every frame. */
export type GalleryEntry<ID extends string = string> = Readonly<{
	id: ID;
	name: string;
	templates: readonly (readonly number[])[];
}>;

export type GalleryMatchResult<ID extends string = string> =
	| Readonly<{ _tag: 'match'; id: ID; name: string; score: number; margin: number }>
	| Readonly<{ _tag: 'ambiguous'; bestScore: number; margin: number }>
	| Readonly<{ _tag: 'unknown'; bestScore: number }>;

const bankVectors = (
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
	return out;
};

/** The enrolled holders' templates for one model, holders without any left out. */
export const prepareGallery = <ID extends string>(
	holders: ReadonlyArray<GalleryHolder<ID>>,
	model: string = ARCFACE_MODEL_ID
): readonly GalleryEntry<ID>[] =>
	holders.flatMap((holder) => {
		const templates = bankVectors(holder, model);
		return templates.length === 0 ? [] : [{ id: holder.id, name: holder.name, templates }];
	});

/**
 * 1:N gallery matching with multi-template top-2 fusion and impostor margin verification.
 * Fuses each holder's best matching prototype (65%) with their top-2 average (35%) so a single
 * outlier template cannot cause a false accept while valid pose/glasses variations score high.
 */
export const matchFaceGallery = <ID extends string>(
	probe: readonly number[],
	gallery: ReadonlyArray<GalleryEntry<ID>>
): GalleryMatchResult<ID> => {
	const normProbe = l2Normalize(probe);
	if (normProbe.length !== ARCFACE_EMBEDDING_DIM) return { _tag: 'unknown', bestScore: 0 };

	let best: { id: ID; name: string; score: number } | null = null;
	let secondScore = -1;
	let evaluatedCount = 0;

	for (const holder of gallery) {
		evaluatedCount += 1;
		let top1 = -1;
		let top2 = -1;
		for (const vec of holder.templates) {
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

	if (best === null || best.score < KIOSK_MATCH_MIN_SIMILARITY) {
		return { _tag: 'unknown', bestScore: Math.max(0, best?.score ?? 0) };
	}
	const margin = evaluatedCount >= 2 && secondScore >= 0 ? best.score - secondScore : 1;
	if (evaluatedCount >= 2 && margin < KIOSK_IMPOSTOR_MARGIN) {
		return { _tag: 'ambiguous', bestScore: best.score, margin };
	}
	return { _tag: 'match', id: best.id, name: best.name, score: best.score, margin };
};
