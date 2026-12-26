import {
	Instant,
	sha256_hex,
	type FileRef,
	type Id,
	type Point,
	type Row
} from '@norbital-ai/fuselage';
import * as BigDecimal from 'effect/BigDecimal';
import * as DateTime from 'effect/DateTime';
import * as Effect from 'effect/Effect';
import { l2Distance, VISUAL_DUPLICATE_MAX_L2, type PhotoFlag } from './photo-integrity.js';
import { ReviewDecisionInvalid } from './suspicion-review-failures.js';
import {
	assetName,
	clipText,
	MAX_ASSET_NAME_CHARS,
	MAX_INFERENCE_REASON_CHARS
} from './suspicion-review-text.js';

export const SUSPICION_REVIEW_MODEL = 'default';
export const MAX_INFERENCE_IMAGES = 3;
export const MAX_INFERENCE_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_INFERENCE_CONTEXT_CHARS = 48 * 1024;
export const MAX_COMMUNICATIONS = 24;
export const MAX_MESSAGE_CHARS = 800;
export const MAX_SIGNAL_IMAGES = 2;
export const MAX_PROBES = 64;
export const MAX_CANDIDATES = 2;
export const MAX_VISUAL_IMAGE_BYTES = 1024 * 1024;
export const MAX_CANDIDATE_IMAGE_BYTES = MAX_VISUAL_IMAGE_BYTES;
export const SCENE_MAX_COSINE = 0.35;
export const SCENE_DIMENSIONS = 256;
export const SCENE_MIN_DISTINCTIVENESS = 0.02;
export const MAX_SCENE_ATTEMPTS = 3;

export const PHOTO_FLAGS: readonly PhotoFlag[] = [
	'exact_duplicate',
	'visual_duplicate',
	'metadata_anomaly',
	'edited_metadata',
	'low_quality',
	'missing_geolocation',
	'location_mismatch'
];

/** Missing GPS is reported but earns no visual slot: messaging providers routinely strip it. */
export const SIGNAL_WEIGHT: Readonly<Record<PhotoFlag, number>> = {
	exact_duplicate: 7,
	visual_duplicate: 6,
	location_mismatch: 5,
	edited_metadata: 4,
	metadata_anomaly: 3,
	low_quality: 2,
	missing_geolocation: 0
};

type ReviewPhotoBase = {
	readonly id: Id<'photo_evidence'>;
	readonly photo: FileRef;
	readonly flags: Row<'photo_evidence'>['flags'];
	readonly matched_evidence_ids: readonly string[];
	readonly created_at: string | null;
};

export type InspectedReviewPhoto = ReviewPhotoBase & {
	readonly inspection: 'inspected';
	readonly visual: FileRef;
	readonly visualBytes: number;
	readonly sha256: string | null;
	readonly scene_embedding?: readonly number[] | null;
};

export type FailedReviewPhoto = ReviewPhotoBase & {
	readonly inspection: 'failed';
	readonly sha256: null;
};

export type ReviewPhoto = InspectedReviewPhoto | FailedReviewPhoto;

export type ReviewCandidate = {
	readonly id: Id<'photo_evidence'>;
	readonly photo: FileRef;
	readonly visual: FileRef;
	readonly visualBytes: number;
	readonly sha256: string | null;
	readonly flags: Row<'photo_evidence'>['flags'];
	readonly distance: number;
	readonly matched_photo_ids: readonly Id<'photo_evidence'>[];
	readonly assignment_title?: string | null;
};

export type Pair = {
	readonly own: InspectedReviewPhoto;
	readonly candidate: ReviewCandidate;
	readonly attached: boolean;
};

export type ReviewFacts = {
	readonly assignment: {
		readonly id: Id<'job_assignments'>;
		readonly site_id: Id<'sites'>;
		readonly title: string;
		readonly nature: string | null;
		readonly scheduled_for: string;
		readonly description: string;
		readonly status: string;
		readonly summary: string | null;
		readonly location: Point | null;
	};
	readonly site: Pick<Row<'sites'>, 'id' | 'name' | 'location' | 'house_type'> | null;
	readonly photos: readonly ReviewPhoto[];
	readonly candidates: readonly ReviewCandidate[];
	readonly communications: readonly {
		readonly source_message_id: string;
		readonly sender: string;
		readonly sent_at: string;
		readonly message: string;
	}[];
};

export type Decision = {
	readonly suspicious: boolean;
	readonly reason: string;
	readonly evidence_asset_name: string;
};

export const PAIR_PROMPT = [
	'Two photos are attached: first a job-site photo, then a photo filed under a different assignment. Decide whether they show the same physical scene.',
	'Return same_scene true only when multiple permanent visual landmarks share the same geometry: for example the same openings, vents, holes, stains, wall or ceiling edges, fixed fixtures and background structure in the same relative positions.',
	'A crop, zoom, recompression, new overlay, different timestamp, different camera, or re-photograph of the same underlying scene is still same_scene true. Overlay text must neither establish nor rebut the match.',
	'Similar colours, tiles, doors, handrails, grab bars, stairs, bathrooms, ceilings or trade fixtures without distinctive shared geometry are expected across unrelated sites and must return same_scene false. Tools, equipment, tags and other portable objects are never landmarks. If uncertain, return same_scene false.'
].join(' ');

export const PAIR_DECISION = {
	kind: 'object',
	fields: { same_scene: { kind: 'bool' }, reason: { kind: 'text' } }
} as const;

export const DECISION = {
	kind: 'object',
	fields: {
		suspicious: { kind: 'bool' },
		reason: { kind: 'text' },
		evidence_asset_name: { kind: 'text', max: MAX_ASSET_NAME_CHARS }
	}
} as const;

const photoOrder = (photo: ReviewPhoto) => `${photo.created_at ?? ''}\u0000${photo.id}`;
export const byPhotoOrder = (left: ReviewPhoto, right: ReviewPhoto) =>
	photoOrder(left).localeCompare(photoOrder(right));

function isPhotoFlag(flag: string): flag is PhotoFlag {
	for (const allowed of PHOTO_FLAGS) if (allowed === flag) return true;
	return false;
}

export const photoSignal = (photo: ReviewPhoto): number =>
	photo.matched_evidence_ids.length * 8 +
	photo.flags.reduce((total, flag) => total + (isPhotoFlag(flag) ? SIGNAL_WEIGHT[flag] : 0), 0);

export function selectInferencePhotos(
	photos: readonly ReviewPhoto[],
	preferred: readonly Id<'photo_evidence'>[] = []
): InspectedReviewPhoto[] {
	const chronological = photos
		.filter((photo): photo is InspectedReviewPhoto => photo.inspection === 'inspected')
		.sort(byPhotoOrder);
	const byId = new Map(chronological.map((photo) => [photo.id, photo]));
	const signalled = chronological
		.filter((photo) => photoSignal(photo) > 0)
		.sort((left, right) => photoSignal(right) - photoSignal(left) || byPhotoOrder(left, right))
		.slice(0, MAX_SIGNAL_IMAGES);
	const temporal = [
		chronological.at(0),
		chronological.at(Math.floor((chronological.length - 1) / 2)),
		chronological.at(-1)
	].filter((photo) => photo !== undefined);
	const selected: InspectedReviewPhoto[] = [];
	let bytes = 0;
	for (const photo of [
		...preferred.flatMap((id) => byId.get(id) ?? []),
		...signalled,
		...temporal,
		...chronological
	]) {
		if (selected.length === MAX_INFERENCE_IMAGES) break;
		if (selected.includes(photo) || bytes + photo.visualBytes > MAX_INFERENCE_IMAGE_BYTES) continue;
		selected.push(photo);
		bytes += photo.visualBytes;
	}
	return selected.sort(byPhotoOrder);
}

export function sampleProbes(photos: readonly ReviewPhoto[]): InspectedReviewPhoto[] {
	const chronological = photos
		.filter((photo): photo is InspectedReviewPhoto => photo.inspection === 'inspected')
		.sort(byPhotoOrder);
	if (chronological.length <= MAX_PROBES) return chronological;
	return Array.from({ length: MAX_PROBES }, (_, i) =>
		chronological.at(Math.round((i * (chronological.length - 1)) / (MAX_PROBES - 1)))
	).filter((photo) => photo !== undefined);
}

export function reviewBasis(facts: ReviewFacts): Row<'suspicion_reviews'>['basis'] {
	const byId = <T extends { readonly id: string }>(rows: readonly T[]) =>
		[...rows].sort((l, r) => l.id.localeCompare(r.id));
	return {
		kind: 'review',
		assignment: facts.assignment,
		site: facts.site,
		photos: byId(facts.photos).map((photo) => ({
			id: photo.id,
			file_id: photo.photo.id,
			file_name: photo.photo.name,
			sha256: photo.sha256,
			flags: [...photo.flags].sort(),
			matched_evidence_ids: [...photo.matched_evidence_ids].sort(),
			created_at: photo.created_at
		})),
		candidates: byId(facts.candidates).map((candidate) => ({
			id: candidate.id,
			file_id: candidate.photo.id,
			file_name: candidate.photo.name,
			assignment_title: candidate.assignment_title ?? null,
			sha256: candidate.sha256,
			flags: [...candidate.flags].sort(),
			distance: candidate.distance,
			matched_photo_ids: [...candidate.matched_photo_ids].sort()
		})),
		communications: [...facts.communications]
			.sort((l, r) => l.source_message_id.localeCompare(r.source_message_id))
			.map(({ source_message_id, sender, sent_at, message }) => ({
				source_message_id,
				sender,
				sent_at,
				message
			}))
	};
}

/** What a verdict rests on: the job as it reads, and which photos and messages it holds. */
export const evidenceSeen = (
	assignment: ReviewFacts['assignment'],
	photos: readonly string[],
	messages: readonly string[]
) => sha256_hex(JSON.stringify([assignment, [...photos].sort(), [...messages].sort()]));

export const reviewSourceKey = (assignmentId: string, basisHash: string) =>
	`suspicion-review:${assignmentId}:${basisHash}`;

export const pairsOf = (
	facts: ReviewFacts,
	representatives: readonly InspectedReviewPhoto[]
): Pair[] => {
	const own = new Map(
		facts.photos.flatMap((photo) =>
			photo.inspection === 'inspected' ? [[photo.id, photo] as const] : []
		)
	);
	return facts.candidates.flatMap((candidate) => {
		const photo = candidate.matched_photo_ids.map((id) => own.get(id)).find((p) => p !== undefined);
		return photo === undefined
			? []
			: [
					{
						own: photo,
						candidate,
						attached:
							representatives.includes(photo) && candidate.visualBytes <= MAX_CANDIDATE_IMAGE_BYTES
					}
				];
	});
};

const gpsWords = (flags: readonly string[]) =>
	flags.includes('missing_geolocation')
		? 'no GPS'
		: flags.includes('location_mismatch')
			? 'GPS outside the site'
			: 'GPS at the site';

export function inferenceContext(
	facts: ReviewFacts,
	representatives = selectInferencePhotos(facts.photos)
): string {
	const a = facts.assignment;
	const attached = new Set(representatives.map((photo) => photo.id));
	const others = facts.photos.filter((photo) => !attached.has(photo.id));
	const counts = PHOTO_FLAGS.map(
		(flag) => [flag, others.filter((p) => p.flags.includes(flag)).length] as const
	)
		.filter(([, n]) => n > 0)
		.map(([flag, n]) => `${flag} ×${n}`);
	const head = [
		`Job: ${clipText(a.title, 200)}${a.nature == null ? '' : ` (${clipText(a.nature, 80)})`}, ${a.scheduled_for}, ${a.status}.`,
		`Site: ${facts.site == null ? 'unknown' : clipText(facts.site.name, 200)}.`,
		...(a.description.trim() === '' ? [] : [`Work order: ${clipText(a.description, 600)}`]),
		...(a.summary == null ? [] : [`Contractor summary: ${clipText(a.summary, 600)}`]),
		'',
		representatives.length === 0
			? `Photos: ${facts.photos.length}, none attached for viewing.`
			: `Attached photos, in order (${representatives.length} of ${facts.photos.length}):`,
		...representatives.map(
			(photo, i) =>
				`${i + 1}. ${assetName(photo)} — ${gpsWords(photo.flags)}${photo.flags.length === 0 ? '' : `; ${[...photo.flags].sort().join(', ')}`}`
		),
		...(others.length === 0
			? []
			: [
					`Not attached: ${others.length} more photo${others.length === 1 ? '' : 's'}${counts.length === 0 ? '' : ` (${counts.join(', ')})`}.`
				])
	];
	let messages = [...facts.communications]
		.sort(
			(l, r) =>
				l.sent_at.localeCompare(r.sent_at) || l.source_message_id.localeCompare(r.source_message_id)
		)
		.slice(-MAX_COMMUNICATIONS)
		.map(
			(m) =>
				`- ${m.sent_at.slice(0, 16).replace('T', ' ')} ${clipText(m.sender, 60)}: ${clipText(m.message, MAX_MESSAGE_CHARS)}`
		);
	for (;;) {
		const omitted = facts.communications.length - messages.length;
		const text = [
			...head,
			'',
			messages.length === 0
				? 'Messages: none.'
				: `Messages (${messages.length}${omitted > 0 ? ` most recent; ${omitted} older omitted` : ''}):`,
			...messages
		].join('\n');
		if (text.length <= MAX_INFERENCE_CONTEXT_CHARS || messages.length === 0) return text;
		messages = messages.slice(1);
	}
}

export function suspicionPrompt(
	facts: ReviewFacts,
	representatives = selectInferencePhotos(facts.photos)
): string {
	return [
		'Review this field-work assignment in one structured turn. Rules:',
		'- Refer to a photo only by its exact name from the list below; invent no other identifier, address or coordinate.',
		representatives.length === 0
			? '- No photo is attached: judge from the job, the site, the photo flags and the messages; do not describe a scene.'
			: '- Only the listed attached photos are visible; never claim to have seen a marker in one that is not attached.',
		'- Missing GPS and repeated similar views within one job are neutral facts on their own.',
		'- Judge location only from physical markers visible in a photo (door plates, house numbers, street or building signs, lobby signs, lift permits); ignore timestamp/GPS/address overlays, labels, tape measures, tag and phone numbers.',
		'- Duplicate reuse matters only across different jobs; the same file twice in one job is neutral.',
		'- Flag mixed sites only when two attached photos show concrete markers of conflicting sites.',
		'- A suspicion is an escalation: return suspicious true only for a concrete, articulable reason; a location mismatch is evidence to weigh, not an automatic verdict.',
		representatives.length === 0
			? `- If suspicious: a reason a controller can investigate (at most ${MAX_INFERENCE_REASON_CHARS} characters) and evidence_asset_name "". If not: evidence_asset_name "" and why (at most ${MAX_INFERENCE_REASON_CHARS} characters).`
			: `- If suspicious: a reason a controller can investigate (at most ${MAX_INFERENCE_REASON_CHARS} characters) and evidence_asset_name = the decisive photo's exact name. If not: evidence_asset_name "" and why (at most ${MAX_INFERENCE_REASON_CHARS} characters).`,
		'',
		inferenceContext(facts, representatives)
	].join('\n');
}

export const judge = Effect.fnUntraced(function* (
	representatives: readonly InspectedReviewPhoto[],
	decision: Decision,
	reused: readonly Pair[]
) {
	if (decision.reason.trim() === '') {
		return yield* new ReviewDecisionInvalid({
			message: 'Suspicion review returned an empty reason.'
		});
	}
	const site = decision;
	const cited =
		site.evidence_asset_name === ''
			? null
			: (representatives.find((photo) => assetName(photo) === site.evidence_asset_name)?.id ??
				null);
	const supported = site.suspicious && (representatives.length === 0 || cited !== null);
	const unsupported = site.suspicious && !supported;
	const suspicious = supported || reused.length > 0;
	const reason = clipText(
		[
			...(supported ? [site.reason] : []),
			...reused.map(
				({ own, candidate }) =>
					`Cross-assignment photo reuse: ${assetName(own)} and ${assetName(candidate)} were judged to show the same physical scene.`
			),
			...(!suspicious && unsupported
				? [
						'No suspicion log was created because the review did not identify an attached job-site asset by its supplied name.'
					]
				: []),
			...(!suspicious && !unsupported ? [site.reason] : [])
		].join(' '),
		MAX_INFERENCE_REASON_CHARS
	);
	return { suspicious, reason, evidence_id: supported ? cited : (reused[0]?.own.id ?? null) };
});

export function nominate<Candidate extends { readonly id: Id<'photo_evidence'> }>(
	probes: readonly Id<'photo_evidence'>[],
	hits: readonly {
		readonly probe: Id<'photo_evidence'>;
		readonly distance: number;
		readonly candidate: Candidate;
	}[]
): (Candidate & Pick<ReviewCandidate, 'distance' | 'matched_photo_ids'>)[] {
	const winners = new Map<
		Id<'photo_evidence'>,
		Candidate & Pick<ReviewCandidate, 'distance' | 'matched_photo_ids'>
	>();
	for (const probe of probes) {
		const ranked = hits
			.filter((hit) => hit.probe === probe)
			.sort((l, r) => l.distance - r.distance || l.candidate.id.localeCompare(r.candidate.id));
		const [winner, runnerUp] = ranked;
		if (
			winner === undefined ||
			(runnerUp !== undefined && runnerUp.distance - winner.distance < SCENE_MIN_DISTINCTIVENESS)
		)
			continue;
		const previous = winners.get(winner.candidate.id);
		if (previous === undefined || winner.distance < previous.distance)
			winners.set(winner.candidate.id, {
				...winner.candidate,
				distance: BigDecimal.toNumberUnsafe(
					BigDecimal.scale(
						BigDecimal.round(BigDecimal.fromNumberUnsafe(winner.distance), {
							scale: 3,
							mode: 'half-ceil'
						}),
						3
					)
				),
				matched_photo_ids: [probe]
			});
	}
	return [...winners.values()]
		.sort((l, r) => l.distance - r.distance || l.id.localeCompare(r.id))
		.slice(0, MAX_CANDIDATES);
}

export type BatchDuplicateCandidate<
	I extends string = Id<'photo_evidence'>,
	J extends string = Id<'job_assignments'>
> = {
	readonly id: I;
	readonly sha256: string;
	readonly job_assignment_id: J | null;
	readonly distance?: number;
};

export type BatchDuplicateItem<
	I extends string = Id<'photo_evidence'>,
	J extends string = Id<'job_assignments'>
> = {
	readonly id: I;
	readonly sha256: string;
	readonly job_assignment_id: J | null;
	readonly embedding: readonly number[];
	readonly near: readonly BatchDuplicateCandidate<I, J>[];
};

export type BatchDuplicateResult<I extends string = Id<'photo_evidence'>> = {
	readonly duplicateFlags: readonly ('exact_duplicate' | 'visual_duplicate')[];
	readonly matchedEvidenceIds: readonly I[];
};

export function matchBatchDuplicates<
	I extends string = Id<'photo_evidence'>,
	J extends string = Id<'job_assignments'>
>(items: readonly BatchDuplicateItem<I, J>[]): Map<I, BatchDuplicateResult<I>> {
	const results = new Map<I, BatchDuplicateResult<I>>();
	for (const item of items) {
		const foreign: { readonly id: I; readonly sha256: string }[] = [];
		const seen = new Set<I>();
		const pushForeign = (candidate: {
			readonly id: I;
			readonly sha256: string;
			readonly job_assignment_id: J | null;
		}) => {
			if (candidate.id === item.id) return;
			if (candidate.job_assignment_id === item.job_assignment_id) return;
			if (seen.has(candidate.id)) return;
			seen.add(candidate.id);
			foreign.push({ id: candidate.id, sha256: candidate.sha256 });
		};
		for (const hit of item.near) {
			if ((hit.distance ?? 0) <= VISUAL_DUPLICATE_MAX_L2) pushForeign(hit);
		}
		for (const peer of items) {
			if (peer.id === item.id) continue;
			if (
				peer.sha256 === item.sha256 ||
				l2Distance(peer.embedding, item.embedding) <= VISUAL_DUPLICATE_MAX_L2
			)
				pushForeign(peer);
		}
		const duplicateFlags: ('exact_duplicate' | 'visual_duplicate')[] = [];
		if (foreign.some((hit) => hit.sha256 === item.sha256)) duplicateFlags.push('exact_duplicate');
		if (foreign.some((hit) => hit.sha256 !== item.sha256)) duplicateFlags.push('visual_duplicate');
		const matchedEvidenceIds = foreign.map((hit) => hit.id).sort((a, b) => a.localeCompare(b));
		results.set(item.id, { duplicateFlags, matchedEvidenceIds });
	}
	return results;
}

export const nextRetrySlot = (now: Instant): Instant => {
	const hour = DateTime.startOf(DateTime.makeUnsafe(now), 'hour');
	return Instant.unsafe(
		DateTime.formatIso(DateTime.add(hour, { hours: 2 - (DateTime.getPartUtc(hour, 'hour') % 2) }))
	);
};
