// Pure zero-runtime-dep suspicion policy, photo selection, candidate nomination, context building, and verdict service.
import type { FileRef, Id, Point, Row } from '@norbital-ai/fuselage';
import { PHOTO_FLAGS, photoSignalKernel } from '../photo_integrity/+service.ts';

export const MAX_INFERENCE_REASON_CHARS = 600;
export const MAX_ASSET_NAME_CHARS = 256;
export const MAX_INFERENCE_IMAGES = 3;
export const MAX_INFERENCE_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_SIGNAL_IMAGES = 2;
export const MAX_PROBES = 64;
export const MAX_CANDIDATES = 2;
export const SCENE_MIN_DISTINCTIVENESS = 0.02;

export const SUSPICION_REVIEW_MODEL = 'default';
export const MAX_INFERENCE_CONTEXT_CHARS = 48 * 1024;
export const MAX_COMMUNICATIONS = 24;
export const MAX_MESSAGE_CHARS = 800;
export const MAX_VISUAL_IMAGE_BYTES = 1024 * 1024;
export const MAX_CANDIDATE_IMAGE_BYTES = MAX_VISUAL_IMAGE_BYTES;
export const SCENE_MAX_COSINE = 0.35;
export const SCENE_DIMENSIONS = 256;
export const MAX_SCENE_ATTEMPTS = 3;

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

export const clipText = (value: string, maximum: number): string =>
	value.length <= maximum ? value : `${value.slice(0, maximum - 12)}…[clipped]`;

export type ReviewFileLike = {
	readonly id: string;
	readonly name: string;
	readonly mime: string;
};

export const assetName = (photo: { readonly photo: Pick<ReviewFileLike, 'name'> }): string =>
	clipText(photo.photo.name, MAX_ASSET_NAME_CHARS);

type PhotoSignalInput = Parameters<typeof photoSignalKernel>[0];

export type PolicyPhoto = PhotoSignalInput & {
	readonly id: string;
	readonly created_at: string | null;
	readonly inspection: 'inspected' | 'failed';
	readonly visualBytes?: number;
};

type ReviewPhotoBase<
	PId extends string = Id<'photo_evidence'>,
	F extends ReviewFileLike = FileRef
> = {
	readonly id: PId;
	readonly photo: F;
	readonly flags: Row<'photo_evidence'>['flags'];
	readonly matched_evidence_ids: readonly string[];
	readonly created_at: string | null;
};

export type InspectedReviewPhoto<
	PId extends string = Id<'photo_evidence'>,
	F extends ReviewFileLike = FileRef
> = ReviewPhotoBase<PId, F> & {
	readonly inspection: 'inspected';
	readonly visual: F;
	readonly visualBytes: number;
	readonly sha256: string | null;
	readonly scene_embedding?: readonly number[] | null;
};

export type FailedReviewPhoto<
	PId extends string = Id<'photo_evidence'>,
	F extends ReviewFileLike = FileRef
> = ReviewPhotoBase<PId, F> & {
	readonly inspection: 'failed';
	readonly sha256: null;
};

export type ReviewPhoto<
	PId extends string = Id<'photo_evidence'>,
	F extends ReviewFileLike = FileRef
> = InspectedReviewPhoto<PId, F> | FailedReviewPhoto<PId, F>;

export type ReviewCandidate<
	PId extends string = Id<'photo_evidence'>,
	F extends ReviewFileLike = FileRef
> = {
	readonly id: PId;
	readonly photo: F;
	readonly visual: F;
	readonly visualBytes: number;
	readonly sha256: string | null;
	readonly flags: Row<'photo_evidence'>['flags'];
	readonly distance: number;
	readonly matched_photo_ids: readonly PId[];
	readonly assignment_title?: string | null;
};

export type Pair<PId extends string = Id<'photo_evidence'>, F extends ReviewFileLike = FileRef> = {
	readonly own: InspectedReviewPhoto<PId, F>;
	readonly candidate: ReviewCandidate<PId, F>;
	readonly attached: boolean;
};

export type ReviewFacts<
	PId extends string = Id<'photo_evidence'>,
	JId extends string = Id<'job_assignments'>,
	SId extends string = Id<'sites'>,
	F extends ReviewFileLike = FileRef
> = {
	readonly assignment: {
		readonly id: JId;
		readonly site_id: SId;
		readonly title: string;
		readonly nature: string | null;
		readonly scheduled_for: string;
		readonly description: string;
		readonly status: string;
		readonly amount_charged?: string | null;
		readonly summary: string | null;
		readonly location: Point | null;
	};
	readonly site: {
		readonly id: SId;
		readonly name: string;
		readonly location: Point | null;
		readonly house_type: Row<'sites'>['house_type'];
	} | null;
	readonly photos: readonly ReviewPhoto<PId, F>[];
	readonly candidates: readonly ReviewCandidate<PId, F>[];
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

const compareAscii = (left: string, right: string): number =>
	left < right ? -1 : left > right ? 1 : 0;

const photoOrder = (photo: Pick<PolicyPhoto, 'id' | 'created_at'>) =>
	`${photo.created_at ?? ''}\u0000${photo.id}`;

export const byPhotoOrder = (
	left: Pick<PolicyPhoto, 'id' | 'created_at'>,
	right: Pick<PolicyPhoto, 'id' | 'created_at'>
): number => compareAscii(photoOrder(left), photoOrder(right));

const isInspectedPolicyPhoto = <T extends PolicyPhoto>(
	photo: T
): photo is Extract<T, { readonly inspection: 'inspected'; readonly visualBytes: number }> =>
	photo.inspection === 'inspected' && typeof photo.visualBytes === 'number';

/** Selects up to `MAX_INFERENCE_IMAGES` inspected photos within `MAX_INFERENCE_IMAGE_BYTES`, prioritizing preferred and signalled photos. */
export function selectInferencePhotos<T extends PolicyPhoto>(
	photos: readonly T[],
	preferred: readonly string[] = []
): Extract<T, { readonly inspection: 'inspected'; readonly visualBytes: number }>[] {
	type Inspected = Extract<T, { readonly inspection: 'inspected'; readonly visualBytes: number }>;
	const chronological: Inspected[] = [];
	for (const photo of photos) {
		if (isInspectedPolicyPhoto(photo)) chronological.push(photo);
	}
	chronological.sort(byPhotoOrder);
	const byId = new Map(chronological.map((photo) => [photo.id, photo]));
	const signalled = chronological
		.filter((photo) => photoSignalKernel(photo) > 0)
		.sort(
			(left, right) =>
				photoSignalKernel(right) - photoSignalKernel(left) || byPhotoOrder(left, right)
		)
		.slice(0, MAX_SIGNAL_IMAGES);
	const temporal: Inspected[] = [];
	for (const idx of [0, Math.floor((chronological.length - 1) / 2), chronological.length - 1]) {
		const p = chronological[idx];
		if (p !== undefined) temporal.push(p);
	}
	const ordered: Inspected[] = [];
	for (const id of preferred) {
		const p = byId.get(id);
		if (p !== undefined) ordered.push(p);
	}
	ordered.push(...signalled, ...temporal, ...chronological);
	const selected: Inspected[] = [];
	let bytes = 0;
	for (const photo of ordered) {
		if (selected.length === MAX_INFERENCE_IMAGES) break;
		if (selected.includes(photo) || bytes + photo.visualBytes > MAX_INFERENCE_IMAGE_BYTES) continue;
		selected.push(photo);
		bytes += photo.visualBytes;
	}
	return selected.sort(byPhotoOrder);
}

const isInspected = <T extends PolicyPhoto>(
	photo: T
): photo is Extract<T, { readonly inspection: 'inspected' }> => photo.inspection === 'inspected';

export function sampleProbes<T extends PolicyPhoto>(
	photos: readonly T[]
): Extract<T, { readonly inspection: 'inspected' }>[] {
	const chronological: Extract<T, { readonly inspection: 'inspected' }>[] = [];
	for (const photo of photos) {
		if (isInspected(photo)) {
			chronological.push(photo);
		}
	}
	chronological.sort(byPhotoOrder);
	if (chronological.length <= MAX_PROBES) return chronological;
	return Array.from({ length: MAX_PROBES }, (_, i) =>
		chronological.at(Math.round((i * (chronological.length - 1)) / (MAX_PROBES - 1)))
	).filter((photo) => photo !== undefined);
}

export function reviewBasis<
	PId extends string = Id<'photo_evidence'>,
	JId extends string = Id<'job_assignments'>,
	SId extends string = Id<'sites'>,
	F extends ReviewFileLike = FileRef
>(facts: ReviewFacts<PId, JId, SId, F>) {
	const byId = <T extends { readonly id: string }>(rows: readonly T[]) =>
		[...rows].sort((l, r) => compareAscii(l.id, r.id));
	return {
		kind: 'review' as const,
		assignment: facts.assignment,
		site: facts.site,
		photos: byId(facts.photos).map((photo) => ({
			id: photo.id,
			file_id: photo.photo.id,
			file_name: photo.photo.name,
			sha256: photo.sha256,
			flags: [...photo.flags].sort(compareAscii),
			matched_evidence_ids: [...photo.matched_evidence_ids].sort(compareAscii),
			created_at: photo.created_at
		})),
		candidates: byId(facts.candidates).map((candidate) => ({
			id: candidate.id,
			file_id: candidate.photo.id,
			file_name: candidate.photo.name,
			assignment_title: candidate.assignment_title ?? null,
			sha256: candidate.sha256,
			flags: [...candidate.flags].sort(compareAscii),
			distance: candidate.distance,
			matched_photo_ids: [...candidate.matched_photo_ids].sort(compareAscii)
		})),
		communications: [...facts.communications]
			.sort((l, r) => compareAscii(l.source_message_id, r.source_message_id))
			.map(({ source_message_id, sender, sent_at, message }) => ({
				source_message_id,
				sender,
				sent_at,
				message
			}))
	};
}

export const reviewSourceKey = (assignmentId: string, basisHash: string) =>
	`suspicion-review:${assignmentId}:${basisHash}`;

export const pairsOf = <
	PId extends string = Id<'photo_evidence'>,
	JId extends string = Id<'job_assignments'>,
	SId extends string = Id<'sites'>,
	F extends ReviewFileLike = FileRef
>(
	facts: ReviewFacts<PId, JId, SId, F>,
	representatives: readonly InspectedReviewPhoto<PId, F>[]
): Pair<PId, F>[] => {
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

export function inferenceContext<
	PId extends string = Id<'photo_evidence'>,
	JId extends string = Id<'job_assignments'>,
	SId extends string = Id<'sites'>,
	F extends ReviewFileLike = FileRef
>(
	facts: ReviewFacts<PId, JId, SId, F>,
	representatives: readonly InspectedReviewPhoto<PId, F>[] = selectInferencePhotos(facts.photos)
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
				`${i + 1}. ${assetName(photo)} — ${gpsWords(photo.flags)}${photo.flags.length === 0 ? '' : `; ${[...photo.flags].sort(compareAscii).join(', ')}`}`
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
				compareAscii(l.sent_at, r.sent_at) || compareAscii(l.source_message_id, r.source_message_id)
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

export function suspicionPrompt<
	PId extends string = Id<'photo_evidence'>,
	JId extends string = Id<'job_assignments'>,
	SId extends string = Id<'sites'>,
	F extends ReviewFileLike = FileRef
>(
	facts: ReviewFacts<PId, JId, SId, F>,
	representatives: readonly InspectedReviewPhoto<PId, F>[] = selectInferencePhotos(facts.photos)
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

/** Rounds a non-negative distance half-up to 3 decimal places without external BigDecimal runtime. */
const round3HalfCeil = (value: number): number => Math.floor(value * 1000 + 0.5) / 1000;

/** Nominates up to `MAX_CANDIDATES` distinctive cross-assignment matches whose winner beats the runner-up by `SCENE_MIN_DISTINCTIVENESS`. */
export function nominate<
	ProbeId extends string,
	CandidateId extends string,
	Candidate extends { readonly id: CandidateId }
>(
	probes: readonly ProbeId[],
	hits: readonly {
		readonly probe: ProbeId;
		readonly distance: number;
		readonly candidate: Candidate;
	}[]
): (Candidate & { readonly distance: number; readonly matched_photo_ids: readonly ProbeId[] })[] {
	const winners = new Map<
		CandidateId,
		Candidate & { readonly distance: number; readonly matched_photo_ids: readonly ProbeId[] }
	>();
	for (const probe of probes) {
		const ranked = hits
			.filter((hit) => hit.probe === probe)
			.sort((l, r) => l.distance - r.distance || compareAscii(l.candidate.id, r.candidate.id));
		const [winner, runnerUp] = ranked;
		if (
			winner === undefined ||
			(runnerUp !== undefined && runnerUp.distance - winner.distance < SCENE_MIN_DISTINCTIVENESS)
		) {
			continue;
		}
		const previous = winners.get(winner.candidate.id);
		if (previous === undefined || winner.distance < previous.distance) {
			winners.set(winner.candidate.id, {
				...winner.candidate,
				distance: round3HalfCeil(winner.distance),
				matched_photo_ids: [probe]
			});
		}
	}
	return [...winners.values()]
		.sort((l, r) => l.distance - r.distance || compareAscii(l.id, r.id))
		.slice(0, MAX_CANDIDATES);
}

/** Pure 2-hour even UTC hour boundary retry slot calculator. */
export function nextRetrySlotIso(nowIso: string): string {
	const ms = Date.parse(nowIso);
	const hourStart = Math.floor(ms / 3_600_000) * 3_600_000;
	const utcHour = new Date(hourStart).getUTCHours();
	const addHours = 2 - (utcHour % 2);
	return new Date(hourStart + addHours * 3_600_000).toISOString();
}

/** Pure verdict synthesizer: enforces cited attached asset grounding or verified cross-assignment reuse. */
export function evaluateSuspicionVerdict(
	input: Readonly<{
		readonly suspicious: boolean;
		readonly reason: string;
		readonly evidenceAssetName: string;
		readonly attachedAssets: readonly { readonly id: string; readonly name: string }[];
		readonly reusedOwnIds: readonly string[];
	}>
):
	| Readonly<{ readonly ok: false; readonly error: 'empty_reason' }>
	| Readonly<{
			readonly ok: true;
			readonly suspicious: boolean;
			readonly supported: boolean;
			readonly evidenceId: string | null;
	  }> {
	if (input.reason.trim() === '') return { ok: false, error: 'empty_reason' };
	const cited =
		input.evidenceAssetName === ''
			? null
			: (input.attachedAssets.find((a) => a.name === input.evidenceAssetName)?.id ?? null);
	const supported = input.suspicious && (input.attachedAssets.length === 0 || cited !== null);
	const suspicious = supported || input.reusedOwnIds.length > 0;
	return {
		ok: true,
		suspicious,
		supported,
		evidenceId: supported ? cited : (input.reusedOwnIds[0] ?? null)
	};
}

export function synthesizeReviewDecision<
	PId extends string = Id<'photo_evidence'>,
	F extends ReviewFileLike = FileRef
>(
	representatives: readonly InspectedReviewPhoto<PId, F>[],
	decision: Decision,
	reused: readonly Pair<PId, F>[]
):
	| Readonly<{ readonly ok: false; readonly error: 'empty_reason' }>
	| Readonly<{
			readonly ok: true;
			readonly suspicious: boolean;
			readonly reason: string;
			readonly evidence_id: PId | null;
	  }> {
	const verdict = evaluateSuspicionVerdict({
		suspicious: decision.suspicious,
		reason: decision.reason,
		evidenceAssetName: decision.evidence_asset_name,
		attachedAssets: representatives.map((photo) => ({ id: photo.id, name: assetName(photo) })),
		reusedOwnIds: reused.map(({ own }) => own.id)
	});
	if (!verdict.ok) return verdict;
	const { supported, suspicious } = verdict;
	const unsupported = decision.suspicious && !supported;
	const reason = clipText(
		[
			...(supported ? [decision.reason] : []),
			...reused.map(
				({ own, candidate }) =>
					`Cross-assignment photo reuse: ${assetName(own)} and ${assetName(candidate)} were judged to show the same physical scene.`
			),
			...(!suspicious && unsupported
				? [
						'No suspicion log was created because the review did not identify an attached job-site asset by its supplied name.'
					]
				: []),
			...(!suspicious && !unsupported ? [decision.reason] : [])
		].join(' '),
		MAX_INFERENCE_REASON_CHARS
	);
	const evidence_id =
		verdict.evidenceId === null
			? null
			: (representatives.find((photo) => photo.id === verdict.evidenceId)?.id ??
				reused.find(({ own }) => own.id === verdict.evidenceId)?.own.id ??
				null);
	return { ok: true, suspicious, reason, evidence_id };
}
