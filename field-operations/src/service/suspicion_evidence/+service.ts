// Pure zero-runtime-dep suspicion review evidence pair extraction and deduplication service.
import type { Id, Row } from '@norbital-ai/fuselage';

export type ReviewPairEvidence = {
	readonly id: string;
	readonly distance: number;
	readonly own: {
		readonly id: Id<'photo_evidence'>;
		readonly fileId: string;
		readonly fileName: string;
	};
	readonly candidate: {
		readonly id: Id<'photo_evidence'>;
		readonly fileId: string;
		readonly fileName: string;
		readonly assignmentTitle: string | null;
	};
};

export function reviewPairsFrom(
	bases: readonly Row<'suspicion_reviews'>['basis'][]
): ReviewPairEvidence[] {
	const seen = new Set<string>();
	const pairs: ReviewPairEvidence[] = [];
	for (const basis of bases) {
		const ownById = new Map(basis.photos.map((photo) => [photo.id, photo]));
		for (const candidate of basis.candidates) {
			for (const ownId of candidate.matched_photo_ids) {
				const key = `${ownId}:${candidate.id}`;
				if (seen.has(key)) continue;
				const own = ownById.get(ownId);
				if (own === undefined) continue;
				seen.add(key);
				pairs.push({
					id: key,
					distance: candidate.distance,
					own: {
						id: ownId,
						fileId: own.file_id,
						fileName: own.file_name ?? own.file_id
					},
					candidate: {
						id: candidate.id,
						fileId: candidate.file_id,
						fileName: candidate.file_name ?? candidate.file_id,
						assignmentTitle: candidate.assignment_title ?? null
					}
				});
			}
		}
	}
	return pairs;
}
