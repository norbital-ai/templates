import { present, fixtureId } from './test-runtime.js';
import { Deferred, Effect, Layer, Stream } from 'effect';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, layer } from '@effect/vitest';
import { Ai, Files, Port, type Json } from '@norbital-ai/fuselage/engine';
import { Unavailable } from '@norbital-ai/fuselage/errors';
import { committed, JobResult, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Instant, type Id } from '@norbital-ai/fuselage';
import { CONTROLLER, person, rows, shared, siteWithJob, type T } from './kit.ts';

const JPEG = readFileSync('tests/fixtures/photo-evidence.jpg');
const UNREADABLE = Buffer.from('not an image');
const JPEG_ALT = Buffer.concat([JPEG, Buffer.from([0x00, 0x00])]);

let verdict: () => Json | Error = () => new Error('no verdict scripted');
let failEmbedSha256: string | null = null;
/** What happens in the workspace while the model has a question, or a scene, in hand. */
let whileAsked: (question: string) => Effect.Effect<void> = () => Effect.void;
let whileStoring: (mime: string) => Effect.Effect<void> = () => Effect.void;
let whileEmbedding: (shas: readonly string[]) => Effect.Effect<void> = () => Effect.void;
const calls = { infer: 0, unreadable_reads: 0, embed: 0, lastInferFiles: 0 };
const questions: string[] = [];
const embedded: string[] = [];
const blobs = new Map<string, Uint8Array>();

const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const basisIndexBySha = new Map<string, number>();
const vectorForKey = (key: string, dimensions: number): number[] => {
	let idx = basisIndexBySha.get(key);
	if (idx === undefined) {
		idx = basisIndexBySha.size % dimensions;
		basisIndexBySha.set(key, idx);
	}
	return Array.from({ length: dimensions }, (_, i) => (i === idx ? 1 : 0));
};

const embedInputSha = (input: unknown): string => {
	if (typeof input === 'string') return `text:${input}`;
	if (input !== null && typeof input === 'object') {
		if ('$stored' in input && input.$stored !== null && typeof input.$stored === 'object') {
			if ('sha256' in input.$stored && typeof input.$stored.sha256 === 'string') {
				return input.$stored.sha256;
			}
			if ('key' in input.$stored && typeof input.$stored.key === 'string') {
				return input.$stored.key;
			}
		}
		if ('$file' in input && input.$file !== null && typeof input.$file === 'object') {
			if ('sha256' in input.$file && typeof input.$file.sha256 === 'string') {
				return input.$file.sha256;
			}
		}
	}
	return 'unknown';
};

const MemoryFiles = Layer.succeed(Files, {
	put: (bytes, meta) =>
		Effect.map(whileStoring(meta.mime), () => {
			const key = crypto.randomUUID();
			blobs.set(key, bytes);
			return {
				key,
				bytes: bytes.byteLength,
				mime: meta.mime,
				sha256: createHash('sha256').update(bytes).digest('hex')
			};
		}),
	get: (key) =>
		Effect.suspend(() => {
			const bytes = blobs.get(key);
			if (bytes === undefined) return Port.unavailable('files', `Missing fixture blob ${key}`);
			if (UNREADABLE.equals(bytes)) calls.unreadable_reads += 1;
			return Effect.succeed(bytes);
		}),
	url: (key) => Effect.succeed(`memory://${key}`),
	remove: (key) =>
		Effect.sync(() => {
			blobs.delete(key);
		}),
	download: () => Port.unavailable('files', 'the review downloads nothing')
});

const ScriptedAi = Layer.succeed(Ai, {
	ask: () => Port.unavailable('ai'),
	maxChoices: undefined,
	models: ['default'],
	catalog: Port.unavailable('ai'),
	deciders: Port.unavailable('ai'),
	infer: (request) => {
		const question = JSON.stringify(request.messages);
		const answer = Stream.suspend(() => {
			calls.infer += 1;
			questions.push(question);
			calls.lastInferFiles = request.files?.length ?? 0;
			const isPairTurn =
				request.output !== undefined &&
				typeof request.output === 'object' &&
				request.output !== null &&
				JSON.stringify(request.output).includes('same_scene');
			if (isPairTurn) {
				return Stream.make({
					_tag: 'Response' as const,
					response: {
						content: { same_scene: false, reason: 'Different sites.' },
						tool_calls: [],
						finish: 'stop' as const,
						usage: { input: 0, output: 0, cost: 0 }
					}
				});
			}
			const v = verdict();
			return v instanceof Error
				? Stream.fail(new Unavailable({ facility: 'ai', reason: v.message }))
				: Stream.make({
						_tag: 'Response' as const,
						response: {
							content: v,
							tool_calls: [],
							finish: 'stop' as const,
							usage: { input: 0, output: 0, cost: 0 }
						}
					});
		});
		return Stream.unwrap(whileAsked(question).pipe(Effect.as(answer)));
	},
	embed: (inputs, _model, dimensions = 256) =>
		Effect.suspend(() => {
			calls.embed += 1;
			const shas = inputs.map(embedInputSha);
			if (failEmbedSha256 !== null && shas.includes(failEmbedSha256)) {
				return Effect.fail(
					new Unavailable({ facility: 'ai', reason: 'Poison photo cannot be embedded' })
				);
			}
			embedded.push(...shas);
			return whileEmbedding(shas).pipe(Effect.as(shas.map((sha) => vectorForKey(sha, dimensions))));
		})
});

const scripted = shared({
	now: '2026-09-25T10:07:00.000Z',
	ports: Layer.mergeAll(MemoryFiles, ScriptedAi)
});

const filedPhotos = Effect.fnUntraced(function* (
	t: T,
	job: Id<'job_assignments'>,
	files: readonly { readonly name: string; readonly bytes: Uint8Array }[]
) {
	const as = yield* t.as(t.admin);
	const photos = yield* Effect.forEach(files, ({ name, bytes }) =>
		as.upload('photo_evidence.photo', { name, mime: 'image/jpeg', bytes }).pipe(
			Effect.map((up) => {
				if (up.kind !== 'committed') throw new Error(JSON.stringify(up));
				return { job_assignment_id: job, photo: up.output };
			})
		)
	);
	const filed = yield* as.create.photo_evidence(photos);
	if (filed.kind !== 'committed') throw new Error(JSON.stringify(filed));
	return filed.records.flatMap((record) =>
		record.model === 'photo_evidence' ? [fixtureId('photo_evidence', record.id)] : []
	);
});

const checkedAt = Effect.fnUntraced(function* (t: T, job: Id<'job_assignments'>) {
	return present(
		(yield* rows(t, `SELECT suspicion_checked_at FROM job_assignments WHERE id = $1`, [job]))[0]
	).suspicion_checked_at;
});

const flushReview = Effect.fnUntraced(function* (t: T) {
	t.clock.advance('3s');
	yield* t.run_due();
});

const message = Effect.fnUntraced(function* (t: T, job: Id<'job_assignments'>, text: string) {
	committed(
		yield* (yield* t.as(t.member(CONTROLLER))).create.communication_logs([
			{
				job_assignment_id: job,
				message: text,
				sent_at: Instant.make('2026-09-25T09:00:00.000Z'),
				sender: 'contractor',
				source_message_id: text
			}
		])
	);
});

/** `work`, once, as the model is asked about the job titled `title`. */
const onceAskedAbout = (title: string, work: Effect.Effect<void, unknown>) => {
	let due = true;
	whileAsked = (question) => {
		if (!due || !question.includes(title)) return Effect.void;
		due = false;
		return Effect.orDie(work);
	};
};

const askedAbout = (title: string) => questions.filter((question) => question.includes(title));

/** How much of a job's evidence no review of it has seen, and whether the job counts as checked. */
const review = Effect.fnUntraced(function* (t: T, job: Id<'job_assignments'>) {
	const unseen = yield* rows(
		t,
		`SELECT e.id FROM (
			SELECT id::text AS id, job_assignment_id FROM photo_evidence
			UNION ALL SELECT source_message_id, job_assignment_id FROM communication_logs
		) e WHERE e.job_assignment_id = $1 AND NOT EXISTS (
			SELECT 1 FROM suspicion_reviews r WHERE r.job_assignment_id = $1 AND (
				jsonb_path_exists(r.basis, '$.photos[*] ? (@.id == $id)', jsonb_build_object('id', e.id))
				OR jsonb_path_exists(r.basis, '$.communications[*] ? (@.source_message_id == $id)', jsonb_build_object('id', e.id)))
		)`,
		[job]
	);
	return { checked: (yield* checkedAt(t, job)) !== null, unseen: unseen.length };
});

const runStates = (t: T) =>
	rows(
		t,
		`SELECT state, attempts, error FROM sys_run WHERE automation = 'review_job_assignment_suspicion' AND state NOT IN ('queued', 'succeeded')`
	);

const clear = {
	suspicious: false,
	reason: 'The evidence matches the job.',
	evidence_asset_name: ''
};
const suspicious = {
	suspicious: true,
	reason: 'Two different door plates.',
	evidence_asset_name: 'IMG_0001.jpg'
};

layer(scripted, { excludeTestServices: true })('suspicion review', (it) => {
	it.effect(
		'inspects photos past one unreadable file, judges once with one finding, and re-judges after a job update',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				failEmbedSha256 = null;
				verdict = () => suspicious;
				const { job } = yield* siteWithJob(t);
				const [photo, failed] = yield* filedPhotos(t, job, [
					{ name: 'IMG_0001.jpg', bytes: JPEG },
					{ name: 'IMG_0002.jpg', bytes: UNREADABLE }
				]);
				if (photo === undefined || failed === undefined) throw new Error('Two photos filed');
				yield* flushReview(t);
				const [facts] = yield* rows(
					t,
					`SELECT inspection, source, source_key, sha256, photo->>'id' AS file, flags FROM photo_evidence WHERE id = $1`,
					[photo]
				);
				expect(facts).toMatchObject({
					inspection: 'inspected',
					source: { kind: 'workspace_upload' },
					source_key: `workspace:${present(facts).file}`,
					sha256: createHash('sha256').update(JPEG).digest('hex'),
					flags: ['missing_geolocation']
				});
				const [failure] = yield* rows(
					t,
					`SELECT inspection, sha256, inspection_failed_at, inspection_failure_reason FROM photo_evidence WHERE id = $1`,
					[failed]
				);
				expect(present(failure)).toMatchObject({ inspection: 'failed', sha256: null });
				expect(present(failure).inspection_failed_at).not.toBeNull();
				expect(String(present(failure).inspection_failure_reason)).toContain('JPEG, PNG and HEIC');
				expect(calls.unreadable_reads).toBe(1);
				const controller = yield* t.as(t.member(CONTROLLER));
				const evidenceRows = (yield* controller.query.photo_evidence({
					name: 'evidence',
					where: {
						job_assignment_id: { eq: job },
						or: [{ flags: { ne: [] } }, { inspection: { eq: 'failed' } }]
					},
					limit: 200
				})).rows;
				expect(evidenceRows.map((row) => row.id).sort()).toEqual([photo, failed].sort());
				expect(yield* checkedAt(t, job)).not.toBeNull();
				const logs = () =>
					rows(
						t,
						`SELECT origin, status, evidence_id, reason FROM suspicious_activity_logs WHERE job_assignment_id = $1`,
						[job]
					);
				expect(yield* logs()).toEqual([
					{
						origin: 'automation',
						status: 'open',
						evidence_id: photo,
						reason: 'Two different door plates.'
					}
				]);
				const afterFirst = calls.infer;
				committed(
					yield* controller.update.job_assignments([
						{
							target: yield* t.target('job_assignments', job),
							set: { summary: 'Installed two bars' }
						}
					])
				);
				expect(yield* checkedAt(t, job)).toBeNull();
				yield* flushReview(t);
				expect(yield* checkedAt(t, job)).not.toBeNull();
				expect(calls.infer).toBe(afterFirst + 1);
				expect(yield* logs()).toHaveLength(1);
			})
	);

	it.effect(
		'leaves a bare work order unchecked with no model call until its first evidence arrives',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				failEmbedSha256 = null;
				verdict = () => ({
					suspicious: false,
					reason: 'The message matches the work order.',
					evidence_asset_name: ''
				});
				const asked = calls.infer;
				const { job } = yield* siteWithJob(t);
				yield* flushReview(t);
				expect(calls.infer).toBe(asked);
				expect(yield* checkedAt(t, job)).toBeNull();
				committed(
					yield* (yield* t.as(t.member(CONTROLLER))).update.job_assignments([
						{
							target: yield* t.target('job_assignments', job),
							set: {
								summary: 'Installed',
								communication_logs: {
									create: [
										{
											message: 'Installed both bars',
											sent_at: Instant.make('2026-09-25T09:00:00.000Z'),
											sender: 'contractor',
											source_message_id: 'bare-work-order-1'
										}
									]
								}
							}
						}
					])
				);
				yield* flushReview(t);
				expect(calls.infer).toBe(asked + 1);
				expect(yield* checkedAt(t, job)).not.toBeNull();
			})
	);

	it.effect(
		'in-app photo upload, photo delete, and direct message create on an already-reviewed job invalidate suspicion_checked_at and trigger re-review',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				failEmbedSha256 = null;
				verdict = () => ({
					suspicious: false,
					reason: 'Initial evidence looks consistent.',
					evidence_asset_name: ''
				});
				const { job } = yield* siteWithJob(t);
				const controller = yield* t.as(t.member(CONTROLLER));
				committed(
					yield* controller.create.communication_logs([
						{
							job_assignment_id: job,
							message: 'Arrived at site',
							sent_at: Instant.make('2026-09-25T09:00:00.000Z'),
							sender: 'contractor',
							source_message_id: 'invalidation-msg-1'
						}
					])
				);
				yield* flushReview(t);
				expect(yield* checkedAt(t, job)).not.toBeNull();

				const beforePhoto = calls.infer;
				verdict = () => ({
					suspicious: true,
					reason: 'Uploaded photo shows wrong block sign.',
					evidence_asset_name: 'post-review.jpg'
				});
				const [uploadedPhoto] = yield* filedPhotos(t, job, [
					{ name: 'post-review.jpg', bytes: JPEG_ALT }
				]);
				if (uploadedPhoto === undefined) throw new Error('Expected uploaded photo');
				expect(yield* checkedAt(t, job)).toBeNull();
				yield* flushReview(t);
				expect(calls.infer).toBe(beforePhoto + 1);
				expect(yield* checkedAt(t, job)).not.toBeNull();
				expect(
					yield* rows(
						t,
						`SELECT evidence_id, reason FROM suspicious_activity_logs WHERE job_assignment_id = $1`,
						[job]
					)
				).toEqual([
					{ evidence_id: uploadedPhoto, reason: 'Uploaded photo shows wrong block sign.' }
				]);

				const beforeMsg = calls.infer;
				verdict = () => ({
					suspicious: false,
					reason: 'Clarification message matches.',
					evidence_asset_name: ''
				});
				committed(
					yield* controller.create.communication_logs([
						{
							job_assignment_id: job,
							message: 'Wrong block photo uploaded by mistake',
							sent_at: Instant.make('2026-09-25T09:05:00.000Z'),
							sender: 'contractor',
							source_message_id: 'invalidation-msg-2'
						}
					])
				);
				expect(yield* checkedAt(t, job)).toBeNull();
				yield* flushReview(t);
				expect(calls.infer).toBe(beforeMsg + 1);
				expect(yield* checkedAt(t, job)).not.toBeNull();

				const beforeDelete = calls.infer;
				committed(
					yield* controller.delete.photo_evidence([
						{ target: yield* t.target('photo_evidence', uploadedPhoto) }
					])
				);
				expect(yield* checkedAt(t, job)).toBeNull();
				yield* flushReview(t);
				expect(calls.infer).toBe(beforeDelete + 1);
				expect(yield* checkedAt(t, job)).not.toBeNull();
			})
	);

	it.effect(
		'message-only job with suspicious verdict raises an open finding without a photo citation',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				failEmbedSha256 = null;
				verdict = () => ({
					suspicious: true,
					reason: 'Contractor claimed work completed at a completely different postal code.',
					evidence_asset_name: ''
				});
				const { job } = yield* siteWithJob(t);
				const controller = yield* t.as(t.member(CONTROLLER));
				committed(
					yield* controller.create.communication_logs([
						{
							job_assignment_id: job,
							message: 'Finished installation at Blk 999 Jurong West instead',
							sent_at: Instant.make('2026-09-25T09:10:00.000Z'),
							sender: 'contractor',
							source_message_id: 'msg-only-suspicious-1'
						}
					])
				);
				yield* flushReview(t);
				expect(yield* checkedAt(t, job)).not.toBeNull();
				expect(
					yield* rows(
						t,
						`SELECT suspicious, evidence_id, reason FROM suspicion_reviews WHERE job_assignment_id = $1`,
						[job]
					)
				).toEqual([
					{
						suspicious: true,
						evidence_id: null,
						reason: 'Contractor claimed work completed at a completely different postal code.'
					}
				]);
				expect(
					yield* rows(
						t,
						`SELECT origin, status, evidence_id, reason FROM suspicious_activity_logs WHERE job_assignment_id = $1`,
						[job]
					)
				).toEqual([
					{
						origin: 'automation',
						status: 'open',
						evidence_id: null,
						reason: 'Contractor claimed work completed at a completely different postal code.'
					}
				]);
			})
	);

	it.effect(
		'symmetric duplicate detection flags both photos uploaded under different jobs in one batch',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				failEmbedSha256 = null;
				verdict = () => ({
					suspicious: false,
					reason: 'Reviewed.',
					evidence_asset_name: ''
				});
				const jobA = (yield* siteWithJob(t)).job;
				const jobB = (yield* siteWithJob(t)).job;
				const as = yield* t.as(t.admin);
				const sharedBytes = Buffer.concat([JPEG, Buffer.from('symmetric-batch-dup')]);
				const upA = yield* as.upload('photo_evidence.photo', {
					name: 'dup-a.jpg',
					mime: 'image/jpeg',
					bytes: sharedBytes
				});
				const upB = yield* as.upload('photo_evidence.photo', {
					name: 'dup-b.jpg',
					mime: 'image/jpeg',
					bytes: sharedBytes
				});
				if (upA.kind !== 'committed' || upB.kind !== 'committed')
					throw new Error('Expected uploads to commit');
				const created = committed(
					yield* as.create.photo_evidence([
						{ job_assignment_id: jobA, photo: upA.output },
						{ job_assignment_id: jobB, photo: upB.output }
					])
				);
				const [idA, idB] = created.records
					.filter((r) => r.model === 'photo_evidence')
					.map((r) => r.id);
				if (idA === undefined || idB === undefined) throw new Error('Expected two photos');
				yield* flushReview(t);
				const [rowA] = yield* rows(
					t,
					'SELECT flags, matched_evidence_ids FROM photo_evidence WHERE id = $1',
					[idA]
				);
				const [rowB] = yield* rows(
					t,
					'SELECT flags, matched_evidence_ids FROM photo_evidence WHERE id = $1',
					[idB]
				);
				expect(present(rowA).flags).toContain('exact_duplicate');
				expect(present(rowB).flags).toContain('exact_duplicate');
				expect(present(rowA).matched_evidence_ids).toContain(idB);
				expect(present(rowB).matched_evidence_ids).toContain(idA);
			})
	);

	it.effect(
		'one poison photo failing scene embedding does not block unrelated jobs and degrades after 3 bounded attempts',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const poisonBytes = Buffer.concat([JPEG, Buffer.from('poison-scene-photo')]);
				const healthyBytes = Buffer.concat([JPEG, Buffer.from('healthy-scene-photo')]);
				failEmbedSha256 = sha256Of(poisonBytes);
				verdict = () => ({
					suspicious: false,
					reason: 'Healthy job verified.',
					evidence_asset_name: ''
				});
				const poisonJob = (yield* siteWithJob(t)).job;
				const healthyJob = (yield* siteWithJob(t)).job;
				const [poisonPhoto] = yield* filedPhotos(t, poisonJob, [
					{ name: 'poison.jpg', bytes: poisonBytes }
				]);
				const [healthyPhoto] = yield* filedPhotos(t, healthyJob, [
					{ name: 'healthy.jpg', bytes: healthyBytes }
				]);
				if (poisonPhoto === undefined || healthyPhoto === undefined)
					throw new Error('Expected two photos');
				yield* flushReview(t);
				expect(yield* checkedAt(t, healthyJob)).not.toBeNull();
				expect(yield* checkedAt(t, poisonJob)).toBeNull();
				const [healthyState] = yield* rows(
					t,
					'SELECT inspection, scene_embedding IS NOT NULL AS has_scene FROM photo_evidence WHERE id = $1',
					[healthyPhoto]
				);
				expect(present(healthyState)).toEqual({ inspection: 'inspected', has_scene: true });
				const [poisonAttempt1] = yield* rows(
					t,
					'SELECT inspection, scene_embedding IS NULL AS no_scene, scene_attempts FROM photo_evidence WHERE id = $1',
					[poisonPhoto]
				);
				expect(present(poisonAttempt1)).toEqual({
					inspection: 'inspected',
					no_scene: true,
					scene_attempts: 1
				});
				t.clock.advance('2h');
				yield* t.run_due();
				const [poisonAttempt2] = yield* rows(
					t,
					'SELECT scene_attempts FROM photo_evidence WHERE id = $1',
					[poisonPhoto]
				);
				expect(present(poisonAttempt2)).toEqual({ scene_attempts: 2 });
				expect(yield* checkedAt(t, poisonJob)).toBeNull();
				t.clock.advance('2h');
				yield* t.run_due();
				const [poisonAttempt3] = yield* rows(
					t,
					'SELECT scene_embedding IS NULL AS no_scene, scene_attempts FROM photo_evidence WHERE id = $1',
					[poisonPhoto]
				);
				expect(present(poisonAttempt3)).toEqual({ no_scene: true, scene_attempts: 3 });
				expect(yield* checkedAt(t, poisonJob)).not.toBeNull();
				failEmbedSha256 = null;
			})
	);

	it.effect(
		'downscales oversized photos (> 1 MiB) before vision AI instead of dropping them silently',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				failEmbedSha256 = null;
				verdict = () => ({
					suspicious: false,
					reason: 'Downscaled smartphone photo verified.',
					evidence_asset_name: ''
				});
				const oversized = Buffer.concat([JPEG, Buffer.alloc(1_200_000)]);
				const { job } = yield* siteWithJob(t);
				const [photo] = yield* filedPhotos(t, job, [{ name: 'phone-raw.jpg', bytes: oversized }]);
				if (photo === undefined) throw new Error('Expected oversized photo');
				calls.lastInferFiles = 0;
				yield* flushReview(t);
				expect(yield* checkedAt(t, job)).not.toBeNull();
				expect(calls.lastInferFiles).toBe(1);
			})
	);

	it.effect(
		'evidence filed while the only job of a run waits for its answer is seen before the job counts as checked',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				verdict = () => clear;
				const { job } = yield* siteWithJob(t, { title: 'Lone job' });
				yield* message(t, job, 'lone-1');
				onceAskedAbout(
					'Lone job',
					Effect.gen(function* () {
						yield* message(t, job, 'lone-2');
						yield* filedPhotos(t, job, [
							{ name: 'late.jpg', bytes: Buffer.concat([JPEG, Buffer.from('lone-late')]) }
						]);
					})
				);
				yield* flushReview(t);
				const early = yield* review(t, job);
				expect(early.checked && early.unseen > 0).toBe(false);
				yield* flushReview(t);
				expect(yield* review(t, job)).toEqual({ checked: true, unseen: 0 });
				expect(askedAbout('Lone job')).toHaveLength(2);
				expect(yield* runStates(t)).toEqual([]);
			})
	);

	it.effect(
		'evidence that lands between the commit of a review and the check of its job leaves the job for a further review',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				verdict = () => clear;
				const { job } = yield* siteWithJob(t, { title: 'Split job' });
				yield* message(t, job, 'split-1');
				yield* t.db.write({
					text: `CREATE FUNCTION late_message() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
						INSERT INTO communication_logs (id, job_assignment_id, message, sent_at, sender, source_message_id)
						SELECT gen_random_uuid(), NEW.job_assignment_id, 'split-2', now(), 'contractor', 'split-2'
						WHERE NOT EXISTS (SELECT 1 FROM communication_logs WHERE source_message_id = 'split-2');
						RETURN NULL; END $$`,
					params: []
				});
				yield* t.db.write({
					text: `CREATE TRIGGER late_message AFTER INSERT ON suspicion_reviews FOR EACH ROW EXECUTE FUNCTION late_message()`,
					params: []
				});
				yield* flushReview(t);
				yield* t.db.write({ text: 'DROP FUNCTION late_message CASCADE', params: [] });
				yield* flushReview(t);
				expect(yield* review(t, job)).toEqual({ checked: true, unseen: 0 });
				expect(askedAbout('Split job')).toHaveLength(2);
				expect(yield* runStates(t)).toEqual([]);
			})
	);

	it.effect(
		'with several jobs in a run, evidence filed after the others were checked is seen before its own job is',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				verdict = () => clear;
				const jobs: { readonly id: Id<'job_assignments'>; readonly title: string }[] = [];
				for (const n of [1, 2, 3, 4, 5, 6, 7]) {
					const title = `Crowd job ${n}`;
					const { job } = yield* siteWithJob(t, { title });
					yield* message(t, job, `crowd-${n}`);
					jobs.push({ id: job, title });
				}
				let started = 0;
				let late: string | null = null;
				whileAsked = (question) =>
					Effect.gen(function* () {
						const job = jobs.find(({ title }) => question.includes(title));
						started += 1;
						if (job === undefined || started !== jobs.length) return;
						for (;;) {
							const [others] = yield* rows(
								t,
								`SELECT count(*)::int AS n FROM job_assignments WHERE title LIKE 'Crowd job %' AND suspicion_checked_at IS NOT NULL`
							);
							if (present(others).n === jobs.length - 1) break;
							yield* Effect.yieldNow;
						}
						late = job.title;
						yield* message(t, job.id, 'crowd-late');
					}).pipe(Effect.orDie);
				yield* flushReview(t);
				yield* flushReview(t);
				whileAsked = () => Effect.void;
				for (const { id } of jobs)
					expect(yield* review(t, id)).toEqual({ checked: true, unseen: 0 });
				expect(jobs.filter(({ title }) => askedAbout(title).length === 2)).toEqual([
					expect.objectContaining({ title: late })
				]);
				expect(questions.filter((question) => question.includes('Crowd job'))).toHaveLength(8);
				expect(yield* runStates(t)).toEqual([]);
			})
	);

	it.effect(
		'evidence filed for one job costs the job reviewed beside it neither its answer nor a second question',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				verdict = () => clear;
				const left = (yield* siteWithJob(t, { title: 'Left job' })).job;
				const right = (yield* siteWithJob(t, { title: 'Right job' })).job;
				yield* message(t, left, 'left-1');
				yield* message(t, right, 'right-1');
				onceAskedAbout('Left job', message(t, left, 'left-2'));
				yield* flushReview(t);
				yield* flushReview(t);
				expect(yield* review(t, left)).toEqual({ checked: true, unseen: 0 });
				expect(yield* review(t, right)).toEqual({ checked: true, unseen: 0 });
				expect(askedAbout('Left job')).toHaveLength(2);
				expect(askedAbout('Right job')).toHaveLength(1);
				expect(yield* runStates(t)).toEqual([]);
			})
	);

	it.effect(
		'a photo is embedded once, whatever is filed or started while its scene is being placed',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				verdict = () => clear;
				const { job, site } = yield* siteWithJob(t, { title: 'Photo job' });
				const first = Buffer.concat([JPEG, Buffer.from('placed-first')]);
				const second = Buffer.concat([JPEG, Buffer.from('placed-second')]);
				yield* filedPhotos(t, job, [{ name: 'first.jpg', bytes: first }]);
				const controller = yield* t.as(yield* person(t, CONTROLLER));
				let due = true;
				const admin = yield* t.as(t.admin);
				let beside: readonly unknown[] = [];
				const filed = yield* Deferred.make<void>();
				whileStoring = (mime) => (mime === 'image/jpeg' ? Effect.void : Deferred.await(filed));
				committed(yield* controller.run('site_handover', { ids: [site] }, JobResult));
				whileEmbedding = (shas) => {
					if (!due || !shas.includes(sha256Of(first))) return Effect.void;
					due = false;
					return Effect.gen(function* () {
						yield* filedPhotos(t, job, [{ name: 'second.jpg', bytes: second }]);
						committed(
							yield* controller.run(
								'review_job_assignment_suspicion',
								{ assignment_id: job },
								JobResult
							)
						);
						// the handover's end wakes the host: once the link beside them ran, the reviews due had their chance to start
						committed(yield* admin.run('link_contractor_assignments', {}, JobResult));
						t.clock.advance('3s');
						yield* Deferred.succeed(filed, undefined);
						for (;;) {
							const [other] = yield* rows(
								t,
								`SELECT state FROM sys_run WHERE automation = 'link_contractor_assignments' ORDER BY id DESC LIMIT 1`
							);
							if (present(other).state === 'succeeded') break;
							yield* Effect.yieldNow;
						}
						beside = yield* rows(
							t,
							`SELECT state, cause FROM sys_run WHERE automation = 'review_job_assignment_suspicion' AND state IN ('queued', 'running') AND due_at <= $1::timestamptz ORDER BY state DESC, cause`,
							[t.clock.now()]
						);
					}).pipe(Effect.orDie);
				};
				yield* flushReview(t);
				yield* flushReview(t);
				whileEmbedding = () => Effect.void;
				whileStoring = () => Effect.void;
				expect(beside).toEqual([
					{ state: 'running', cause: 'write' },
					{ state: 'queued', cause: 'start' },
					{ state: 'queued', cause: 'write' }
				]);
				expect(embedded.filter((sha) => sha === sha256Of(first))).toHaveLength(1);
				expect(embedded.filter((sha) => sha === sha256Of(second))).toHaveLength(1);
				expect(yield* review(t, job)).toEqual({ checked: true, unseen: 0 });
				expect(yield* runStates(t)).toEqual([]);
			})
	);
});
