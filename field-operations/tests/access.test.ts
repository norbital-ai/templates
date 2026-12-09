import { Instant, PlainDate, type ActInput } from '@norbital-ai/fuselage';
import { present } from './test-runtime.js';
import { Schema, Effect } from 'effect';
/**
 * Who may do what: a contractor reads and progresses only the jobs they hold (and their sites, photos and messages),
 * never the review ledgers; the review automation writes one transition each.
 */
import { expect, it } from '@effect/vitest';
import {
	committed,
	CONTRACTOR,
	CONTROLLER,
	filePhoto,
	filesAndAi,
	person,
	rootRows,
	rows,
	siteWithJob,
	target,
	workspace
} from './kit.ts';
import { fixtureId } from './test-runtime.js';
it.live(
	'a contractor reads and progresses their own assignments only, and never the review ledgers',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const me = yield* person(t, CONTRACTOR);
			const mine = yield* siteWithJob(t, { assignee_user_id: fixtureId('sys_user', me.id) });
			const theirs = yield* siteWithJob(t);
			const as = yield* t.as(me);
			expect(
				rootRows(
					yield* as.query({ job_assignments: { output: 'contractor', limit: 50 } }),
					'job_assignments'
				).map((r) => r.id)
			).toEqual([mine.job]);
			expect(
				rootRows(yield* as.query({ sites: { output: 'contractor', limit: 50 } }), 'sites').map(
					(r) => r.id
				)
			).toEqual([mine.site]);
			// a site's other work stays out of its job layer
			committed(
				yield* (yield* t.as(t.member(CONTROLLER))).act({
					'job_assignments.create': [
						{
							site_id: mine.site,
							title: 'Someone else’s work',
							scheduled_for: PlainDate.make('2026-09-25'),
							description: 'Not theirs'
						}
					]
				})
			);
			const sites = rootRows(
				yield* as.query({ sites: { output: 'contractor', job_assignments: {} } }),
				'sites'
			);
			expect(
				sites.map((r) =>
					Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ id: Schema.String })))(
						r['job_assignments']
					).map((job) => job.id)
				)
			).toEqual([[mine.job]]);
			yield* Effect.tryPromise({
				try: () =>
					expect(
						Effect.runPromise(as.query({ suspicion_reviews: { limit: 1 } }))
					).rejects.toThrow(),
				catch: (cause) => new TestIoFailed({ message: String(cause) })
			});
			committed(
				yield* as.act({
					'job_assignments.update': [
						{
							target: yield* target(t, 'job_assignments', mine.job),
							set: { status: 'completed', summary: 'Installed' }
						}
					]
				})
			);
			// their report's effect runs as them and schedules the review
			yield* t.run_due();
			expect(
				yield* rows(
					t,
					"SELECT state FROM sys_run WHERE automation = 'job_assignments.effect.update'"
				)
			).toEqual([{ state: 'succeeded' }]);
			expect(
				yield* Effect.flip(
					as.act({
						'job_assignments.update': [
							{
								target: yield* target(t, 'job_assignments', theirs.job),
								set: { status: 'completed' }
							}
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused' });
			expect(
				yield* Effect.flip(
					as.act({
						'job_assignments.update': [
							{ target: yield* target(t, 'job_assignments', mine.job), set: { title: 'Renamed' } }
						]
					})
				)
			).toMatchObject({ _tag: 'ActRefused' });
		})
);
it.live('the review stamps an unchecked job once, and fills a photo’s facts once', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const { job } = yield* siteWithJob(t);
		const review = yield* t.as(t.member(['suspicion_review_automation']));
		const stamp = Effect.fnUntraced(function* () {
			const at = yield* target(t, 'job_assignments', job);
			const acts: ActInput<'job_assignments.update'> = [
				{ target: at, set: { suspicion_checked_at: Instant.make('2026-09-25T10:00:00.000Z') } }
			];
			return yield* review.act({ 'job_assignments.update': acts });
		});
		committed(yield* stamp());
		expect(yield* Effect.flip(stamp())).toMatchObject({ _tag: 'ActRefused' });
		expect(
			yield* Effect.flip(
				review.act({
					'job_assignments.update': [
						{ target: yield* target(t, 'job_assignments', job), set: { status: 'completed' } }
					]
				})
			)
		).toMatchObject({ _tag: 'ActRefused' });
		const [row] = yield* rows(t, `SELECT suspicion_checked_at FROM job_assignments WHERE id = $1`, [
			job
		]);
		expect(present(row).suspicion_checked_at).not.toBeNull();
	})
);
it.live('a contractor files photos on their own jobs only, and no messages', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ ports: filesAndAi() });
		const me = yield* person(t, CONTRACTOR);
		const mine = yield* siteWithJob(t, { assignee_user_id: fixtureId('sys_user', me.id) });
		const theirs = yield* siteWithJob(t);
		const as = yield* t.as(me);
		// another contractor's job is not even readable to them: the link is refused before the grant's own scope
		expect(yield* Effect.flip(filePhoto(as, theirs.job))).toMatchObject({
			_tag: 'ActRefused',
			code: 'not_found',
			field: 'job_assignment_id'
		});
		committed(yield* filePhoto(as, mine.job));
		// multiple in-app photo uploads in one act succeed and are readable back through the contractor output
		const secondUpload = yield* as.upload('photo_evidence.photo', {
			name: 'after-1.jpg',
			mime: 'image/jpeg',
			bytes: new Uint8Array([1, 2, 3, 4])
		});
		const thirdUpload = yield* as.upload('photo_evidence.photo', {
			name: 'after-2.jpg',
			mime: 'image/jpeg',
			bytes: new Uint8Array([5, 6, 7, 8])
		});
		if (secondUpload.kind !== 'committed' || thirdUpload.kind !== 'committed')
			throw new Error('Expected photo uploads to commit');
		committed(
			yield* as.act({
				'photo_evidence.create': [
					{ job_assignment_id: mine.job, photo: secondUpload.output },
					{ job_assignment_id: mine.job, photo: thirdUpload.output }
				]
			})
		);
		expect(
			yield* rows(t, 'SELECT job_assignment_id FROM photo_evidence ORDER BY created_at')
		).toEqual([
			{ job_assignment_id: mine.job },
			{ job_assignment_id: mine.job },
			{ job_assignment_id: mine.job }
		]);
		const contractorPhotos = rootRows(
			yield* as.query({
				photo_evidence: {
					output: 'contractor',
					where: { job_assignment_id: { eq: mine.job } },
					fields: ['photo', 'created_at', 'source'],
					order_by: 'created_at'
				}
			}),
			'photo_evidence'
		);
		expect(contractorPhotos).toHaveLength(3);
		expect(contractorPhotos.every((p) => p['source'] != null && p['photo'] != null)).toBe(true);
		// messages are the WhatsApp envoy's to file, on any job
		expect(
			yield* Effect.flip(
				as.act({
					'communication_logs.create': [
						{
							job_assignment_id: mine.job,
							message: 'Installed',
							sent_at: Instant.make('2026-09-25T09:00:00.000Z'),
							sender: me.id,
							source_message_id: 'contractor-typed-1'
						}
					]
				})
			)
		).toMatchObject({ _tag: 'ActRefused' });
	})
);
it.live('a photo moves pending, claimed, then inspected with exactly its facts, once', () =>
	Effect.gen(function* () {
		const t = yield* workspace({ ports: filesAndAi() });
		const { job } = yield* siteWithJob(t);
		const filed = yield* filePhoto(yield* t.as(t.admin), job);
		if (filed.kind !== 'committed') throw new Error(JSON.stringify(filed));
		const photo = fixtureId(
			'photo_evidence',
			filed.records.find((record) => record.model === 'photo_evidence')?.id
		);
		const review = yield* t.as(t.member(['suspicion_review_automation']));
		type PhotoUpdate = Extract<ActInput<'photo_evidence.update'>, readonly unknown[]>[number];
		const move = Effect.fnUntraced(function* (set: PhotoUpdate['set']) {
			return yield* review.act({
				'photo_evidence.update': [{ target: yield* target(t, 'photo_evidence', photo), set }]
			});
		});
		const vector = Array.from({ length: 256 }, (_, i) => (i === 0 ? 1 : 0));
		const facts = { sha256: 'a'.repeat(64), perceptual_embedding: vector } as const;
		const state = Effect.fnUntraced(function* () {
			return present(
				(yield* rows(
					t,
					'SELECT inspection, sha256, inspection_claimed_at FROM photo_evidence WHERE id = $1',
					[photo]
				))[0]
			);
		});
		expect(yield* state()).toMatchObject({ inspection: 'pending', sha256: null });
		// facts before the claim, and a claim that skips to a verdict, are refused
		expect(yield* Effect.flip(move(facts))).toMatchObject({ _tag: 'ActRefused' });
		expect(yield* Effect.flip(move({ inspection: 'inspected', ...facts }))).toMatchObject({
			_tag: 'ActRefused'
		});
		committed(yield* move({ inspection: 'claimed' }));
		expect((yield* state()).inspection_claimed_at).not.toBeNull();
		// a verdict carries exactly its state's facts
		expect(yield* Effect.flip(move({ inspection: 'inspected' }))).toMatchObject({
			_tag: 'ActRefused'
		});
		expect(
			yield* Effect.flip(move({ inspection: 'failed', inspection_failure_reason: 'x', ...facts }))
		).toMatchObject({ _tag: 'ActRefused' });
		committed(yield* move({ inspection: 'inspected', ...facts, flags: ['missing_geolocation'] }));
		expect(yield* state()).toMatchObject({ inspection: 'inspected', sha256: 'a'.repeat(64) });
		// inspected facts are written once; only a missing scene is filled
		expect(yield* Effect.flip(move({ flags: ['low_quality'] }))).toMatchObject({
			_tag: 'ActRefused',
			key: 'errors.photo_already_inspected'
		});
		committed(yield* move({ scene_embedding: vector }));
		expect(yield* Effect.flip(move({ scene_embedding: vector }))).toMatchObject({
			_tag: 'ActRefused',
			key: 'errors.photo_already_inspected'
		});
	})
);
class TestIoFailed extends Schema.TaggedError<TestIoFailed>()('TestIoFailed', {
	message: Schema.String
}) {}
