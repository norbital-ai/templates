import { Instant, PlainDate, type WriteInput } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { expect, layer } from '@effect/vitest';
import { committed, JobResult, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import {
	CONTRACTOR,
	CONTROLLER,
	filePhoto,
	filesAndAi,
	person,
	rows,
	shared,
	siteWithJob
} from './kit.ts';
import { fixtureId, present } from './test-runtime.js';

const WHATSAPP = ['field_ops_whatsapp'];

layer(shared({ ports: filesAndAi() }), { excludeTestServices: true })(
	'field-operations access',
	(it) => {
		it.effect(
			'a contractor reads and progresses their own assignments only, never writes completed_at, and never reads review ledgers',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const me = yield* person(t, CONTRACTOR);
					const mine = yield* siteWithJob(t, { assignee_user_id: fixtureId('sys_user', me.id) });
					const theirs = yield* siteWithJob(t);
					const as = yield* t.as(me);
					expect(
						(yield* as.query.job_assignments({ name: 'contractor', limit: 50 })).rows.map(
							(r) => r.id
						)
					).toEqual([mine.job]);
					expect(
						(yield* as.query.sites({
							name: 'contractor',
							limit: 50,
							omit: ['job_assignments']
						})).rows.map((r) => r.id)
					).toEqual([mine.site]);
					committed(
						yield* (yield* t.as(t.member(CONTROLLER))).create.job_assignments([
							{
								site_id: mine.site,
								title: 'Someone else’s work',
								scheduled_for: PlainDate.make('2026-09-25'),
								description: 'Not theirs'
							}
						])
					);
					const sites = (yield* as.query.sites({ name: 'contractor' })).rows;
					expect(
						sites.map((r) =>
							Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ id: Schema.String })))(
								r['job_assignments']
							).map((job) => job.id)
						)
					).toEqual([[mine.job]]);
					expect(
						yield* Effect.flip(as.query.suspicion_reviews({ name: 'row', limit: 1 }))
					).toMatchObject({ _tag: 'ReadFailed' });
					committed(
						yield* as.update.job_assignments([
							{
								target: yield* t.target('job_assignments', mine.job),
								set: { status: 'completed', summary: 'Installed' }
							}
						])
					);
					expect(
						yield* Effect.flip(
							as.update.job_assignments([
								{
									target: yield* t.target('job_assignments', theirs.job),
									set: { status: 'completed' }
								}
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(
							as.update.job_assignments([
								{
									target: yield* t.target('job_assignments', mine.job),
									set: { title: 'Renamed' }
								}
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });
				})
		);

		it.effect(
			'a contractor is refused from controller-only automations (resolve, handover, import)',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const contractor = yield* person(t, CONTRACTOR);
					const controller = yield* person(t, CONTROLLER);
					const { site, job } = yield* siteWithJob(t, {
						assignee_user_id: fixtureId('sys_user', contractor.id)
					});
					const finding = committed(
						yield* (yield* t.as(controller)).create.suspicious_activity_logs([
							{ job_assignment_id: job, reason: 'Check site' }
						])
					).of('suspicious_activity_logs').id;
					const as = yield* t.as(contractor);
					expect(
						yield* Effect.flip(
							as.run(
								'suspicious_activity_logs_resolve',
								{ finding: [finding], resolution: 'Self-closed' },
								JobResult
							)
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(as.run('site_handover', { ids: [site] }, JobResult))
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(
							as.run('review_job_assignment_suspicion', { assignment_id: job }, JobResult)
						)
					).toMatchObject({ _tag: 'ActRefused' });
					const csv = yield* (yield* t.as(controller)).upload(
						'job_assignments_import_work_orders.$input.file',
						{
							name: 'orders.csv',
							mime: 'text/csv',
							bytes: new TextEncoder().encode('title,scheduled_for,description\n')
						}
					);
					if (csv.kind !== 'committed') throw new Error(JSON.stringify(csv));
					expect(
						yield* Effect.flip(
							as.run('job_assignments_import_work_orders', { file: csv.output }, JobResult)
						)
					).toMatchObject({ _tag: 'ActRefused' });
				})
		);

		it.effect(
			'the WhatsApp envoy updates progress with nested photos and messages, and is refused direct photo creates, reassignments, deletes, and review reads',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const contractor = yield* person(t, CONTRACTOR, '+6598765432');
					const { site, job } = yield* siteWithJob(t, {
						assignee_user_id: fixtureId('sys_user', contractor.id)
					});
					const wa = yield* t.as(t.member(WHATSAPP));
					expect(
						(yield* wa.query.sites({ name: 'row', where: { id: { eq: site } }, limit: 1 })).rows
					).toHaveLength(1);
					const up = yield* wa.upload('photo_evidence.photo', {
						name: 'wa-photo.jpg',
						mime: 'image/jpeg',
						bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
					});
					if (up.kind !== 'committed') throw new Error(JSON.stringify(up));
					committed(
						yield* wa.update.job_assignments([
							{
								target: yield* t.target('job_assignments', job),
								set: {
									status: 'completed',
									summary: 'Done via WhatsApp',
									photo_evidence: {
										create: [
											{
												photo: up.output,
												source: {
													kind: 'message',
													integration: 'whatsapp',
													conversation_id: 'chat-wa-1',
													message_id: 'msg-wa-1',
													attachment_id: 'att-wa-1',
													sender_id: '6598765432@s.whatsapp.net',
													sent_at: Instant.make('2026-09-25T10:00:00.000Z')
												}
											}
										]
									},
									communication_logs: {
										create: [
											{
												message: 'All bars fitted.',
												sent_at: Instant.make('2026-09-25T10:00:00.000Z'),
												sender: '6598765432@s.whatsapp.net',
												source_message_id: 'msg-wa-1'
											}
										]
									}
								}
							}
						])
					);
					expect(
						yield* rows(
							t,
							'SELECT sender_user_id FROM communication_logs WHERE source_message_id = $1',
							['msg-wa-1']
						)
					).toEqual([{ sender_user_id: contractor.id }]);
					expect(
						yield* rows(
							t,
							'SELECT sender_user_id FROM photo_evidence WHERE job_assignment_id = $1',
							[job]
						)
					).toEqual([{ sender_user_id: contractor.id }]);
					expect(yield* Effect.flip(filePhoto(wa, job))).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(
							wa.create.job_assignments([
								{
									site_id: site,
									title: 'Unauthorized',
									scheduled_for: PlainDate.make('2026-09-25'),
									description: 'No'
								}
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(
							wa.update.job_assignments([
								{
									target: yield* t.target('job_assignments', job),
									set: { assignee_user_id: null }
								}
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(
							wa.update.job_assignments([
								{
									target: yield* t.target('job_assignments', job),
									set: { status: 'pending' }
								}
							])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(
							wa.delete.job_assignments([{ target: yield* t.target('job_assignments', job) }])
						)
					).toMatchObject({ _tag: 'ActRefused' });
					expect(
						yield* Effect.flip(wa.query.suspicion_reviews({ name: 'row', limit: 1 }))
					).toMatchObject({ _tag: 'ReadFailed' });
					expect(
						yield* Effect.flip(wa.query.suspicious_activity_logs({ name: 'row', limit: 1 }))
					).toMatchObject({ _tag: 'ReadFailed' });
				})
		);

		it.effect('the review stamps an unchecked job once, and fills a photo’s facts once', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { job } = yield* siteWithJob(t);
				const review = yield* t.as(t.member(['suspicion_review_automation']));
				const stamp = Effect.fnUntraced(function* () {
					const at = yield* t.target('job_assignments', job);
					const acts: WriteInput<'job_assignments.update'> = [
						{
							target: at,
							set: { suspicion_checked_at: Instant.make('2026-09-25T10:00:00.000Z') }
						}
					];
					return yield* review.update.job_assignments(acts);
				});
				committed(yield* stamp());
				expect(yield* Effect.flip(stamp())).toMatchObject({ _tag: 'ActRefused' });
				expect(
					yield* Effect.flip(
						review.update.job_assignments([
							{ target: yield* t.target('job_assignments', job), set: { status: 'completed' } }
						])
					)
				).toMatchObject({ _tag: 'ActRefused' });
				const [row] = yield* rows(
					t,
					`SELECT suspicion_checked_at FROM job_assignments WHERE id = $1`,
					[job]
				);
				expect(present(row).suspicion_checked_at).not.toBeNull();
			})
		);

		it.effect('a contractor files photos on their own jobs only, and no messages', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const me = yield* person(t, CONTRACTOR);
				const mine = yield* siteWithJob(t, { assignee_user_id: fixtureId('sys_user', me.id) });
				const theirs = yield* siteWithJob(t);
				const as = yield* t.as(me);
				expect(yield* Effect.flip(filePhoto(as, theirs.job))).toMatchObject({
					_tag: 'ActRefused',
					code: 'not_found',
					field: 'job_assignment_id'
				});
				committed(yield* filePhoto(as, mine.job));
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
					yield* as.create.photo_evidence([
						{ job_assignment_id: mine.job, photo: secondUpload.output },
						{ job_assignment_id: mine.job, photo: thirdUpload.output }
					])
				);
				expect(
					yield* rows(
						t,
						'SELECT job_assignment_id FROM photo_evidence WHERE job_assignment_id = $1 ORDER BY created_at',
						[mine.job]
					)
				).toEqual([
					{ job_assignment_id: mine.job },
					{ job_assignment_id: mine.job },
					{ job_assignment_id: mine.job }
				]);
				const contractorPhotos = (yield* as.query.photo_evidence({
					name: 'contractor',
					where: { job_assignment_id: { eq: mine.job } },
					order_by: 'created_at'
				})).rows;
				expect(contractorPhotos).toHaveLength(3);
				expect(contractorPhotos.every((p) => p['source'] != null && p['photo'] != null)).toBe(true);
				expect(
					yield* Effect.flip(
						as.create.communication_logs([
							{
								job_assignment_id: mine.job,
								message: 'Installed',
								sent_at: Instant.make('2026-09-25T09:00:00.000Z'),
								sender: me.id,
								source_message_id: 'contractor-typed-1'
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused' });
			})
		);

		it.effect('a photo moves directly from pending to inspected with exactly its facts, once', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { job } = yield* siteWithJob(t);
				const filed = yield* filePhoto(yield* t.as(t.admin), job);
				if (filed.kind !== 'committed') throw new Error(JSON.stringify(filed));
				const photo = fixtureId(
					'photo_evidence',
					filed.records.find((record) => record.model === 'photo_evidence')?.id
				);
				const review = yield* t.as(t.member(['suspicion_review_automation']));
				type PhotoUpdate = Extract<WriteInput<'photo_evidence.update'>, readonly unknown[]>[number];
				const move = Effect.fnUntraced(function* (set: PhotoUpdate['set']) {
					return yield* review.update.photo_evidence([
						{ target: yield* t.target('photo_evidence', photo), set }
					]);
				});
				const vector = Array.from({ length: 256 }, (_, i) => (i === 0 ? 1 : 0));
				const facts = { sha256: 'a'.repeat(64), perceptual_embedding: vector } as const;
				const state = Effect.fnUntraced(function* () {
					return present(
						(yield* rows(t, 'SELECT inspection, sha256 FROM photo_evidence WHERE id = $1', [
							photo
						]))[0]
					);
				});
				expect(yield* state()).toMatchObject({ inspection: 'pending', sha256: null });
				expect(yield* Effect.flip(move(facts))).toMatchObject({ _tag: 'ActRefused' });
				expect(yield* Effect.flip(move({ inspection: 'inspected' }))).toMatchObject({
					_tag: 'ActRefused'
				});
				expect(
					yield* Effect.flip(
						move({ inspection: 'failed', inspection_failure_reason: 'x', ...facts })
					)
				).toMatchObject({ _tag: 'ActRefused' });
				committed(
					yield* move({ inspection: 'inspected', ...facts, flags: ['missing_geolocation'] })
				);
				expect(yield* state()).toMatchObject({ inspection: 'inspected', sha256: 'a'.repeat(64) });
				expect(yield* Effect.flip(move({ flags: ['low_quality'] }))).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.photo_already_inspected'
				});
				committed(yield* move({ scene_embedding: vector, scene_attempts: 1 }));
				expect(yield* Effect.flip(move({ scene_embedding: vector }))).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.photo_already_inspected'
				});
			})
		);
	}
);
