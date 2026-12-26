import {
	sha256_hex,
	type AutomationCtx,
	type FileRef,
	type Id,
	type IndexSearch,
	type QueryRow,
	type Row,
	type WriteInput
} from '@norbital-ai/fuselage';
import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { hexToBinaryEmbedding, imageFlags, type PhotoFlag } from './photo-integrity.js';
import {
	DECISION,
	evidenceSeen,
	judge,
	matchBatchDuplicates,
	MAX_CANDIDATE_IMAGE_BYTES,
	MAX_SCENE_ATTEMPTS,
	MAX_VISUAL_IMAGE_BYTES,
	nominate,
	PAIR_DECISION,
	PAIR_PROMPT,
	pairsOf,
	reviewBasis,
	reviewSourceKey,
	sampleProbes,
	SCENE_DIMENSIONS,
	SCENE_MAX_COSINE,
	selectInferencePhotos,
	SUSPICION_REVIEW_MODEL,
	suspicionPrompt,
	type ReviewFacts,
	type ReviewPhoto
} from './suspicion-kernel.js';
import { ReviewPersistenceFailed } from './suspicion-review-failures.js';
import { clipText } from './suspicion-review-text.js';

type Ctx = Omit<AutomationCtx, 'trigger'>;

const nearest = (ctx: Ctx, search: IndexSearch<'photo_evidence'>, limit: number) =>
	ctx.query
		.photo_evidence({
			// the query a vector search reads must show the vector it measures by
			name: 'facts',
			omit: ['perceptual_embedding', 'scene_embedding'],
			search,
			limit
		})
		.pipe(Effect.map(({ rows }) => rows));

const INSPECTIONS_PER_RUN = 50;
const INSPECTIONS_AT_ONCE = 8;
const PROBES_AT_ONCE = 8;
const MAX_INSPECTION_FAILURE_REASON_CHARS = 500;
const SCENE_BATCH = 4;
const SCENE_BATCHES_AT_ONCE = 4;
const STANDARD_IMAGE_MIME = /^image\/(jpeg|png|webp|gif)$/;

const prepareVisual = Effect.fnUntraced(function* (
	ctx: Ctx,
	ref: FileRef,
	maxBytes = MAX_VISUAL_IMAGE_BYTES
) {
	const meta = yield* ctx.files.meta(ref);
	if (STANDARD_IMAGE_MIME.test(meta.mime) && meta.bytes <= maxBytes) {
		return { photo: meta, visual: meta, visualBytes: meta.bytes };
	}
	const derived = yield* ctx.files
		.image(ref, { jpeg: { max_edge: 2048 } })
		.pipe(Effect.catch((failure) => Effect.logWarning(failure).pipe(Effect.as(null))));
	if (derived === null) return { photo: meta, visual: meta, visualBytes: meta.bytes };
	const derivedMeta = yield* ctx.files
		.meta(derived)
		.pipe(Effect.catch((failure) => Effect.logWarning(failure).pipe(Effect.as(null))));
	return derivedMeta === null
		? { photo: meta, visual: derived, visualBytes: meta.bytes }
		: { photo: meta, visual: derivedMeta, visualBytes: derivedMeta.bytes };
});

const visible = Effect.fnUntraced(function* (ctx: Ctx, ref: FileRef) {
	const prepared = yield* prepareVisual(ctx, ref, MAX_VISUAL_IMAGE_BYTES);
	return prepared.visual;
});

type SceneEmbedOutcome =
	| { readonly ok: true; readonly vector: number[] }
	| { readonly ok: false; readonly reason: string };

const embedSceneBatch = Effect.fnUntraced(function* (ctx: Ctx, photos: readonly FileRef[]) {
	const files = yield* Effect.forEach(photos, (photo) => visible(ctx, photo), {
		concurrency: 'unbounded'
	});
	const batchAnswer = yield* ctx.ai
		.embed(files, { model: 'scene', dimensions: SCENE_DIMENSIONS })
		.pipe(Effect.result);
	if (Result.isSuccess(batchAnswer)) {
		return photos.map((_, i) => {
			const scene = batchAnswer.success[i];
			return scene?.length === SCENE_DIMENSIONS
				? { ok: true as const, vector: [...scene] }
				: {
						ok: false as const,
						reason: `The scene model returned ${scene?.length ?? 0} dimensions; expected ${SCENE_DIMENSIONS}.`
					};
		});
	}
	if (files.length <= 1) {
		yield* Effect.logWarning(batchAnswer.failure);
		return [{ ok: false as const, reason: batchAnswer.failure.message }];
	}
	return yield* Effect.forEach(
		files,
		(file) =>
			ctx.ai.embed([file], { model: 'scene', dimensions: SCENE_DIMENSIONS }).pipe(
				Effect.result,
				Effect.tap((res) => (Result.isFailure(res) ? Effect.logWarning(res.failure) : Effect.void)),
				Effect.map((res): SceneEmbedOutcome => {
					if (Result.isFailure(res)) return { ok: false, reason: res.failure.message };
					const scene = res.success[0];
					return scene?.length === SCENE_DIMENSIONS
						? { ok: true, vector: [...scene] }
						: {
								ok: false,
								reason: `The scene model returned ${scene?.length ?? 0} dimensions; expected ${SCENE_DIMENSIONS}.`
							};
				})
			),
		{ concurrency: 'unbounded' }
	);
});

type Uninspected = QueryRow<'photo_evidence', 'uninspected'>;

/** What an inspection found of one photo. */
type Finding = {
	readonly id: Id<'photo_evidence'>;
	readonly job: Id<'job_assignments'> | null;
	readonly set:
		| { readonly inspection: 'failed'; readonly inspection_failure_reason: string }
		| {
				readonly inspection: 'inspected';
				readonly sha256: string;
				readonly perceptual_embedding: readonly number[];
				readonly scene_embedding: readonly number[] | null;
				readonly scene_attempts: 1;
				readonly flags: readonly PhotoFlag[];
				readonly matched_evidence_ids: readonly Id<'photo_evidence'>[];
		  };
};

const inspect = Effect.fnUntraced(function* (ctx: Ctx, uninspected: readonly Uninspected[]) {
	const rows = uninspected.map((p) => ({
		id: p.id,
		photo: p.photo,
		job: p.job_assignment_id?.id ?? null,
		site: p.job_assignment_id?.site_id?.location ?? null
	}));
	const read = yield* Effect.forEach(
		rows,
		(photo) =>
			Effect.gen(function* () {
				const facts = yield* Effect.result(ctx.files.image(photo.photo));
				if (Result.isFailure(facts)) {
					const reason = clipText(
						facts.failure.message.trim() || 'Inspection failed',
						MAX_INSPECTION_FAILURE_REASON_CHARS
					);
					return { kind: 'failed', photo, reason } as const;
				}
				const embedding = hexToBinaryEmbedding(facts.success.pdq);
				const near = yield* nearest(ctx, { pdq: { vector: embedding } }, 50);
				return { kind: 'read', photo, facts: facts.success, embedding, near } as const;
			}).pipe(Effect.uninterruptible),
		{ concurrency: INSPECTIONS_AT_ONCE }
	);
	const readable = read.flatMap((entry) => (entry.kind === 'read' ? [entry] : []));
	const scenes = (yield* Effect.forEach(
		Arr.chunksOf(readable, SCENE_BATCH),
		(batch) =>
			embedSceneBatch(
				ctx,
				batch.map(({ photo }) => photo.photo)
			).pipe(Effect.uninterruptible),
		{ concurrency: SCENE_BATCHES_AT_ONCE }
	)).flat();
	const sceneOf = new Map(readable.map(({ photo }, i) => [photo.id, scenes[i]]));
	const duplicates = matchBatchDuplicates(
		readable.map(({ photo, facts, embedding, near }) => ({
			id: photo.id,
			sha256: facts.sha256,
			job_assignment_id: photo.job,
			embedding,
			near: near.flatMap((hit) =>
				hit.sha256 == null
					? []
					: [
							{
								id: hit.id,
								sha256: hit.sha256,
								job_assignment_id: hit.job_assignment_id?.id ?? null,
								distance: hit.$distance
							}
						]
			)
		}))
	);

	return read.map((entry): Finding => {
		const { id, job, photo, site } = entry.photo;
		if (entry.kind === 'failed')
			return { id, job, set: { inspection: 'failed', inspection_failure_reason: entry.reason } };
		const { facts, embedding } = entry;
		const dup = duplicates.get(id);
		const scene = sceneOf.get(id);
		return {
			id,
			job,
			set: {
				inspection: 'inspected',
				sha256: facts.sha256,
				perceptual_embedding: embedding,
				scene_embedding: scene?.ok ? scene.vector : null,
				scene_attempts: 1,
				flags: [
					...new Set([
						...imageFlags(facts, photo.mime, ctx.now, site),
						...(dup?.duplicateFlags ?? [])
					])
				],
				matched_evidence_ids: dup?.matchedEvidenceIds ?? []
			}
		};
	});
});

/**
 * Inspects the first photos waiting. The findings are carried out of the scan that made them and written by a second
 * one: a scan's end lets go of all it read, so a photo filed meanwhile costs none of them its answer.
 */
export const inspectPendingPhotos = Effect.fnUntraced(function* (ctx: Ctx) {
	const waiting = yield* ctx.query.photo_evidence({
		name: 'uninspected',
		where: { inspection: { eq: 'pending' } },
		omit: ['photo', 'inspection', 'job_assignment_id'],
		limit: INSPECTIONS_PER_RUN
	});
	const these = {
		name: 'uninspected',
		where: { id: { in: waiting.rows.map((row) => row.id) }, inspection: { eq: 'pending' } },
		limit: INSPECTIONS_PER_RUN
	} as const;
	const nothing: readonly Finding[] = [];
	const found = yield* ctx.query.photo_evidence(
		these,
		function* (rows) {
			return yield* inspect(ctx, rows);
		},
		{ initial: nothing }
	);
	const findingOf = new Map(found.map((finding) => [finding.id, finding]));
	const written = yield* ctx.query.photo_evidence(
		{ ...these, omit: ['photo', 'inspection', 'job_assignment_id'] },
		function* (rows) {
			const standing = rows.flatMap(({ id, revision }) => {
				const finding = findingOf.get(id);
				return finding === undefined ? [] : [{ finding, target: { id, revision } }];
			});
			return yield* ctx.update
				.photo_evidence(standing.map(({ finding, target }) => ({ target, set: finding.set })))
				.pipe(
					Effect.as(standing.map(({ finding }) => finding)),
					Effect.catchTag('ActConflict', () => Effect.succeed(nothing))
				);
		},
		{ initial: nothing }
	);
	const unplaced = written.filter(
		({ set }) => set.inspection === 'inspected' && set.scene_embedding === null
	);
	return {
		inspected: written.filter(({ set }) => set.inspection === 'inspected').length,
		failed: written.filter(({ set }) => set.inspection === 'failed').length,
		failedScenePhotos: new Set(unplaced.map(({ id }) => id)),
		retryingJobs: new Set(unplaced.flatMap(({ job }) => (job === null ? [] : [job]))),
		more: waiting.rows.length === INSPECTIONS_PER_RUN || written.length < found.length
	};
});

type Backfill = {
	readonly filled: number;
	readonly failures: readonly {
		readonly photo_id: Id<'photo_evidence'>;
		readonly reason: string;
	}[];
	readonly retryingJobs: readonly Id<'job_assignments'>[];
};

const placeScenes = Effect.fnUntraced(function* (
	ctx: Ctx,
	rows: readonly QueryRow<'photo_evidence', 'unplaced'>[]
) {
	const outcomes = (yield* Effect.forEach(
		Arr.chunksOf(rows, SCENE_BATCH),
		(batch) =>
			embedSceneBatch(
				ctx,
				batch.map((row) => row.photo)
			).pipe(Effect.uninterruptible),
		{ concurrency: SCENE_BATCHES_AT_ONCE }
	)).flat();
	const tried = rows.map((row, i) => ({
		row,
		attempts: row.scene_attempts + 1,
		outcome: outcomes[i] ?? { ok: false as const, reason: 'Scene embedding failed' }
	}));
	yield* ctx.update.photo_evidence(
		tried.map(({ row, attempts, outcome }) => ({
			target: { id: row.id, revision: row.revision },
			set: {
				scene_attempts: attempts,
				...(outcome.ok ? { scene_embedding: outcome.vector } : {})
			}
		}))
	);
	return tried;
});

export const backfillScenes = Effect.fnUntraced(function* (
	ctx: Ctx,
	skipIds: ReadonlySet<Id<'photo_evidence'>>
) {
	const initial: Backfill = { filled: 0, failures: [], retryingJobs: [] };
	return yield* ctx.query.photo_evidence(
		{
			name: 'unplaced',
			where: {
				inspection: { eq: 'inspected' },
				scene_embedding: { is_null: true },
				scene_attempts: { lt: MAX_SCENE_ATTEMPTS }
			},
			limit: SCENE_BATCH * SCENE_BATCHES_AT_ONCE
		},
		function* (page, { acc }) {
			const rows = page.filter((row) => !skipIds.has(row.id));
			if (rows.length === 0) return acc;
			return yield* placeScenes(ctx, rows).pipe(
				Effect.map((tried): Backfill => ({
					filled: acc.filled + tried.filter(({ outcome }) => outcome.ok).length,
					failures: [
						...acc.failures,
						...tried.flatMap(({ row, outcome }) =>
							outcome.ok ? [] : [{ photo_id: row.id, reason: outcome.reason }]
						)
					],
					retryingJobs: [
						...acc.retryingJobs,
						...tried.flatMap(({ row, attempts, outcome }) =>
							outcome.ok || attempts >= MAX_SCENE_ATTEMPTS ? [] : [row.job_assignment_id]
						)
					]
				})),
				// one of these photos was removed meanwhile: the others wait for the next run
				Effect.catchTag('ActConflict', () =>
					Effect.succeed({
						...acc,
						retryingJobs: [...acc.retryingJobs, ...rows.map((row) => row.job_assignment_id)]
					})
				)
			);
		},
		{ initial }
	);
});

type Unchecked = QueryRow<'job_assignments', 'unchecked', 'suspicion_checked_at'>;

const assignmentOf = (row: Unchecked): ReviewFacts['assignment'] => ({
	id: row.id,
	site_id: row.site_id,
	title: row.title,
	nature: row.nature,
	scheduled_for: String(row.scheduled_for),
	description: row.description,
	status: row.status,
	summary: row.summary,
	location: row.location
});

/** Of `jobs`, the ones a photo or a message was filed for. */
export const withEvidence = Effect.fnUntraced(function* (
	ctx: Ctx,
	jobs: readonly Id<'job_assignments'>[]
) {
	const { photos, messages } = yield* Effect.all(
		{
			photos: ctx.query.photo_evidence({
				name: 'evidence',
				where: { job_assignment_id: { in: jobs } },
				aggregate: { by: 'job_assignment_id', count: true },
				limit: jobs.length
			}),
			messages: ctx.query.communication_logs({
				name: 'row',
				where: { job_assignment_id: { in: jobs } },
				aggregate: { by: 'job_assignment_id', count: true },
				limit: jobs.length
			})
		},
		{ concurrency: 'unbounded' }
	);
	const evidenced = new Set<string | null>([
		...photos.rows.map((bucket) => bucket.key.job_assignment_id),
		...messages.rows.map((bucket) => bucket.key.job_assignment_id)
	]);
	return jobs.filter((job) => evidenced.has(job));
});

const loadFacts = Effect.fnUntraced(function* (ctx: Ctx, assignment: ReviewFacts['assignment']) {
	const job = assignment.id;
	const {
		sites,
		communication_logs: messages,
		photo_evidence: photos
	} = yield* Effect.all(
		{
			sites: ctx.query.sites({
				name: 'dwelling',
				where: { id: { eq: assignment.site_id } },
				limit: 1
			}),
			communication_logs: ctx.query.communication_logs({
				name: 'row',
				where: { job_assignment_id: { eq: job } }
			}),
			photo_evidence: ctx.query.photo_evidence({
				name: 'facts',
				where: { job_assignment_id: { eq: job } },
				omit: ['perceptual_embedding', 'job_assignment_id']
			})
		},
		{ concurrency: 'unbounded' }
	);
	const site = sites.rows[0] ?? null;
	const pending = photos.rows.some((photo) => photo.inspection === 'pending');
	if (pending) return null;
	const settled = photos.rows.flatMap((photo) =>
		photo.inspection === 'inspected' || photo.inspection === 'failed'
			? [{ ...photo, inspection: photo.inspection }]
			: []
	);
	const loadPhoto = Effect.fnUntraced(function* (photo: (typeof settled)[number]) {
		const base = {
			id: photo.id,
			flags: photo.flags,
			matched_evidence_ids: photo.matched_evidence_ids ?? [],
			created_at: photo.created_at == null ? null : String(photo.created_at)
		};
		if (photo.inspection === 'failed') {
			return {
				...base,
				inspection: 'failed' as const,
				photo: photo.photo,
				sha256: null
			} satisfies ReviewPhoto;
		}
		const file = yield* prepareVisual(ctx, photo.photo, MAX_VISUAL_IMAGE_BYTES);
		return {
			...base,
			inspection: 'inspected' as const,
			...file,
			sha256: photo.sha256,
			scene_embedding: photo.scene_embedding
		} satisfies ReviewPhoto;
	});
	return {
		assignment,
		site:
			site == null
				? null
				: {
						id: site.id,
						name: site.name,
						location: site.location,
						house_type: site.house_type
					},
		photos: yield* Effect.forEach(
			settled,
			(photo) => loadPhoto(photo).pipe(Effect.uninterruptible),
			{
				concurrency: 'unbounded'
			}
		),
		candidates: [],
		communications: messages.rows.map((m) => ({
			source_message_id: m.source_message_id,
			sender: m.sender,
			sent_at: String(m.sent_at),
			message: m.message
		}))
	};
});

const sceneCandidates = Effect.fnUntraced(function* (ctx: Ctx, facts: ReviewFacts) {
	const probes = sampleProbes(facts.photos);
	const hits: {
		readonly probe: Id<'photo_evidence'>;
		readonly distance: number;
		readonly candidate: Pick<Row<'photo_evidence'>, 'id' | 'photo' | 'sha256' | 'flags'> & {
			readonly assignment_title: string | null;
		};
	}[] = [];
	const nearby = yield* Effect.forEach(
		probes.flatMap((probe) =>
			probe.scene_embedding == null || probe.scene_embedding.length === 0
				? []
				: [{ probe: probe.id, embedding: probe.scene_embedding }]
		),
		({ probe, embedding }) =>
			nearest(ctx, { scene: { vector: embedding } }, 12).pipe(
				Effect.map((near) => ({ probe, near })),
				Effect.uninterruptible
			),
		{ concurrency: PROBES_AT_ONCE }
	);
	for (const { probe, near } of nearby)
		for (const hit of near) {
			const owner = hit.job_assignment_id?.id ?? null;
			if (
				hit.$distance > SCENE_MAX_COSINE ||
				hit.id === probe ||
				owner == null ||
				owner === facts.assignment.id
			)
				continue;
			hits.push({
				probe,
				distance: hit.$distance,
				candidate: {
					id: hit.id,
					photo: hit.photo,
					sha256: hit.sha256,
					flags: hit.flags,
					assignment_title: hit.job_assignment_id?.title ?? null
				}
			});
		}
	const nominated = nominate(
		probes.map((p) => p.id),
		hits
	);
	return yield* Effect.forEach(
		nominated,
		(candidate) =>
			prepareVisual(ctx, candidate.photo, MAX_CANDIDATE_IMAGE_BYTES).pipe(
				Effect.map((file) => ({ ...candidate, ...file })),
				Effect.uninterruptible
			),
		{ concurrency: 'unbounded' }
	);
});

/** The model's verdict on one job, and what it saw of the job: `seen` is compared with what the job holds at its write. */
export type Judged = {
	readonly seen: string;
	readonly review: Pick<
		Row<'suspicion_reviews'>,
		| 'job_assignment_id'
		| 'basis_hash'
		| 'basis'
		| 'suspicious'
		| 'reason'
		| 'evidence_id'
		| 'model'
		| 'reviewed_at'
		| 'source_key'
	>;
};

export const judgeAssignment = Effect.fnUntraced(function* (
	ctx: Ctx,
	row: Unchecked
): Effect.fn.Return<Judged | null, unknown> {
	const assignment = assignmentOf(row);
	const loaded = yield* loadFacts(ctx, assignment);
	if (loaded === null) return null;
	const candidates = yield* sceneCandidates(ctx, loaded);
	const facts: ReviewFacts = { ...loaded, candidates };
	const representatives = selectInferencePhotos(
		facts.photos,
		candidates.flatMap((c) => c.matched_photo_ids)
	);
	const basis = reviewBasis(facts);
	const basisHash = sha256_hex(JSON.stringify(basis));
	const attachedPairs = pairsOf(facts, representatives).filter((pair) => pair.attached);

	const pairTurn = Effect.fnUntraced(function* ({
		own,
		candidate
	}: (typeof attachedPairs)[number]) {
		return yield* ctx.ai.sys_2.infer({
			mode: 'single',
			model: SUSPICION_REVIEW_MODEL,
			prompt: PAIR_PROMPT,
			files: [own.visual, candidate.visual],
			output: PAIR_DECISION
		});
	});
	const files = representatives.map((p) => p.visual);
	const [decision, ...pairTurns] = yield* Effect.all(
		[
			ctx.ai.sys_2.infer({
				mode: 'single',
				model: SUSPICION_REVIEW_MODEL,
				prompt: suspicionPrompt(facts, representatives),
				files,
				output: DECISION
			}),
			...attachedPairs.map(pairTurn)
		] as const,
		{ mode: 'result', concurrency: 'unbounded' }
	);
	if (Result.isFailure(decision)) return yield* Effect.fail(decision.failure);
	const sameScene: boolean[] = [];
	for (const turn of pairTurns) {
		if (Result.isFailure(turn)) {
			yield* Effect.logWarning(turn.failure);
			return yield* Effect.fail(turn.failure);
		}
		sameScene.push(turn.success.same_scene);
	}
	const verdict = yield* judge(
		representatives,
		decision.success,
		attachedPairs.filter((_, i) => sameScene[i])
	);
	return {
		seen: evidenceSeen(
			assignment,
			facts.photos.map((photo) => photo.id),
			facts.communications.map((message) => message.source_message_id)
		),
		review: {
			job_assignment_id: assignment.id,
			basis_hash: basisHash,
			basis,
			suspicious: verdict.suspicious,
			reason: verdict.reason,
			evidence_id: verdict.evidence_id,
			model: SUSPICION_REVIEW_MODEL,
			reviewed_at: ctx.now,
			source_key: reviewSourceKey(assignment.id, basisHash)
		}
	};
});

/** Of `judged`, the jobs that still hold exactly what their verdict saw, at their present revision. */
const stillAsSeen = Effect.fnUntraced(function* (ctx: Ctx, judged: readonly Judged[]) {
	const ids = judged.map(({ review }) => review.job_assignment_id);
	const { jobs, photos, messages } = yield* Effect.all(
		{
			jobs: ctx.query.job_assignments({
				name: 'unchecked',
				where: { id: { in: ids }, suspicion_checked_at: { is_null: true } },
				omit: ['suspicion_checked_at']
			}),
			photos: ctx.query.photo_evidence({
				name: 'unplaced',
				where: { job_assignment_id: { in: ids } },
				omit: ['photo', 'inspection', 'scene_embedding', 'scene_attempts']
			}),
			messages: ctx.query.communication_logs({
				name: 'row',
				where: { job_assignment_id: { in: ids } },
				omit: ['message', 'sent_at', 'sender', 'sender_user_id']
			})
		},
		{ concurrency: 'unbounded' }
	);
	const jobOf = new Map(jobs.rows.map((job) => [job.id, job]));
	const photosOf = Map.groupBy(photos.rows, (photo) => photo.job_assignment_id);
	const messagesOf = Map.groupBy(messages.rows, (message) => message.job_assignment_id);
	return judged.flatMap((one) => {
		const id = one.review.job_assignment_id;
		const job = jobOf.get(id);
		if (job === undefined) return [];
		const holds = evidenceSeen(
			assignmentOf(job),
			(photosOf.get(id) ?? []).map((photo) => photo.id),
			(messagesOf.get(id) ?? []).map((message) => message.source_message_id)
		);
		return holds === one.seen ? [{ ...one, revision: job.revision }] : [];
	});
});

const reviewsOf = (ctx: Ctx, judged: readonly Judged[]) =>
	ctx.query.suspicion_reviews({
		name: 'row',
		where: { source_key: { in: judged.map(({ review }) => review.source_key) } },
		omit: ['basis']
	});

type ReviewStatus =
	'clear' | 'clear_existing' | 'suspicious' | 'suspicious_open_exists' | 'suspicious_log_exists';

/**
 * Files the verdicts and marks their jobs checked, a job only while it holds exactly what its verdict saw: each write
 * is held to what is read right before it. Answers the jobs it marked; one that changed stays unchecked.
 */
export const settleJudged = Effect.fnUntraced(function* (
	ctx: Ctx,
	run: string,
	judged: readonly Judged[]
) {
	const statuses = new Map<Id<'job_assignments'>, ReviewStatus>();
	if (judged.length === 0) return statuses;
	const { current, known } = yield* Effect.all(
		{ current: stillAsSeen(ctx, judged), known: reviewsOf(ctx, judged) },
		{ concurrency: 'unbounded' }
	);
	if (current.length === 0) return statuses;
	const filed = new Set(known.rows.map((review) => review.source_key));
	const unfiled = current.filter(({ review }) => !filed.has(review.source_key));
	if (unfiled.length > 0)
		yield* ctx.create.suspicion_reviews(
			unfiled.map(({ review }) => review),
			{ key: `${run}:reviews:${sha256_hex(unfiled.map((one) => one.review.source_key).join())}` }
		);
	const { checkable, reviews, findings } = yield* Effect.all(
		{
			checkable: stillAsSeen(ctx, current),
			reviews: reviewsOf(ctx, current),
			findings: ctx.query.suspicious_activity_logs({
				name: 'row',
				where: { job_assignment_id: { in: current.map((one) => one.review.job_assignment_id) } }
			})
		},
		{ concurrency: 'unbounded' }
	);
	if (checkable.length === 0) return statuses;
	const reviewOf = new Map(reviews.rows.map((review) => [review.source_key, review]));
	const raised: Extract<
		WriteInput<'suspicious_activity_logs.create'>,
		readonly unknown[]
	>[number][] = [];
	for (const { review: verdict } of checkable) {
		const job = verdict.job_assignment_id;
		const review = reviewOf.get(verdict.source_key);
		if (review === undefined)
			return yield* new ReviewPersistenceFailed({
				message: 'The suspicion review was not persisted.'
			});
		const standing = findings.rows.filter((finding) => finding.job_assignment_id === job);
		if (!review.suspicious)
			statuses.set(job, filed.has(verdict.source_key) ? 'clear_existing' : 'clear');
		else if (standing.some((finding) => finding.review_id === review.id))
			statuses.set(job, 'suspicious_log_exists');
		else if (standing.some((finding) => finding.status === 'open'))
			statuses.set(job, 'suspicious_open_exists');
		else {
			statuses.set(job, 'suspicious');
			raised.push({
				job_assignment_id: job,
				origin: 'automation',
				review_id: review.id,
				evidence_id: review.evidence_id,
				reason: review.reason
			});
		}
	}
	const targets = checkable.map(({ review, revision }) => ({
		id: review.job_assignment_id,
		revision
	}));
	yield* ctx.transaction(
		[
			...(raised.length > 0 ? [ctx.create.suspicious_activity_logs(raised)] : []),
			ctx.update.job_assignments(
				targets.map((target) => ({ target, set: { suspicion_checked_at: ctx.now } }))
			)
		],
		{ key: `${run}:checked:${sha256_hex(JSON.stringify(targets))}` }
	);
	return statuses;
});
