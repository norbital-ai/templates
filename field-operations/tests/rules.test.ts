import { present, fixtureId } from './test-runtime.js';
import { Instant, PlainDate, type Id, type UpdateInput } from '@norbital-ai/fuselage';
import { committed, JobResult, TestWorkspace, type Caller } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { createHash } from 'node:crypto';
import { expect, it, layer } from '@effect/vitest';
import { siteKey } from '../src/lib/site-key.ts';
import {
	completedRun,
	CONTRACTOR,
	CONTROLLER,
	person,
	rows,
	shared,
	siteWithJob,
	TestAi
} from './kit.ts';

const siteRow = Effect.fnUntraced(function* (as: Caller, site: Id<'sites'>) {
	return (
		(yield* as.query.sites({ name: 'row', where: { id: { eq: site } }, limit: 1 })).rows[0] ?? null
	);
});

it('a Singapore address is its postal code plus its unit, spelled one way', () => {
	expect(siteKey('12 Sample Avenue, Singapore 100012', null)).toBe('100012');
	expect(siteKey('Blk 460133', '#5-12')).toBe('460133#05-12');
	expect(siteKey('Blk 460133 #5-12', null)).toBe('460133#05-12');
	expect(siteKey('Blk 460133 #B1-02', null)).toBe('460133#B1-02');
	expect(siteKey('Sample Court 7, Singapore', '02-06')).toBe('SAMPLE COURT 7#02-06');
	expect(siteKey('12  Block  Road Street Drive Avenue', null)).toBe('12 BLK RD ST DR AVE');
	expect(siteKey('3 SAMPLE CLOSE SINGAPORE 100003', '16-03')).toBe('100003#16-03');
});

layer(shared({ ports: TestAi }), { excludeTestServices: true })('field-operations rules', (it) => {
	it.effect('an address already filed is refused at its location', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const as = yield* t.as(t.member(CONTROLLER));
			committed(
				yield* as.create.sites([
					{ location: { lat: 1.34, lng: 103.77 }, address: '12 Sample Ave, S100012' }
				])
			);
			expect(
				yield* Effect.flip(
					as.create.sites([
						{
							location: { lat: 1.34, lng: 103.77 },
							address: '12 Sample Avenue, Singapore 100012'
						}
					])
				)
			).toMatchObject({
				_tag: 'ActRefused',
				key: 'errors.site_address_exists',
				message: expect.stringMatching(/^A site at this address already exists: .+\.$/),
				field: 'location'
			});
		})
	);

	it.effect('requires a location on writes, strips embedded unit from name, and keeps unit', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const as = yield* t.as(t.member(CONTROLLER));
			expect(
				yield* Effect.flip(as.create.sites([{ address: 'Unresolved address' }]))
			).toMatchObject({
				_tag: 'ActRefused',
				key: 'errors.site_location_required',
				field: 'location'
			});
			const site = committed(
				yield* as.create.sites([{ location: { lat: 1.34, lng: 103.77 }, unit_number: '05-12' }])
			).of('sites').id;
			expect(yield* siteRow(as, site)).toMatchObject({
				name: '1.34, 103.77',
				unit_number: '05-12'
			});
			committed(
				yield* as.update.sites([
					{
						target: yield* t.target('sites', site),
						set: {
							location: { lat: 1.35, lng: 103.78 },
							address: 'Resolved map address #B1-02, Singapore 100013'
						}
					}
				])
			);
			expect(yield* siteRow(as, site)).toMatchObject({
				name: 'Resolved map address, Singapore 100013',
				unit_number: '05-12'
			});
		})
	);

	it.effect(
		'links contact, auto-clears stale assignee_contact on direct member assignment, stamps/clears completed_at on state moves',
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
				committed(
					yield* as.update.job_assignments([
						{
							target: yield* t.target('job_assignments', job),
							set: { assignee_contact: '8123 4567' }
						}
					])
				);
				expect(yield* read()).toMatchObject({ status: 'pending', assignee_user_id: bob.id });
				const dispatched = (yield* read()).dispatched_at;
				expect(dispatched).not.toBeNull();
				committed(
					yield* as.update.job_assignments([
						{
							target: yield* t.target('job_assignments', job),
							set: { assignee_user_id: fixtureId('sys_user', alice.id) }
						}
					])
				);
				expect(yield* read()).toMatchObject({
					assignee_user_id: alice.id,
					assignee_contact: null
				});
				committed(
					yield* as.update.job_assignments([
						{ target: yield* t.target('job_assignments', job), set: { status: 'completed' } }
					])
				);
				const completed = (yield* read()).completed_at;
				expect(completed).not.toBeNull();
				t.clock.advance('1h');
				committed(
					yield* as.update.job_assignments([
						{ target: yield* t.target('job_assignments', job), set: { summary: 'done' } }
					])
				);
				expect(yield* read()).toMatchObject({
					dispatched_at: dispatched,
					completed_at: completed,
					suspicion_checked_at: null
				});
				committed(
					yield* as.update.job_assignments([
						{ target: yield* t.target('job_assignments', job), set: { status: 'pending' } }
					])
				);
				expect((yield* read()).completed_at).toBeNull();
			})
	);

	it.effect(
		'auto-links pending unassigned jobs when a matching contractor joins via link_contractor_assignments',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { job } = yield* siteWithJob(t, { assignee_contact: '+6597776666' });
				const [before] = yield* rows(
					t,
					'SELECT assignee_user_id FROM job_assignments WHERE id = $1',
					[job]
				);
				expect(present(before).assignee_user_id).toBeNull();
				const newcomer = yield* person(t, CONTRACTOR, '+6597776666');
				const admin = yield* t.as(t.admin);
				const started = yield* admin.run('link_contractor_assignments', {}, JobResult);
				if (started.kind !== 'committed') throw new Error('Expected link automation to start');
				expect(yield* completedRun(t, started.output.id)).toMatchObject({
					state: 'succeeded',
					output: { linked: 1 }
				});
				const [after] = yield* rows(
					t,
					'SELECT assignee_user_id, dispatched_at FROM job_assignments WHERE id = $1',
					[job]
				);
				expect(present(after).assignee_user_id).toBe(newcomer.id);
				expect(present(after).dispatched_at).not.toBeNull();
			})
	);

	it.effect('a contractor hears once of the jobs they are handed, and of nothing else', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ann = yield* person(t, CONTRACTOR, '+6591234567');
			const ben = yield* person(t, CONTRACTOR);
			const controller = yield* person(t, CONTROLLER);
			const as = yield* t.as(controller);
			const heard = Effect.fnUntraced(function* (member: string) {
				yield* t.run_due();
				return (yield* rows(
					t,
					`SELECT title, body, link FROM sys_notification WHERE member = $1 ORDER BY at, title`,
					[member]
				)).map(({ title, body, link }) => ({ title, body, link }));
			});
			committed(
				yield* as.create.sites([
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
				])
			);
			expect(yield* heard(ann.id)).toMatchObject([
				{ title: '2 new jobs', link: { path: '/app/field_ops_contractor/jobs' } }
			]);
			const { job } = yield* siteWithJob(t, { title: 'Ramp check' });
			const change = Effect.fnUntraced(function* (set: UpdateInput<'job_assignments'>) {
				committed(
					yield* as.update.job_assignments([
						{ target: yield* t.target('job_assignments', job), set }
					])
				);
			});
			yield* change({ assignee_user_id: fixtureId('sys_user', ben.id) });
			const handed = {
				title: 'New job',
				body: 'Ramp check (2026-09-25)',
				link: { model: 'job_assignments', id: job }
			};
			expect(yield* heard(ben.id)).toMatchObject([handed]);
			yield* change({ summary: 'Bring the long bars' });
			yield* change({ assignee_user_id: null });
			yield* change({ assignee_user_id: fixtureId('sys_user', controller.id) });
			expect(yield* heard(ben.id)).toHaveLength(1);
			expect(yield* heard(controller.id)).toEqual([]);
			yield* change({ assignee_user_id: fixtureId('sys_user', ben.id) });
			expect(yield* heard(ben.id)).toMatchObject([handed, handed]);
			yield* change({ status: 'completed', assignee_user_id: fixtureId('sys_user', ann.id) });
			expect(yield* heard(ann.id)).toHaveLength(1);
		})
	);

	it.effect(
		'a human finding starts open, derives its source_key, and is resolved and locked once',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { job } = yield* siteWithJob(t);
				const controller = yield* person(t, CONTROLLER);
				const as = yield* t.as(controller);
				const finding = committed(
					yield* as.create.suspicious_activity_logs([
						{ job_assignment_id: job, reason: 'Two sites in one set' }
					])
				).of('suspicious_activity_logs').id;
				const stored = present(
					(yield* rows(t, `SELECT status, source_key FROM suspicious_activity_logs WHERE id = $1`, [
						finding
					]))[0]
				);
				expect(stored.status).toBe('open');
				const digestInput = JSON.stringify({
					reason: 'Two sites in one set',
					evidence_id: null
				});
				expect(stored.source_key).toBe(
					`human:${job}:${createHash('sha256').update(digestInput).digest('hex')}`
				);
				const resolve = Effect.fnUntraced(function* (resolution: string) {
					const started = yield* as.run(
						'suspicious_activity_logs_resolve',
						{ finding: [finding], resolution },
						JobResult
					);
					if (started.kind !== 'committed')
						throw new Error('The finding resolution did not start.');
					return yield* completedRun(t, started.output.id);
				});
				expect(yield* resolve('Same site, two doors')).toMatchObject({ state: 'succeeded' });
				const resolved = yield* rows(
					t,
					'SELECT status, resolution, resolved_at, resolved_by FROM suspicious_activity_logs WHERE id = $1',
					[finding]
				);
				expect(resolved).toMatchObject([
					{ status: 'resolved', resolution: 'Same site, two doors', resolved_by: controller.id }
				]);
				expect(present(resolved[0]).resolved_at).not.toBeNull();
				expect(yield* resolve('again')).toMatchObject({
					state: 'failed',
					error: { code: 'locked' }
				});
				expect(
					yield* Effect.flip(
						as.create.suspicious_activity_logs([
							{ job_assignment_id: job, origin: 'automation', reason: 'x' }
						])
					)
				).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.finding_review_required'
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
				const finding = committed(
					yield* as.create.suspicious_activity_logs([
						{ job_assignment_id: job, reason: 'Two doors' }
					])
				).of('suspicious_activity_logs').id;
				expect(
					yield* Effect.flip(
						as.update.suspicious_activity_logs([
							{
								target: yield* t.target('suspicious_activity_logs', finding),
								set: {
									status: 'resolved',
									resolution: 'Closed for a colleague',
									resolved_by: fixtureId('sys_user', colleague.id)
								}
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused' });
				expect(
					yield* Effect.flip(
						as.create.suspicion_reviews([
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
						])
					)
				).toMatchObject({ _tag: 'ActRefused' });
			})
	);
});
