// A person's documents sit on their profile, not on a stint: HR or the person uploads them, the kiosk never
// sees them, and no one else may touch them. An employee reaches their own records only: a colleague's are not theirs
// to read, so a write that names one is refused before any policy check runs.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, type Caller, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import {
	RESIGNED,
	ENTITY,
	pack,
	dueFailing,
	syncAll,
	uuid,
	wholeDays,
	workspace,
	leaveCreate,
	query,
	storedQuery,
	refusal,
	decimalNumber,
	packTerms
} from '../kit.ts';

const NOW = '2026-11-20T02:00:00.000Z';
const PROFILE = idOf('employee_profile', uuid(4));
const seed = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(8000), {}, [], []);
/** The profile as stored now: a write's target at its current revision. */
const profile = (t: Kit) =>
	storedQuery(t, { employee_profile: { where: { id: { eq: PROFILE } }, limit: 1 } }).pipe(
		Effect.map(({ employee_profile }) => {
			const [row] = employee_profile.rows;
			assert.ok(row !== undefined);
			return row;
		})
	);
const file = {
	name: 'birth.pdf',
	mime: 'application/pdf',
	bytes: new TextEncoder().encode('%PDF-1.7')
};

describe("a profile's documents", () => {
	it.live("take the person's own upload, and no one else's", () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const me = yield* t.as(t.member(['employee'], { id: uuid(3) }));
			const uploaded = yield* me.upload('employee_profile.documents', file);
			assert.ok(uploaded.kind === 'committed');
			yield* me.act({
				'employee_profile.update': [
					{ target: yield* profile(t), set: { documents: [uploaded.output] } }
				]
			});
			const [stored] = (yield* storedQuery(t, { employee_profile: { limit: 1 } })).employee_profile
				.rows;
			assert.equal(stored?.documents?.length, 1);
			// employee updates own personal particulars (contact, DOB, bank, documents) directly
			yield* me.act({
				'employee_profile.update': [
					{
						target: yield* profile(t),
						set: {
							name: 'Worker Updated',
							email: 'worker.updated@example.test',
							phone: '+60123456789',
							address: '123 Jalan Ampang, Kuala Lumpur',
							date_of_birth: PlainDate.make('1991-04-15'),
							identity_number: '910415-14-5678',
							gender: 'MALE',
							birth_city: 'Kuala Lumpur',
							bank: {
								bank_name: 'Maybank',
								bank_code: 'MBBEMYKL',
								bank_account_name: 'Worker Updated',
								bank_account_number: '112233445566'
							}
						}
					}
				]
			});
			const [updated] = (yield* storedQuery(t, { employee_profile: { limit: 1 } })).employee_profile
				.rows;
			assert.equal(updated?.name, 'Worker Updated');
			assert.equal(updated?.email, 'worker.updated@example.test');
			assert.equal(updated?.phone, '+60123456789');
			assert.equal(updated?.address, '123 Jalan Ampang, Kuala Lumpur');
			assert.equal(updated?.identity_number, '910415-14-5678');

			// HR-only profile fields and contract records stay refused for employees
			assert.match(
				String(
					yield* Effect.flip(
						profile(t).pipe(
							Effect.andThen((target) =>
								me.act({
									'employee_profile.update': [
										{ target, set: { true_as_of: PlainDate.make('2020-01-01') } }
									]
								})
							)
						)
					)
				),
				/not allowed|cannot|denied|refused|field/i
			);
			const [stint] = (yield* storedQuery(t, { employment: { limit: 1 } })).employment.rows;
			assert.ok(stint !== undefined);
			assert.match(
				String(
					yield* Effect.flip(
						me.act({
							'employment.update': [
								{
									target: { id: stint.id, revision: stint.revision },
									set: { employee_number: 'HACKED' }
								}
							]
						})
					)
				),
				/not allowed|cannot|denied|refused|grant/i
			);
			const [terms] = (yield* storedQuery(t, { contract_terms: { limit: 1 } })).contract_terms.rows;
			assert.ok(terms !== undefined);
			assert.match(
				String(
					yield* Effect.flip(
						me.act({
							'contract_terms.update': [
								{
									target: { id: terms.id, revision: terms.revision },
									set: { rate: { amount: 99999, unit: 'MONTHLY' } }
								}
							]
						})
					)
				),
				/not allowed|cannot|denied|refused|grant/i
			);
			// HR controller can edit contract terms
			const hr = yield* t.as(t.member(['hr_controller'], { id: uuid(99) }));
			const hrEdit = yield* hr.act({
				'contract_terms.update': [
					{
						target: { id: terms.id, revision: terms.revision },
						set: { rate: { amount: 8500, unit: 'MONTHLY' } }
					}
				]
			});
			assert.equal(hrEdit.kind, 'committed');
			const admin = yield* t.as(t.admin);
			const linkTarget = yield* profile(t);
			assert.equal(
				(yield* refusal(
					admin.act({ 'employee_profile.update': [{ target: linkTarget, set: { user_id: null } }] })
				)).key,
				'errors.employee_profile_invitation_links'
			);

			assert.match(
				String(
					yield* Effect.flip(
						Effect.all([t.as(t.member(['employee'])), profile(t)]).pipe(
							Effect.andThen(([caller, target]) =>
								caller.act({ 'employee_profile.update': [{ target, set: { documents: [] } }] })
							)
						)
					)
				),
				/The record does not exist/
			);
			const device = yield* t.as(t.member(['kiosk']));
			const kiosk = yield* query(t, device, { employee_profile: { output: 'kiosk', limit: 1 } });
			assert.equal(kiosk.employee_profile.rows[0]?.name, 'Worker Updated');
			assert.ok(!('documents' in (kiosk.employee_profile.rows[0] ?? {})));
			// the kiosk reads enrolled faces and writes none: whoever holds its login cannot replace a colleague's face
			const enrol = (face_enrollment_status: 'APPROVED' | 'SUSPENDED') =>
				profile(t).pipe(
					Effect.andThen((target) =>
						device.act({ 'employee_profile.update': [{ target, set: { face_enrollment_status } }] })
					)
				);
			for (const status of ['APPROVED', 'SUSPENDED'] as const)
				assert.ok(['forbidden', 'not_found'].includes((yield* refusal(enrol(status))).code));
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

describe('the yearly confirmation of personal details', () => {
	const ANNUAL_NOW = '2026-01-01T09:00:00.000Z';
	const teamSeed = {
		...seed,
		sys_user: [
			...(seed.sys_user ?? []),
			{ id: uuid(60), name: 'Active Two', email: 'active2@payroll-fixture.dev', kind: 'staff' },
			{ id: uuid(61), name: 'Former', email: 'former@example.test', kind: 'staff' },
			{ id: uuid(67), name: 'Confirmed', email: 'confirmed@example.test', kind: 'staff' }
		],
		employee_profile: [
			// confirmed last year: this year's is still to come
			...(seed.employee_profile ?? []).map((row) => ({
				...row,
				particulars_confirmed_on: '2025-12-31'
			})),
			{
				id: uuid(68),
				user_id: uuid(67),
				name: 'Confirmed',
				true_as_of: '2024-01-01',
				particulars_confirmed_on: '2026-01-01'
			},
			{ id: uuid(62), user_id: uuid(60), name: 'Active Two', true_as_of: '2024-01-01' },
			{ id: uuid(63), user_id: uuid(61), name: 'Former', true_as_of: '2024-01-01' },
			{ id: uuid(64), name: 'Unlinked', true_as_of: '2024-01-01' }
		],
		employment: [
			...(seed.employment ?? []),
			...(seed.employment ?? []).map((row) => ({
				...row,
				id: uuid(70),
				employee_id: uuid(64),
				employee_number: 'W-MISSING'
			})),
			...(seed.employment ?? []).map((row) => ({
				...row,
				id: uuid(65),
				employee_id: uuid(62),
				employee_number: 'W-ACT'
			})),
			...(seed.employment ?? []).map((row) => ({
				...row,
				id: uuid(69),
				employee_id: uuid(68),
				employee_number: 'W-CON'
			})),
			...(seed.employment ?? []).map((row) => ({
				...row,
				id: uuid(66),
				employee_id: uuid(63),
				employee_number: 'W-EX',
				effective_range: { from: '2024-01-01', to: '2025-12-31' },
				ending: RESIGNED
			}))
		]
	};

	const reminders = (t: Kit) =>
		t.db
			.read([
				{
					text: "SELECT member, title, recipient->>'email' AS email, link->>'path' AS path FROM sys_notification WHERE title LIKE 'Confirm your personal details%' ORDER BY title, member",
					params: []
				}
			])
			.pipe(
				Effect.map(([got]) =>
					(got?.rows ?? []).map((row) => ({
						member: String(row['member']),
						email: row['email'],
						path: row['path'],
						title: String(row['title'])
					}))
				)
			);

	it.live(
		'is asked of every active linked user who has not confirmed this year, once a year, and of no exited or unlinked profile',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const hr = yield* t.as(
					t.member(['hr_controller'], { id: uuid(98), teams: ['hr_controller'] })
				);
				yield* hr.run('annual_particulars_notice', {}, JobResult);
				yield* t.run_due();
				// a second run on the same day deduplicates via `once`
				yield* hr.run('annual_particulars_notice', {}, JobResult);
				yield* t.run_due();
				// The test host captures the fully rendered mail. Placeholder accounts get inbox only.
				const mail = t.fakes.sent.filter(
					(m) => m._tag === 'Mail' && m.subject.includes('Confirm your personal details')
				);
				assert.equal(mail.length, 1);
				const notice = mail[0];
				assert.ok(notice?._tag === 'Mail');
				assert.equal(notice.to, 'active2@payroll-fixture.dev');
				assert.ok(notice.link && notice.link.endsWith('/app/hr_employee/self_service'));
				assert.ok(notice.text.includes(notice.link) && notice.html?.includes(notice.link));
				const rows = yield* reminders(t);
				assert.deepEqual(rows.map((r) => r.member).toSorted(), [uuid(3), uuid(60)].toSorted());
				assert.ok(rows.every((r) => r.title === 'Confirm your personal details for 2026'));
				assert.ok(rows.every((r) => r.path === '/app/hr_employee/self_service'));
				assert.deepEqual(
					rows.filter((row) => row.email === 'true').map((row) => row.member),
					[uuid(60)]
				);
				const { obligation } = yield* storedQuery(t, { obligation: { limit: 20 } });
				const missing = obligation.rows.filter((row) =>
					row.occurrence_key.startsWith('annual-particulars:')
				);
				assert.equal(missing.length, 1);
				assert.equal(missing[0]?.employee_id, null);
			}).pipe(Effect.provide(workspace({ seed: teamSeed, now: ANNUAL_NOW })))
	);

	it.live('emails on 1 January only, even after inbox cleanup and a login correction', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const first = 'active2@payroll-fixture.dev';
			const corrected = 'corrected@payroll-fixture.dev';
			const deliveredBy = (instant: string) =>
				Effect.gen(function* () {
					t.clock.set(instant);
					yield* dueFailing(t, 'statutory_research');
					return t.fakes.sent.flatMap((item) =>
						item._tag === 'Mail' && item.subject.includes('Confirm your personal details')
							? [item.to]
							: []
					);
				});
			// The company is in UTC+8. Only one of the two linked accounts can receive mail.
			assert.deepEqual(yield* deliveredBy('2026-01-01T00:59:00.000Z'), []);
			assert.deepEqual(yield* deliveredBy('2026-01-01T01:00:00.000Z'), [first]);
			assert.equal((yield* reminders(t)).length, 2);
			yield* t.db.write({
				text: "UPDATE sys_notification SET read_at=$1 WHERE title LIKE 'Confirm your personal details%'",
				params: ['2026-01-01T01:00:00.000Z']
			});
			yield* t.db.write({
				text: 'UPDATE sys_user SET email=$1 WHERE id=$2',
				params: [corrected, uuid(3)]
			});
			// Mondays, including after read notices expire. No weekly catch-up.
			for (const day of ['2026-01-05', '2026-02-09', '2026-12-28'])
				assert.deepEqual(yield* deliveredBy(day + 'T01:00:00.000Z'), [first]);
			assert.deepEqual(yield* reminders(t), []);
			const next = yield* deliveredBy('2027-01-01T01:00:00.000Z');
			assert.deepEqual(next.toSorted(), [first, first, corrected].toSorted());
		}).pipe(Effect.provide(workspace({ seed: teamSeed, now: '2025-12-31T12:00:00.000Z' })))
	);

	it.live('receives the annual reminder and can only confirm personally for today', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const me = yield* t.as(t.member(['employee'], { id: uuid(3) }));
			const hr = yield* t.as(t.member(['hr_controller'], { id: uuid(98) }));
			const remindedBy = (instant: string) =>
				Effect.sync(() => t.clock.set(instant)).pipe(
					Effect.andThen(t.run_due()),
					Effect.andThen(reminders(t)),
					Effect.map((rows) => rows.map(({ title }) => title))
				);
			const confirm = (who: Caller, day: string) =>
				profile(t).pipe(
					Effect.andThen((target) =>
						who.act({
							'employee_profile.update': [
								{ target, set: { particulars_confirmed_on: PlainDate.unsafe(day) } }
							]
						})
					)
				);
			const THIS_YEAR = 'Confirm your personal details for 2026';
			// 1 January, 09:00 in the company's zone (UTC+8)
			assert.deepEqual(yield* remindedBy('2026-01-01T01:00:00.000Z'), [THIS_YEAR]);
			assert.deepEqual(yield* remindedBy('2026-01-12T01:00:00.000Z'), [THIS_YEAR]);
			assert.equal(
				(yield* refusal(confirm(hr, '2026-01-12'))).key,
				'errors.particulars_confirmed_by_another'
			);
			for (const day of ['2026-01-11', '2026-01-13'])
				assert.equal(
					(yield* refusal(confirm(me, day))).key,
					'errors.particulars_confirmed_other_day'
				);
			yield* confirm(me, '2026-01-12');
			assert.deepEqual(yield* remindedBy('2026-01-19T01:00:00.000Z'), [THIS_YEAR]);
			assert.deepEqual(yield* remindedBy('2027-01-01T01:00:00.000Z'), [
				THIS_YEAR,
				'Confirm your personal details for 2027'
			]);
		}).pipe(Effect.provide(workspace({ seed, now: '2025-12-31T12:00:00.000Z' })))
	);
});

describe('a person asking for leave', () => {
	// a colleague of the same company, with a login, a profile and an employment of their own
	const colleagues = {
		...seed,
		sys_user: [
			...(seed.sys_user ?? []),
			{ id: uuid(50), name: 'Colleague', email: 'colleague@example.test', kind: 'staff' }
		],
		employee_profile: [
			...(seed.employee_profile ?? []),
			{ id: uuid(51), user_id: uuid(50), name: 'Colleague', true_as_of: '2024-01-01' }
		],
		employment: [
			...(seed.employment ?? []),
			...(seed.employment ?? []).map((row) => ({
				...row,
				id: uuid(52),
				employee_id: uuid(51),
				employee_number: 'W2'
			}))
		],
		contract_terms: [
			...(seed.contract_terms ?? []),
			...(seed.contract_terms ?? []).map((row) => ({
				...row,
				id: uuid(53),
				employment_id: uuid(52)
			}))
		],
		statutory_parameters: [
			...(seed.statutory_parameters ?? []),
			...(seed.statutory_parameters ?? []).map((row) => ({
				...row,
				id: uuid(54),
				employment_id: uuid(52)
			}))
		]
	};
	it.live(
		'files a leave request and a claim for review on their own employment; a colleague can file neither, nor edit the claim',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const mine = { entity_id: ENTITY, employment_id: idOf('employment', uuid(6)) };
				const leave = leaveCreate({
					...mine,
					catalog_code: 'MEDICAL_LEAVE',
					days: wholeDays('2026-11-03')
				});
				const claim = {
					...mine,
					catalog_code: 'MEDICAL_CLAIM',
					quantity: '80',
					incurred_on: PlainDate.make('2026-11-03')
				};
				const me = yield* t.as(
					t.member(['employee', 'requester'], { id: uuid(3), teams: ['employee'] })
				);
				const other = yield* t.as(t.member(['employee', 'requester'], { id: uuid(50) }));
				const refusedText = <A, E>(effect: Effect.Effect<A, E>) =>
					Effect.flip(effect).pipe(Effect.map(String));
				// the colleague reads the company, never my employment: the link itself is refused
				const UNREADABLE = /No readable employment has this id/;
				assert.match(
					yield* refusedText(other.act({ 'leave_catalog_entry.create': [leave] })),
					UNREADABLE
				);
				assert.match(
					yield* refusedText(other.act({ 'claim_catalog_entry.create': [claim] })),
					UNREADABLE
				);
				assert.equal(
					(yield* me.act({ 'leave_catalog_entry.create': [leave] })).kind,
					'pending_approval'
				);
				const asked = yield* me.act({ 'claim_catalog_entry.create': [claim] });
				assert.ok(asked.kind === 'pending_approval');
				const [mineClaim] = asked.records;
				assert.ok(mineClaim !== undefined);
				assert.match(
					yield* refusedText(
						other.act({
							'claim_catalog_entry.update': [
								{
									target: {
										id: idOf('claim_catalog_entry', mineClaim.id),
										revision: mineClaim.revision
									},
									set: { quantity: '800' }
								}
							]
						})
					),
					/The record does not exist/
				);
				const stored = yield* storedQuery(t, {
					leave_catalog_entry: { limit: 10 },
					claim_catalog_entry: { limit: 10 }
				});
				assert.equal(stored.leave_catalog_entry.rows.length, 1);
				assert.deepEqual(
					stored.claim_catalog_entry.rows.map((row) => decimalNumber(row.quantity)),
					[80]
				);
			}).pipe(Effect.provide(workspace({ seed: colleagues, now: NOW })))
	);
});
