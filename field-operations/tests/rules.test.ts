import { present } from './test-runtime.js';
import { Instant, PlainDate, type Id, type UpdateInput } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, type Caller } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { createHash } from 'node:crypto';
/**
 * The data rules, one light check each: site identity and its location, dispatch stamps and the review reset, and a
 * human finding composed and resolved once. Photo provenance is `review.test.ts`.
 */
import { expect, it, layer } from '@effect/vitest';
import { siteKey } from '../src/lib/site-key.ts';
import { fixtureId } from './test-runtime.js';
import {
	committed,
	completedRun,
	CONTRACTOR,
	CONTROLLER,
	person,
	rootRows,
	rows,
	shared,
	siteWithJob,
	target
} from './kit.ts';
/** One site as the caller reads it, or `null`. */
const siteRow = Effect.fnUntraced(function* (as: Caller, site: Id<'sites'>) {
	return (
		rootRows(yield* as.query({ sites: { where: { id: { eq: site } }, limit: 1 } }), 'sites')[0] ??
		null
	);
});
it('a Singapore address is its postal code plus its unit, spelled one way', () => {
	expect(siteKey('12 Sample Avenue, Singapore 100012', null)).toBe('100012');
	expect(siteKey('Blk 460133', '#5-12')).toBe('460133#05-12');
	expect(siteKey('Blk 460133 #5-12', null)).toBe('460133');
	expect(siteKey('Sample Court 7, Singapore', '02-06')).toBe('SAMPLE COURT 7#02-06');
	expect(siteKey('12  Block  Road Street Drive Avenue', null)).toBe('12 BLK RD ST DR AVE');
	expect(siteKey('3 SAMPLE CLOSE SINGAPORE 100003', '16-03')).toBe('100003#16-03');
});
layer(shared())('field-operations rules', (it) => {
	it.effect('an address already filed is refused at its location', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const as = yield* t.as(t.member(CONTROLLER));
			committed(
				yield* as.act({
					'sites.create': [
						{ location: { lat: 1.34, lng: 103.77 }, address: '12 Sample Ave, S100012' }
					]
				})
			);
			expect(
				yield* Effect.flip(
					as.act({
						'sites.create': [
							{
								location: { lat: 1.34, lng: 103.77 },
								address: '12 Sample Avenue, Singapore 100012'
							}
						]
					})
				)
			).toMatchObject({
				_tag: 'ActRefused',
				key: 'errors.site_address_exists',
				message: expect.stringMatching(/^A site at this address already exists: .+\.$/),
				field: 'location'
			});
		})
	);
	it.effect('requires a location on writes and derives the title, keeping the unit', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const as = yield* t.as(t.member(CONTROLLER));
			expect(
				yield* Effect.flip(as.act({ 'sites.create': [{ address: 'Unresolved address' }] }))
			).toMatchObject({
				_tag: 'ActRefused',
				key: 'errors.site_location_required',
				field: 'location'
			});
			const [created] = committed(
				yield* as.act({
					'sites.create': [{ location: { lat: 1.34, lng: 103.77 }, unit_number: '05-12' }]
				})
			);
			const site = fixtureId('sites', created);
			expect(yield* siteRow(as, site)).toMatchObject({
				name: '1.34, 103.77',
				unit_number: '05-12'
			});
			committed(
				yield* as.act({
					'sites.update': [
						{
							target: yield* target(t, 'sites', site),
							set: {
								location: { lat: 1.35, lng: 103.78 },
								address: 'Resolved map address, Singapore 100013'
							}
						}
					]
				})
			);
			expect(yield* siteRow(as, site)).toMatchObject({
				name: 'Resolved map address, Singapore 100013',
				unit_number: '05-12'
			});
		})
	);
	it.effect(
		'a local contractor number links the member and dispatches; completing stamps once, and any change but the stamp makes the job unread',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { job } = yield* siteWithJob(t);
				const as = yield* t.as(t.member(CONTROLLER));
				const read = Effect.fnUntraced(function* () {
					return present((yield* rows(t, `SELECT * FROM job_assignments WHERE id = $1`, [job]))[0]);
				});
				const bob = yield* person(t, CONTRACTOR, '+6581234567');
				const alice = yield* person(t, CONTRACTOR, '+6587654321');
				// a local number names the member stored with +65
				committed(
					yield* as.act({
						'job_assignments.update': [
							{
								target: yield* target(t, 'job_assignments', job),
								set: { assignee_contact: '8123 4567' }
							}
						]
					})
				);
				expect(yield* read()).toMatchObject({ status: 'pending', assignee_user_id: bob.id });
				const dispatched = (yield* read()).dispatched_at;
				expect(dispatched).not.toBeNull();
				// switching directly to another workspace member clears stale assignee_contact cleanly
				committed(
					yield* as.act({
						'job_assignments.update': [
							{
								target: yield* target(t, 'job_assignments', job),
								set: {
									assignee_user_id: fixtureId('sys_user', alice.id),
									assignee_contact: null
								}
							}
						]
					})
				);
				expect(yield* read()).toMatchObject({
					assignee_user_id: alice.id,
					assignee_contact: null
				});
				committed(
					yield* as.act({
						'job_assignments.update': [
							{ target: yield* target(t, 'job_assignments', job), set: { status: 'completed' } }
						]
					})
				);
				const completed = (yield* read()).completed_at;
				t.clock.advance('1h');
				committed(
					yield* as.act({
						'job_assignments.update': [
							{ target: yield* target(t, 'job_assignments', job), set: { summary: 'done' } }
						]
					})
				);
				expect(yield* read()).toMatchObject({
					dispatched_at: dispatched,
					completed_at: completed,
					suspicion_checked_at: null
				});
			})
	);
	it.effect('a contractor hears once of the jobs they are handed, and of nothing else', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ann = yield* person(t, CONTRACTOR, '+6591234567');
			const ben = yield* person(t, CONTRACTOR);
			const controller = yield* person(t, CONTROLLER);
			const as = yield* t.as(controller);
			/** The notices that reached `member`, oldest first. */
			const heard = Effect.fnUntraced(function* (member: string) {
				yield* t.run_due();
				return (yield* rows(
					t,
					`SELECT title, body, link FROM sys_notification WHERE member = $1 ORDER BY at, title`,
					[member]
				)).map(({ title, body, link }) => ({ title, body, link }));
			});
			// work filed under a new site: two jobs of one write are one notice
			committed(
				yield* as.act({
					'sites.create': [
						{
							location: { lat: 1.34, lng: 103.77 },
							address: '9 Notice Road, Singapore 100099',
							job_assignments: ['First fitting', 'Second fitting'].map((title) => ({
								title,
								scheduled_for: PlainDate.make('2026-09-25'),
								description: 'Grab bars',
								assignee_contact: '9123 4567'
							}))
						}
					]
				})
			);
			expect(yield* heard(ann.id)).toMatchObject([
				{ title: '2 new jobs', link: { path: '/app/field_ops_contractor/jobs' } }
			]);
			const { job } = yield* siteWithJob(t, { title: 'Ramp check' });
			const change = Effect.fnUntraced(function* (set: UpdateInput<'job_assignments'>) {
				committed(
					yield* as.act({
						'job_assignments.update': [{ target: yield* target(t, 'job_assignments', job), set }]
					})
				);
			});
			yield* change({ assignee_user_id: fixtureId('sys_user', ben.id) });
			const handed = {
				title: 'New job',
				body: 'Ramp check (2026-09-25)',
				link: { model: 'job_assignments', id: job }
			};
			expect(yield* heard(ben.id)).toMatchObject([handed]);
			// a later change, taking it back, and the controller's own jobs are no news
			yield* change({ summary: 'Bring the long bars' });
			yield* change({ assignee_user_id: null });
			yield* change({ assignee_user_id: fixtureId('sys_user', controller.id) });
			expect(yield* heard(ben.id)).toHaveLength(1);
			expect(yield* heard(controller.id)).toEqual([]);
			// handed over again it is a new job again; finished work never is
			yield* change({ assignee_user_id: fixtureId('sys_user', ben.id) });
			expect(yield* heard(ben.id)).toMatchObject([handed, handed]);
			yield* change({ status: 'completed', assignee_user_id: fixtureId('sys_user', ann.id) });
			expect(yield* heard(ann.id)).toHaveLength(1);
		})
	);
	it.effect('a human finding composes its basis and is resolved once', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const { job } = yield* siteWithJob(t);
			const controller = yield* person(t, CONTROLLER);
			const as = yield* t.as(controller);
			const [createdFinding] = committed(
				yield* as.act({
					'suspicious_activity_logs.create': [
						{ job_assignment_id: job, reason: 'Two sites in one set' }
					]
				})
			);
			const finding = fixtureId('suspicious_activity_logs', createdFinding);
			const stored = present(
				(yield* rows(t, `SELECT basis, source_key FROM suspicious_activity_logs WHERE id = $1`, [
					finding
				]))[0]
			);
			expect(stored.basis).toMatchObject({
				kind: 'human_judgement',
				reason: 'Two sites in one set'
			});
			const basis = JSON.stringify({
				kind: 'human_judgement',
				reason: 'Two sites in one set',
				evidence_id: null
			});
			expect(stored.source_key).toBe(
				`human:${job}:${createHash('sha256').update(basis).digest('hex')}`
			);
			const resolve = Effect.fnUntraced(function* (resolution: string) {
				const started = yield* as.run(
					'suspicious_activity_logs_resolve',
					{ finding: [finding], resolution },
					JobResult
				);
				if (started.kind !== 'committed') throw new Error('The finding resolution did not start.');
				return yield* completedRun(t, started.output.id);
			});
			expect(yield* resolve('Same site, two doors')).toMatchObject({ state: 'succeeded' });
			const resolved = yield* rows(
				t,
				'SELECT resolution, resolved_at, resolved_by FROM suspicious_activity_logs WHERE id = $1',
				[finding]
			);
			// the run's trigger is the controller who started it
			expect(resolved).toMatchObject([
				{ resolution: 'Same site, two doors', resolved_by: controller.id }
			]);
			expect(yield* resolve('again')).toMatchObject({
				state: 'failed',
				error: { code: 'refused' }
			});
			expect(
				yield* Effect.flip(
					as.act({
						'suspicious_activity_logs.create': [
							{ job_assignment_id: job, origin: 'automation', reason: 'x' }
						]
					})
				)
			).toMatchObject({
				_tag: 'ActRefused',
				key: 'errors.finding_basis_required'
			});
		})
	);
	it.effect(
		'a controller neither forges an AI review nor closes a finding in someone else’s name',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { job } = yield* siteWithJob(t);
				const controller = yield* person(t, CONTROLLER);
				const colleague = yield* person(t, CONTROLLER);
				const as = yield* t.as(controller);
				const [createdFinding] = committed(
					yield* as.act({
						'suspicious_activity_logs.create': [{ job_assignment_id: job, reason: 'Two doors' }]
					})
				);
				const finding = fixtureId('suspicious_activity_logs', createdFinding);
				expect(
					yield* Effect.flip(
						as.act({
							'suspicious_activity_logs.update': [
								{
									target: yield* target(t, 'suspicious_activity_logs', finding),
									set: {
										resolution: 'Closed for a colleague',
										resolved_at: Instant.make('2026-09-25T10:00:00.000Z'),
										resolved_by: fixtureId('sys_user', colleague.id)
									}
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });
				expect(
					yield* Effect.flip(
						as.act({
							'suspicion_reviews.create': [
								{
									job_assignment_id: job,
									basis_hash: 'forged',
									basis: {
										kind: 'review',
										assignment: {
											id: job,
											site_id: 'site',
											title: 'Forged',
											nature: null,
											scheduled_for: '2026-09-25',
											description: '',
											status: 'pending',
											summary: null
										},
										job: {
											id: job,
											title: 'Forged',
											nature: null,
											scheduled_for: '2026-09-25',
											description: ''
										},
										photos: [],
										candidates: [],
										communications: []
									},
									suspicious: false,
									reason: 'Nothing to see',
									model: 'default',
									reviewed_at: Instant.make('2026-09-25T10:00:00.000Z'),
									source_key: 'forged'
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });
			})
	);
});
