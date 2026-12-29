// Direct-import formal verification of suspicion photo budgets, probe sampling, retry slots, and prompt/basis assembly.
import {
	assetName,
	byPhotoOrder,
	clipText,
	inferenceContext,
	MAX_INFERENCE_IMAGE_BYTES,
	MAX_INFERENCE_IMAGES,
	nextRetrySlotIso,
	pairsOf,
	reviewBasis,
	reviewSourceKey,
	sampleProbes,
	selectInferencePhotos,
	suspicionPrompt,
	type InspectedReviewPhoto,
	type ReviewFacts,
	type ReviewFileLike
} from './+service.ts';

type SizeMode = 'small' | 'oversized_signalled';
type HourSlot = '00:15' | '01:00' | '02:00' | '23:45';

let sizeMode: SizeMode = 'small';
let hourSlot: HourSlot = '01:00';

export function setBudgetAndRetryCase(size: SizeMode, slot: HourSlot) {
	sizeMode = size;
	hourSlot = slot;
}

/** `selectInferencePhotos` obeys count/byte ceilings, skips failed inspections, and prioritizes signalled photos. */
export function inferencePhotoBudgetAndPriority() {
	const bigBytes = sizeMode === 'oversized_signalled' ? MAX_INFERENCE_IMAGE_BYTES + 1 : 500_000;
	const photos = [
		{
			id: 'a1',
			inspection: 'inspected' as const,
			visualBytes: 500_000,
			flags: [],
			matched_evidence_ids: [],
			created_at: '2026-12-28T01:00:00Z'
		},
		{
			id: 'a2',
			inspection: 'inspected' as const,
			visualBytes: bigBytes,
			flags: ['exact_duplicate'],
			matched_evidence_ids: ['other'],
			created_at: '2026-12-28T02:00:00Z'
		},
		{
			id: 'a3',
			inspection: 'failed' as const,
			flags: ['exact_duplicate'],
			matched_evidence_ids: ['other'],
			created_at: '2026-12-28T03:00:00Z'
		},
		{
			id: 'a4',
			inspection: 'inspected' as const,
			visualBytes: 500_000,
			flags: [],
			matched_evidence_ids: [],
			created_at: '2026-12-28T04:00:00Z'
		},
		{
			id: 'a5',
			inspection: 'inspected' as const,
			visualBytes: 500_000,
			flags: [],
			matched_evidence_ids: [],
			created_at: '2026-12-28T05:00:00Z'
		}
	];
	const picked = selectInferencePhotos(photos);
	const totalBytes = picked.reduce((acc, p) => acc + p.visualBytes, 0);
	if (picked.length > MAX_INFERENCE_IMAGES || totalBytes > MAX_INFERENCE_IMAGE_BYTES) return false;
	if (picked.some((p) => p.id === 'a3')) return false;
	const hasSignalled = picked.some((p) => p.id === 'a2');
	if (sizeMode === 'small' && !hasSignalled) return false;
	if (sizeMode === 'oversized_signalled' && hasSignalled) return false;
	const probes = sampleProbes(photos);
	if (probes.length !== 4 || probes.some((p) => p.id === 'a3')) return false;
	const first = picked[0];
	const last = picked[picked.length - 1];
	return first === undefined || last === undefined || byPhotoOrder(first, last) <= 0;
}

/** Retry slots land strictly in the future on an even UTC hour boundary, and review prompt/basis/pairs stay consistent. */
export function retrySlotAndContextSound() {
	const nowIso = `2026-12-28T${hourSlot}:00.000Z`;
	const next = nextRetrySlotIso(nowIso);
	const nextDate = new Date(next);
	if (nextDate.getTime() <= Date.parse(nowIso)) return false;
	if (
		nextDate.getUTCMinutes() !== 0 ||
		nextDate.getUTCSeconds() !== 0 ||
		nextDate.getUTCHours() % 2 !== 0
	) {
		return false;
	}
	const photo: InspectedReviewPhoto<string, ReviewFileLike> = {
		id: 'p1',
		photo: { id: 'f1', name: 'door.jpg', mime: 'image/jpeg' },
		visual: { id: 'f1', name: 'door.jpg', mime: 'image/jpeg' },
		visualBytes: 1000,
		sha256: 'abc',
		flags: ['low_quality'],
		matched_evidence_ids: [],
		created_at: nowIso,
		inspection: 'inspected'
	};
	const facts: ReviewFacts<string, string, string, ReviewFileLike> = {
		assignment: {
			id: 'job1',
			site_id: 'site1',
			title: 'Door check',
			nature: null,
			scheduled_for: '2026-12-28',
			description: 'Check door',
			status: 'completed',
			summary: null,
			location: null
		},
		site: { id: 'site1', name: 'Blk 10', location: null, house_type: null },
		photos: [photo],
		candidates: [
			{
				id: 'p2',
				photo: { id: 'f2', name: 'other.jpg', mime: 'image/jpeg' },
				visual: { id: 'f2', name: 'other.jpg', mime: 'image/jpeg' },
				visualBytes: 1000,
				sha256: 'def',
				flags: [],
				distance: 0.1,
				matched_photo_ids: ['p1']
			}
		],
		communications: [{ source_message_id: 'm1', sender: 'Ali', sent_at: nowIso, message: 'Done' }]
	};
	const basis = reviewBasis(facts);
	const pairs = pairsOf(facts, [photo]);
	const ctxText = inferenceContext(facts, [photo]);
	const promptText = suspicionPrompt(facts, [photo]);
	return (
		basis.kind === 'review' &&
		reviewSourceKey('job1', 'hash') === 'suspicion-review:job1:hash' &&
		pairs.length === 1 &&
		pairs[0]?.attached === true &&
		assetName(photo) === 'door.jpg' &&
		clipText('0123456789abcdef', 14).endsWith('[clipped]') &&
		ctxText.includes('door.jpg') &&
		promptText.includes('Review this field-work assignment')
	);
}
