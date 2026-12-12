// A request a policy holds for review, as an employee, a supervisor and HR drive it: nothing posts and nothing is paid
// while it waits, each decision moves it once, a rejection restores what stood, and every refusal leaves a way forward.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Caller, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import type { JsonObject } from '../../src/lib/contracts.ts';

import { idOf } from '../../src/lib/reads.ts';
import { amendments, carriedFor, cents, dropped, pay, run } from '../amendment_kit.ts';
import {
	ENTITY,
	leaveCreate,
	pack,
	syncAll,
	uuid,
	wholeDays,
	workspace,
	storedQuery,
	current,
	decimalNumber,
	packTerms,
	stintOver,
	withLead,
	withSister
} from '../kit.ts';

const NOW = '2026-02-20T02:00:00.000Z';
const STINT = idOf('employment', uuid(6));
const DAY = '2026-02-10';
const base = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(8000), {}, [], []);
const staff = (id: number, name: string, team: string) => ({
	id: uuid(id),
	name,
	email: `${name.toLowerCase()}@example.test`,
	kind: 'staff',
	team
});
// the employee team's manager decides its members' requests; HR has no step, and an HR manager may decide in its place
const reviewers = [staff(41, 'Payroll', 'hr_controller'), staff(42, 'Chief', 'hr_manager')];
const seed = withLead({ ...base, sys_user: [...(base.sys_user ?? []), ...reviewers] });
// Give the L1 reviewer a real stint to check that employment cannot grant approval rights.
const bossEmployed = (rows: typeof base, entity: string = ENTITY): typeof base => ({
	...rows,
	employee_profile: [
		...(rows.employee_profile ?? []),
		{ id: uuid(4400), user_id: uuid(44), name: 'Boss' }
	],
	employment: [
		...(rows.employment ?? []),
		{
			id: uuid(4401),
			employee_id: uuid(4400),
			entity_id: entity,
			employee_number: 'BOSS',
			effective_range: { from: '2025-01-01', to: null }
		}
	]
});
const people = Effect.fnUntraced(function* (t: Kit) {
	return {
		me: yield* t.as(t.member(['employee', 'requester'], { id: uuid(3), teams: ['employee'] })),
		lead: yield* t.as(yield* t.sign_in('lead@example.test')),
		payroll: yield* t.as(yield* t.sign_in('payroll@example.test')),
		chief: yield* t.as(yield* t.sign_in('chief@example.test'))
	};
});
const leave = (by: Caller, ...dates: readonly string[]) =>
	by
		.act({
			'leave_catalog_entry.create': [
				leaveCreate({
					entity_id: ENTITY,
					employment_id: STINT,
					catalog_code: 'MEDICAL_LEAVE',
					days: wholeDays(...dates)
				})
			]
		})
		.pipe(
			Effect.map((asked) => {
				assert.ok(asked.kind === 'pending_approval');
				const [record] = asked.records;
				assert.ok(record !== undefined);
				return { request_id: asked.request_id, id: record.id };
			})
		);
const claimOf = (quantity: number) => ({
	entity_id: ENTITY,
	employment_id: STINT,
	catalog_code: 'MEDICAL_CLAIM',
	quantity: String(quantity),
	incurred_on: PlainDate.make(DAY)
});
const claim = (by: Caller, quantity: number) =>
	by.act({ 'claim_catalog_entry.create': [claimOf(quantity)] }).pipe(
		Effect.map((asked) => {
			assert.ok(asked.kind === 'pending_approval');
			const [record] = asked.records;
			assert.ok(record !== undefined);
			return { request_id: asked.request_id, id: idOf('claim_catalog_entry', record.id) };
		})
	);
/** What an entry has posted to the ledger. */
const posted = (t: Kit, model: string, id: string) =>
	storedQuery(t, {
		ledger_entry: { where: { source: { eq: `${model}:${id}` } }, limit: 100 }
	}).pipe(Effect.map(({ ledger_entry }) => ledger_entry.rows.length));
const refusal = <A, E>(effect: Effect.Effect<A, E>) => Effect.flip(effect).pipe(Effect.map(String));
const approve = (by: Caller, requestId: string) =>
	by.approvals.decide(requestId, { decision: 'approve' });
/** What a period's payslip pays on a code; nothing when it has no such line. */
const paidOn = (t: Kit, period: string, code: string) =>
	storedQuery(t, { payslip: { limit: 100 }, payroll_run: { limit: 100 } }).pipe(
		Effect.map((got) => {
			const ran = got.payroll_run.rows.find((row) => row.period === period);
			const slip = got.payslip.rows.find((row) => row.payroll_run_id === ran?.id);
			assert.ok(slip !== undefined, `no payslip for ${period}`);
			return Schema.decodeUnknownSync(PayslipBreakdown)(slip.breakdown)
				.lines.filter((row) => row.code === code)
				.reduce((total, row) => total + row.amount, 0);
		})
	);
const claims = (t: Kit) =>
	storedQuery(t, { claim_catalog_entry: { limit: 100 } }).pipe(
		Effect.map(({ claim_catalog_entry }) => claim_catalog_entry.rows)
	);
const live = (rows: typeof seed = seed, now = NOW) => workspace({ seed: rows, now });

describe('who may decide a request', () => {
	it.live('only HR can review a request spanning a transfer between companies', () => {
		const current = stintOver(base, '2026-02-01');
		const prior = stintOver(base, '2025-01-01', '2026-01-31');
		const previous = idOf('employment', uuid(962));
		const sister = idOf('entity', uuid(900));
		const transferred = withSister({
			...seed,
			employment: [
				...(seed.employment ?? []).filter((row) => row.id !== STINT),
				...(current.employment ?? []),
				...(prior.employment ?? []).map((row) => ({ ...row, id: previous, entity_id: sister }))
			],
			contract_terms: [
				...(current.contract_terms ?? []),
				...(prior.contract_terms ?? []).map((row) => ({
					...row,
					id: uuid(963),
					employment_id: previous,
					pay_group_id: uuid(908)
				}))
			],
			statutory_parameters: [
				...(current.statutory_parameters ?? []),
				...(prior.statutory_parameters ?? []).map((row) => ({
					...row,
					id: uuid(964),
					employment_id: previous
				}))
			]
		});
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const { me, lead, chief } = yield* people(t);
			const asked = yield* me.act({
				'claim_catalog_entry.create': [
					claimOf(10),
					{
						...claimOf(20),
						entity_id: sister,
						employment_id: previous,
						incurred_on: PlainDate.make('2026-01-10')
					}
				]
			});
			assert.ok(asked.kind === 'pending_approval');
			const decision = yield* Effect.result(approve(lead, asked.request_id));
			assert.equal(
				decision._tag,
				'Failure',
				'a supervisor in only one company approved both claims'
			);
			assert.match(String(decision.failure), /Only the approver/);
			yield* approve(chief, asked.request_id);
			assert.equal((yield* claims(t)).length, 2);
		}).pipe(Effect.provide(live(transferred)));
	});

	it.live('the person who asked cannot decide their own', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const { me, lead } = yield* people(t);
			const asked = yield* leave(me, DAY);
			assert.match(yield* refusal(approve(me, asked.request_id)), /Only the approver may approve/);
			assert.match(
				yield* refusal(
					me.approvals.decide(asked.request_id, { decision: 'reject', reason: 'Changed my mind' })
				),
				/Only the approver or superseder may reject/
			);
			yield* approve(lead, asked.request_id);
			assert.ok((yield* posted(t, 'leave_catalog_entry', asked.id)) > 0);
		}).pipe(Effect.provide(live()))
	);

	it.live(
		'the manager decides a claim as a leave, and nobody else does: not HR, not a manager of other teams',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const { me, lead, payroll } = yield* people(t);
				const boss = yield* t.as(yield* t.sign_in('boss@example.test'));
				const asked = yield* claim(me, 80);
				for (const other of [payroll, boss])
					assert.match(
						yield* refusal(approve(other, asked.request_id)),
						/Only the approver may approve/
					);
				yield* approve(lead, asked.request_id);
				assert.ok((yield* posted(t, 'claim_catalog_entry', asked.id)) > 0);
			}).pipe(
				Effect.provide(
					live({ ...seed, sys_user: [...(seed.sys_user ?? []), staff(44, 'Boss', 'manager')] })
				)
			)
	);

	// a supervisor's team holds two policies with the same limits: their own request is one act like anyone's, and goes
	// to HR, never to a fellow supervisor or the production manager of other people
	it.live('an HR manager decides a supervisor’s leave, even with L1 in the same company', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const me = yield* t.as(
				t.member(['employee', 'supervisor', 'requester'], { id: uuid(3), teams: ['supervisor'] })
			);
			const { lead, payroll } = yield* people(t);
			const deputy = yield* t.as(yield* t.sign_in('deputy@example.test'));
			const boss = yield* t.as(yield* t.sign_in('boss@example.test'));
			const asked = yield* leave(me, DAY);
			for (const other of [me, deputy, lead, payroll])
				assert.match(
					yield* refusal(approve(other, asked.request_id)),
					/Only the approver may approve/
				);
			assert.match(yield* refusal(approve(boss, asked.request_id)), /Only the approver/);
			yield* approve((yield* people(t)).chief, asked.request_id);
			assert.ok((yield* posted(t, 'leave_catalog_entry', asked.id)) > 0);
		}).pipe(
			Effect.provide(
				live(
					bossEmployed(
						withLead({
							...base,
							sys_user: [
								...(base.sys_user ?? []).map((row) =>
									row.id === uuid(3) ? { ...row, team: 'supervisor' } : row
								),
								...reviewers,
								staff(43, 'Deputy', 'supervisor'),
								staff(44, 'Boss', 'manager')
							]
						})
					)
				)
			)
		)
	);

	// A different company also leaves the L1 reviewer read-only.
	it.live("an L1 manager of another company does not decide a supervisor's leave; HR does", () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const me = yield* t.as(
				t.member(['employee', 'supervisor', 'requester'], { id: uuid(3), teams: ['supervisor'] })
			);
			const boss = yield* t.as(yield* t.sign_in('boss@example.test'));
			const exec = yield* t.as(yield* t.sign_in('exec@example.test'));
			const asked = yield* leave(me, DAY);
			assert.match(
				yield* refusal(approve(boss, asked.request_id)),
				/Only the approver may approve/
			);
			assert.match(yield* refusal(approve(exec, asked.request_id)), /Only the approver/);
			yield* approve((yield* people(t)).chief, asked.request_id);
			assert.ok((yield* posted(t, 'leave_catalog_entry', asked.id)) > 0);
		}).pipe(
			Effect.provide(
				live(
					bossEmployed(
						withSister(
							withLead({
								...base,
								sys_user: [
									...(base.sys_user ?? []).map((row) =>
										row.id === uuid(3) ? { ...row, team: 'supervisor' } : row
									),
									...reviewers,
									staff(44, 'Boss', 'manager'),
									staff(45, 'Exec', 'senior_management')
								]
							})
						),
						uuid(900)
					)
				)
			)
		)
	);

	it.live('the manager decides once: a second approval moves and posts nothing more', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const { me, lead } = yield* people(t);
			const asked = yield* leave(me, DAY);
			assert.equal(yield* posted(t, 'leave_catalog_entry', asked.id), 0);
			yield* approve(lead, asked.request_id);
			const once = yield* posted(t, 'leave_catalog_entry', asked.id);
			assert.ok(once > 0);
			assert.match(
				yield* refusal(approve(lead, asked.request_id)),
				/This request is Approved; it no longer changes/
			);
			assert.match(
				yield* refusal(
					lead.approvals.decide(asked.request_id, { decision: 'reject', reason: 'Too late' })
				),
				/This request is Approved; it no longer changes/
			);
			assert.equal(yield* posted(t, 'leave_catalog_entry', asked.id), once);
		}).pipe(Effect.provide(live()))
	);

	it.live('a superseded request stands, posts once and takes no further decision', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const { me, lead, chief } = yield* people(t);
			const asked = yield* leave(me, DAY);
			// deciding in a step's place is on the record: it needs its reason
			assert.match(
				yield* refusal(approve(chief, asked.request_id)),
				/This decision needs a reason/
			);
			yield* chief.approvals.decide(asked.request_id, {
				decision: 'approve',
				reason: 'Supervisor away'
			});
			const once = yield* posted(t, 'leave_catalog_entry', asked.id);
			assert.ok(once > 0);
			assert.match(
				yield* refusal(approve(lead, asked.request_id)),
				/This request is Superseded; it no longer changes/
			);
			assert.match(
				yield* refusal(
					lead.approvals.decide(asked.request_id, { decision: 'reject', reason: 'Not agreed' })
				),
				/This request is Superseded; it no longer changes/
			);
			assert.equal(yield* posted(t, 'leave_catalog_entry', asked.id), once);
			const { leave_catalog_entry } = yield* storedQuery(t, { leave_catalog_entry: { limit: 10 } });
			assert.equal(leave_catalog_entry.rows.length, 1);
		}).pipe(Effect.provide(live()))
	);
});

describe('an HR person asks like anyone', () => {
	it.live(
		'an HR controller keys anyone’s leave directly, and their own goes to the HR manager alone',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				// the worker sits in HQ Payroll HR, whose parent team is the HR manager's
				const me = yield* t.as(yield* t.sign_in('worker@example.test'));
				const { lead, payroll, chief } = yield* people(t);
				const asked = yield* leave(me, DAY);
				for (const other of [me, payroll, lead])
					assert.match(
						yield* refusal(approve(other, asked.request_id)),
						/Only the approver may approve/
					);
				yield* approve(chief, asked.request_id);
				assert.ok((yield* posted(t, 'leave_catalog_entry', asked.id)) > 0);
				const keyed = yield* payroll.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: STINT,
							catalog_code: 'MEDICAL_LEAVE',
							days: wholeDays('2026-02-11')
						})
					]
				});
				assert.equal(keyed.kind, 'committed');
			}).pipe(
				Effect.provide(
					live(
						withLead({
							...base,
							sys_user: [
								...(base.sys_user ?? []).map((row) =>
									row.id === uuid(3) ? { ...row, team: 'hr_controller' } : row
								),
								...reviewers
							]
						})
					)
				)
			)
	);

	it.live('without a manager the request is refused, and says who can help', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const alone = yield* t.as(t.member(['employee', 'requester'], { id: uuid(3) }));
			assert.match(
				yield* refusal(
					alone.act({
						'leave_catalog_entry.create': [
							leaveCreate({
								entity_id: ENTITY,
								employment_id: STINT,
								catalog_code: 'MEDICAL_LEAVE',
								days: wholeDays(DAY)
							})
						]
					})
				),
				/You have no manager in your company to decide this request/
			);
		}).pipe(Effect.provide(live()))
	);
});

describe('a rejection', () => {
	it.live('takes back the record the request made, and the day can be asked again', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const { me, lead } = yield* people(t);
			const asked = yield* leave(me, DAY);
			assert.match(
				yield* refusal(lead.approvals.decide(asked.request_id, { decision: 'reject' })),
				/This decision needs a reason/
			);
			yield* lead.approvals.decide(asked.request_id, { decision: 'reject', reason: 'Busy week' });
			const held = yield* storedQuery(t, {
				leave_catalog_entry: { limit: 10 },
				leave_catalog_entry_day: { limit: 10 }
			});
			assert.equal(held.leave_catalog_entry.rows.length, 0);
			assert.equal(held.leave_catalog_entry_day.rows.length, 0);
			assert.equal(yield* posted(t, 'leave_catalog_entry', asked.id), 0);
			// nothing of the rejected request stands in the way of the same day
			const again = yield* leave(me, DAY);
			assert.notEqual(again.request_id, asked.request_id);
		}).pipe(Effect.provide(live()))
	);

	it.live(
		'of a change to a standing claim restores the amount that stood, and that is what is paid',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { me, lead } = yield* people(t);
				// the year's claim limit is on the balance before anyone claims
				yield* syncAll(t);
				yield* (yield* t.as(t.admin)).act({ 'claim_catalog_entry.create': [claimOf(80)] });
				const [standing] = yield* claims(t);
				assert.ok(standing !== undefined);
				const changed = yield* me.act({
					'claim_catalog_entry.update': [{ target: standing, set: { quantity: '500' } }]
				});
				assert.ok(changed.kind === 'pending_approval');
				assert.equal(decimalNumber((yield* claims(t))[0]?.quantity), 500);
				yield* lead.approvals.decide(changed.request_id, {
					decision: 'reject',
					reason: 'No receipt'
				});
				assert.equal(decimalNumber((yield* claims(t))[0]?.quantity), 80);
				yield* run(t, '2026-02');
				assert.equal(yield* paidOn(t, '2026-02', 'MEDICAL_CLAIM'), 80);
			}).pipe(Effect.provide(live()))
	);
});

describe('a withdrawal', () => {
	it.live(
		'by the person who asked takes the record back with nothing posted, and the day can be asked again',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const { me, lead } = yield* people(t);
				const asked = yield* leave(me, DAY);
				yield* me.approvals.decide(asked.request_id, { decision: 'withdraw' });
				yield* t.run_due();
				const held = yield* storedQuery(t, {
					leave_catalog_entry: { limit: 10 },
					leave_catalog_entry_day: { limit: 10 },
					approval_request: { limit: 10 }
				});
				assert.equal(held.leave_catalog_entry.rows.length, 0);
				assert.equal(held.leave_catalog_entry_day.rows.length, 0);
				assert.deepEqual(
					held.approval_request.rows.map((row) => row.status),
					['Withdrawn']
				);
				assert.equal(yield* posted(t, 'leave_catalog_entry', asked.id), 0);
				// withdrawn, it takes no decision, and nothing of it stands in the way of the same day
				assert.match(
					yield* refusal(approve(lead, asked.request_id)),
					/This request is Withdrawn; it no longer changes/
				);
				const again = yield* leave(me, DAY);
				assert.notEqual(again.request_id, asked.request_id);
			}).pipe(Effect.provide(live()))
	);

	it.live('is the requester’s alone: a reviewer rejects instead, and the request still waits', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const { me, lead, chief } = yield* people(t);
			const asked = yield* leave(me, DAY);
			for (const other of [lead, chief])
				assert.match(
					yield* refusal(other.approvals.decide(asked.request_id, { decision: 'withdraw' })),
					/Only the requester may withdraw/
				);
			const { leave_catalog_entry, approval_request } = yield* storedQuery(t, {
				leave_catalog_entry: { limit: 10 },
				approval_request: { limit: 10 }
			});
			assert.equal(leave_catalog_entry.rows.length, 1);
			assert.deepEqual(
				approval_request.rows.map((row) => row.status),
				['Pending']
			);
			// the way out the refusal leaves a reviewer: reject it, with a reason
			yield* lead.approvals.decide(asked.request_id, {
				decision: 'reject',
				reason: 'Asked in error'
			});
			assert.equal(yield* posted(t, 'leave_catalog_entry', asked.id), 0);
		}).pipe(Effect.provide(live()))
	);
});

describe('requested changes', () => {
	it.live(
		'hold the claim under review; the reviewer rejects, the person claims afresh, and that amount is paid',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { me, lead, payroll } = yield* people(t);
				// the year's claim limit is on the balance before anyone claims
				yield* syncAll(t);
				const asked = yield* claim(me, 80);
				const save = (by: Caller, quantity: number) =>
					current(t, 'claim_catalog_entry', asked.id).pipe(
						Effect.flatMap((target) =>
							by.act({
								'claim_catalog_entry.update': [{ target, set: { quantity: String(quantity) } }]
							})
						)
					);
				// while it waits on the supervisor, neither the requester nor HR changes the record under review
				assert.match(yield* refusal(save(me, 70)), /Under approval/);
				assert.match(yield* refusal(save(payroll, 70)), /Under approval/);
				assert.match(
					yield* refusal(lead.approvals.decide(asked.request_id, { decision: 'request_changes' })),
					/This decision needs a reason/
				);
				yield* lead.approvals.decide(asked.request_id, {
					decision: 'request_changes',
					reason: 'The receipt shows 60'
				});
				// nothing is approved until the requester has answered
				assert.match(
					yield* refusal(approve(lead, asked.request_id)),
					/A request in ChangesRequested cannot approve/
				);
				assert.match(yield* refusal(save(payroll, 60)), /Under approval/);
				yield* lead.approvals.decide(asked.request_id, {
					decision: 'reject',
					reason: 'Claim the 60 on the receipt'
				});
				assert.deepEqual(yield* claims(t), []);
				const again = yield* claim(me, 60);
				yield* approve(lead, again.request_id);
				yield* run(t, '2026-02');
				assert.equal(yield* paidOn(t, '2026-02', 'MEDICAL_CLAIM'), 60);
			}).pipe(Effect.provide(live()))
	);

	it.live(
		'on a claim: the requester’s Save resubmits the same request, and the saved amount is paid',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { me, lead } = yield* people(t);
				yield* syncAll(t);
				const asked = yield* claim(me, 80);
				yield* lead.approvals.decide(asked.request_id, {
					decision: 'request_changes',
					reason: 'The receipt shows 60'
				});
				const saved = yield* me.act({
					'claim_catalog_entry.update': [
						{ target: yield* current(t, 'claim_catalog_entry', asked.id), set: { quantity: '60' } }
					]
				});
				assert.ok(saved.kind === 'pending_approval');
				assert.equal(saved.request_id, asked.request_id);
				assert.equal((yield* claims(t)).length, 1);
				yield* approve(lead, asked.request_id);
				yield* run(t, '2026-02');
				assert.equal(yield* paidOn(t, '2026-02', 'MEDICAL_CLAIM'), 60);
			}).pipe(Effect.provide(live()))
	);

	it.live('on leave are no dead end: the reviewer rejects, and the person asks afresh', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const { me, lead } = yield* people(t);
			const asked = yield* leave(me, DAY);
			yield* lead.approvals.decide(asked.request_id, {
				decision: 'request_changes',
				reason: 'Take the Wednesday instead'
			});
			assert.match(
				yield* refusal(approve(lead, asked.request_id)),
				/A request in ChangesRequested cannot approve/
			);
			yield* lead.approvals.decide(asked.request_id, {
				decision: 'reject',
				reason: 'Ask again for the Wednesday'
			});
			assert.equal(yield* posted(t, 'leave_catalog_entry', asked.id), 0);
			const again = yield* leave(me, '2026-02-11');
			yield* approve(lead, again.request_id);
			assert.ok((yield* posted(t, 'leave_catalog_entry', again.id)) > 0);
			const { leave_catalog_entry } = yield* storedQuery(t, { leave_catalog_entry: { limit: 10 } });
			assert.deepEqual(
				leave_catalog_entry.rows.map((row) => row.id),
				[again.id]
			);
		}).pipe(Effect.provide(live()))
	);
});

describe('a request and the balance', () => {
	// an approval posts in its own decision and checks nothing again, so what it will draw is held from the moment it
	// is asked: a second request cannot ask for the same day of balance, and no approval is left unable to post
	const IN_LIEU = 'PUBLIC_HOLIDAY_IN_LIEU';
	const inLieu = (by: Caller, date: string) =>
		by.act({
			'leave_catalog_entry.create': [
				leaveCreate({
					entity_id: ENTITY,
					employment_id: STINT,
					catalog_code: IN_LIEU,
					days: wholeDays(date)
				})
			]
		});
	it.live(
		'still waiting, holds its days: a second request for the last day is refused with the reason; the first rejected, it is taken and approved, and posts once',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const { me, lead } = yield* people(t);
				// HR grants the one day there is
				yield* (yield* t.as(t.member(['hr_controller']))).act({
					'ledger_entry.create': [
						{
							balance_id: idOf('employee_balance', uuid(5)),
							operation: 'ADD',
							account: 'leave',
							code: IN_LIEU,
							measure: 'entitled',
							amount: '1',
							unit: 'DAY',
							effective_on: PlainDate.make('2026-02-02'),
							note: 'worked the holiday'
						}
					]
				});
				const first = yield* inLieu(me, DAY);
				assert.ok(first.kind === 'pending_approval');
				assert.match(
					yield* refusal(inLieu(me, '2026-02-11')),
					new RegExp(`${IN_LIEU}: insufficient balance`)
				);
				// the way out: the waiting request is decided, and the day is free again
				yield* lead.approvals.decide(first.request_id, {
					decision: 'reject',
					reason: 'Not that day'
				});
				const second = yield* inLieu(me, '2026-02-11');
				assert.ok(second.kind === 'pending_approval');
				const [record] = second.records;
				assert.ok(record !== undefined);
				yield* approve(lead, second.request_id);
				assert.ok((yield* posted(t, 'leave_catalog_entry', record.id)) > 0);
				assert.match(
					yield* refusal(inLieu(me, '2026-02-12')),
					new RegExp(`${IN_LIEU}: insufficient balance`)
				);
			}).pipe(Effect.provide(live()))
	);
});

describe('a request and the payroll run', () => {
	it.live('still waiting, is not in the run; approved, the run pays it once', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const { me, lead } = yield* people(t);
			// the year's claim limit is on the balance before anyone claims
			yield* syncAll(t);
			const asked = yield* claim(me, 80);
			// the run pays what is approved, and this is not
			const early = yield* run(t, '2026-02');
			assert.equal(yield* paidOn(t, '2026-02', 'MEDICAL_CLAIM'), 0);
			yield* dropped(t, early);
			yield* approve(lead, asked.request_id);
			yield* run(t, '2026-02');
			const [febRun] = (yield* storedQuery(t, { payroll_run: { limit: 10 } })).payroll_run.rows;
			assert.ok(febRun !== undefined);
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.update': [{ target: febRun, set: { state: 'PAID' } }]
			});
			yield* t.run_due();
			yield* run(t, '2026-03');
			assert.equal(yield* paidOn(t, '2026-02', 'MEDICAL_CLAIM'), 80);
			assert.equal(yield* paidOn(t, '2026-03', 'MEDICAL_CLAIM'), 0);
		}).pipe(Effect.provide(live(seed, '2026-03-28T02:00:00.000Z')))
	);

	it.live('still waiting on the manager, is in no run of HR’s either', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const { me, payroll } = yield* people(t);
			yield* syncAll(t);
			const asked = yield* claim(me, 80);
			// the run is not a decision: HR running payroll neither pays the claim nor joins its request
			yield* payroll.act({
				'payroll_run.create': [{ entity_id: ENTITY, period: '2026-02', kind: 'ON_CYCLE' }]
			});
			yield* t.run_due();
			assert.equal(yield* paidOn(t, '2026-02', 'MEDICAL_CLAIM'), 0);
			assert.equal(yield* posted(t, 'claim_catalog_entry', asked.id), 0);
		}).pipe(Effect.provide(live(seed, '2026-03-28T02:00:00.000Z')))
	);

	it.live(
		'saved again without a change while it waits, posts nothing; rejected, it leaves nothing behind',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { me, lead } = yield* people(t);
				yield* syncAll(t);
				const asked = yield* claim(me, 80);
				// a save that changes nothing is no write, yet the entry's body still answers with its postings
				yield* Effect.exit(
					Effect.all([t.as(t.admin), current(t, 'claim_catalog_entry', asked.id)]).pipe(
						Effect.flatMap(([caller, target]) =>
							caller.act({ 'claim_catalog_entry.update': [{ target, set: { quantity: '80' } }] })
						)
					)
				);
				yield* t.run_due();
				assert.equal(yield* posted(t, 'claim_catalog_entry', asked.id), 0);
				yield* lead.approvals.decide(asked.request_id, {
					decision: 'reject',
					reason: 'Not covered'
				});
				yield* t.run_due();
				assert.equal(yield* posted(t, 'claim_catalog_entry', asked.id), 0);
				assert.equal((yield* claims(t)).length, 0);
			}).pipe(Effect.provide(live(seed, '2026-03-28T02:00:00.000Z')))
	);

	it.live('rejected while the run waited, is never paid', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const { me, lead } = yield* people(t);
			// the year's claim limit is on the balance before anyone claims
			yield* syncAll(t);
			const asked = yield* claim(me, 80);
			yield* pay(t, '2026-02');
			yield* lead.approvals.decide(asked.request_id, { decision: 'reject', reason: 'Not covered' });
			assert.equal(yield* paidOn(t, '2026-02', 'MEDICAL_CLAIM'), 0);
			assert.equal((yield* claims(t)).length, 0);
		}).pipe(Effect.provide(live()))
	);

	// an approved, unpaid entry its owner changes: until the change is decided, every run pays the approved entry
	const openPeriods = (t: Kit) =>
		amendments(t).pipe(
			Effect.map((rows) => rows.flatMap((row) => (row.payroll_run_id === null ? [row.period] : [])))
		);
	const slotsOf = (t: Kit) =>
		storedQuery(t, { leave_catalog_entry_day: { limit: 10 } }).pipe(
			Effect.map((got) => got.leave_catalog_entry_day.rows)
		);
	for (const [change, days] of [
		['lengthened', 3],
		['cut', 0.5]
	] as const)
		for (const decision of ['approve', 'reject'] as const)
			it.live(
				`no-pay leave being ${change} is paid as approved; ${decision === 'approve' ? 'approved, the next run carries the difference' : 'rejected, the next run changes nothing'}`,
				() =>
					Effect.gen(function* () {
						const t = yield* TestWorkspace;
						const { me, lead } = yield* people(t);
						yield* syncAll(t);
						const asked = yield* me.act({
							'leave_catalog_entry.create': [
								leaveCreate({
									entity_id: ENTITY,
									employment_id: STINT,
									catalog_code: 'NPL',
									days: wholeDays(DAY)
								})
							]
						});
						assert.ok(asked.kind === 'pending_approval');
						yield* approve(lead, asked.request_id);
						yield* t.run_due();
						const before = yield* run(t, '2026-02');
						const day = yield* paidOn(t, '2026-02', 'NPL');
						assert.ok(day > 0);
						yield* dropped(t, before);

						const [entry] = (yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } }))
							.leave_catalog_entry.rows;
						const [morning, afternoon] = yield* slotsOf(t);
						assert.ok(entry !== undefined && morning !== undefined && afternoon !== undefined);
						const held = yield* me.act({
							'leave_catalog_entry.update': [
								{
									target: entry,
									set: {
										leave_catalog_entry_day:
											change === 'cut'
												? { delete: [morning] }
												: {
														delete: [morning, afternoon],
														create: wholeDays('2026-02-11', '2026-02-12', '2026-02-13').map(
															({ date, part }) => ({ incurred_on: PlainDate.unsafe(date), part })
														)
													}
									}
								}
							]
						});
						assert.ok(held.kind === 'pending_approval');
						yield* pay(t, '2026-02');
						assert.equal(yield* paidOn(t, '2026-02', 'NPL'), day, 'the approved day, no other');
						// a run cannot seal what a request holds: its period is worked out again until one can
						assert.deepEqual(yield* openPeriods(t), ['2026-02']);
						yield* pay(t, '2026-03');
						assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {});
						assert.equal(yield* paidOn(t, '2026-03', 'NPL'), 0);
						assert.deepEqual(yield* openPeriods(t), ['2026-02']);

						yield* lead.approvals.decide(held.request_id, {
							decision,
							...(decision === 'reject' ? { reason: 'Keep it' } : {})
						});
						yield* t.run_due();
						const april = yield* pay(t, '2026-04');
						const carried = yield* carriedFor(t, '2026-04', '2026-02');
						assert.equal(
							carried['NPL/EMPLOYEE'] ?? 0,
							decision === 'reject' ? 0 : cents(day * (1 - days))
						);
						assert.deepEqual(yield* openPeriods(t), []);
						assert.ok((yield* slotsOf(t)).every((slot) => slot.payroll_run_id === april.id));
						yield* run(t, '2026-05');
						assert.deepEqual(yield* carriedFor(t, '2026-05', '2026-02'), {});
						assert.equal(yield* paidOn(t, '2026-05', 'NPL'), 0);
					}).pipe(Effect.provide(live()))
			);

	it.live(
		'an approved claim being raised is paid as approved, and the rise once it is approved',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const { me, lead } = yield* people(t);
				yield* syncAll(t);
				const asked = yield* claim(me, 80);
				yield* approve(lead, asked.request_id);
				yield* t.run_due();
				const held = yield* me.act({
					'claim_catalog_entry.update': [
						{ target: yield* current(t, 'claim_catalog_entry', asked.id), set: { quantity: '120' } }
					]
				});
				assert.ok(held.kind === 'pending_approval');
				yield* pay(t, '2026-02');
				assert.equal(yield* paidOn(t, '2026-02', 'MEDICAL_CLAIM'), 80);
				yield* approve(lead, held.request_id);
				yield* t.run_due();
				yield* pay(t, '2026-03');
				assert.equal(yield* paidOn(t, '2026-03', 'MEDICAL_CLAIM'), 40);
				yield* run(t, '2026-04');
				assert.equal(yield* paidOn(t, '2026-04', 'MEDICAL_CLAIM'), 0);
			}).pipe(Effect.provide(live()))
	);

	it.live('approved after its month is paid, is carried by the next run and by no other', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const { me, lead } = yield* people(t);
			// the year's claim limit is on the balance before anyone claims
			yield* syncAll(t);
			yield* run(t, '2026-02');
			// an unpaid run holds its person: the month is paid before anything late is keyed into it
			const [february] = (yield* storedQuery(t, { payroll_run: { limit: 10 } })).payroll_run.rows;
			assert.ok(february !== undefined);
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.update': [{ target: february, set: { state: 'PAID' } }]
			});
			yield* t.run_due();
			const asked = yield* claim(me, 80);
			yield* approve(lead, asked.request_id);
			assert.equal(yield* paidOn(t, '2026-02', 'MEDICAL_CLAIM'), 0);
			yield* run(t, '2026-03');
			const marRun = (yield* storedQuery(t, { payroll_run: { limit: 10 } })).payroll_run.rows.find(
				(row) => row.period === '2026-03'
			);
			assert.ok(marRun !== undefined);
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.update': [{ target: marRun, set: { state: 'PAID' } }]
			});
			yield* t.run_due();
			yield* run(t, '2026-04');
			assert.equal(yield* paidOn(t, '2026-03', 'MEDICAL_CLAIM'), 80);
			assert.equal(yield* paidOn(t, '2026-04', 'MEDICAL_CLAIM'), 0);
			const runs = (yield* storedQuery(t, { payroll_run: { limit: 10 } })).payroll_run.rows;
			const [paid] = yield* claims(t);
			assert.equal(paid?.payroll_run_id, runs.find((row) => row.period === '2026-03')?.id);
		}).pipe(Effect.provide(live(seed, '2026-04-28T02:00:00.000Z')))
	);
});

describe('payroll payment approval and employee isolation', () => {
	const managerAndExec = [
		staff(44, 'Boss', 'manager'),
		staff(45, 'Exec', 'senior_management'),
		staff(46, 'Other', 'employee')
	];
	const otherProfId = uuid(146);
	const otherBalId = uuid(147);
	const otherEmpId = uuid(148);
	const withClone = (rows: readonly JsonObject[] | undefined, patch: JsonObject) => {
		const list = rows ?? [];
		const first = list[0];
		return first === undefined ? list : [...list, { ...first, ...patch }];
	};
	const multiSeed = bossEmployed(
		withLead({
			...base,
			sys_user: [...(base.sys_user ?? []), ...reviewers, ...managerAndExec],
			employee_profile: withClone(base.employee_profile, { id: otherProfId, user_id: uuid(46) }),
			employee_balance: withClone(base.employee_balance, {
				id: otherBalId,
				employee_id: otherProfId
			}),
			employment: withClone(base.employment, { id: otherEmpId, employee_id: otherProfId }),
			contract_terms: withClone(base.contract_terms, { id: uuid(149), employment_id: otherEmpId }),
			statutory_parameters: withClone(base.statutory_parameters, {
				id: uuid(150),
				employment_id: otherEmpId
			})
		})
	);

	it.live(
		'hr_controller runs payroll directly, marking PAID requires HR manager approval, rejection restores UNPAID, and employees cannot query payroll',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const { me, lead, payroll, chief } = yield* people(t);
				const boss = yield* t.as(yield* t.sign_in('boss@example.test'));
				const exec = yield* t.as(yield* t.sign_in('exec@example.test'));

				// HR controller creates 2026-02 run directly, but marking PAID requires approval
				const made = yield* payroll.act({
					'payroll_run.create': [{ entity_id: ENTITY, period: '2026-02', kind: 'ON_CYCLE' }]
				});
				assert.equal(made.kind, 'committed');
				const [feb] = (yield* storedQuery(t, { payroll_run: { limit: 10 } })).payroll_run.rows;
				assert.ok(feb !== undefined);
				const asked = yield* payroll.act({
					'payroll_run.update': [{ target: feb, set: { state: 'PAID' } }]
				});
				assert.equal(asked.kind, 'pending_approval');

				// While provisional PAID waits, edits to that period are held and non-approvers cannot decide
				assert.match(
					yield* refusal(
						payroll.act({
							'adhoc_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: STINT,
									catalog_code: 'BONUS',
									description: 'Bonus',
									quantity: '100',
									incurred_on: PlainDate.make('2026-02-15')
								}
							]
						})
					),
					/holds this person and is not paid yet/
				);
				assert.match(yield* refusal(approve(payroll, asked.request_id)), /Only the approver/);
				assert.match(yield* refusal(approve(lead, asked.request_id)), /Only the approver/);

				// Rejection cleanly restores UNPAID; resubmission + HR manager approval locks PAID
				assert.match(yield* refusal(approve(boss, asked.request_id)), /Only the approver/);
				yield* chief.approvals.decide(asked.request_id, { decision: 'reject', reason: 'Recheck' });
				const [reopened] = (yield* storedQuery(t, { payroll_run: { limit: 10 } })).payroll_run.rows;
				assert.ok(reopened !== undefined);
				assert.equal(reopened.state, 'UNPAID');
				const asked2 = yield* payroll.act({
					'payroll_run.update': [{ target: reopened, set: { state: 'PAID' } }]
				});
				assert.equal(asked2.kind, 'pending_approval');
				yield* approve(chief, asked2.request_id);
				const [paid] = (yield* storedQuery(t, { payroll_run: { limit: 10 } })).payroll_run.rows;
				assert.ok(paid !== undefined);
				assert.equal(paid.state, 'PAID');
				assert.ok(
					(yield* refusal(chief.act({ 'payroll_run.delete': [{ target: paid }] }))).length > 0
				);

				// L1 manager reads HR controller data (all payslips) without payroll write rights; the former senior role cannot mark PAID
				const bossRead = yield* boss.query({
					payslip: { fields: ['id', 'employee_id'], limit: 10 }
				});
				const bossSlips =
					bossRead.payslip !== undefined && 'rows' in bossRead.payslip ? bossRead.payslip.rows : [];
				assert.equal(bossSlips.length, 2);
				assert.ok(
					(yield* refusal(
						boss.act({
							'payroll_run.create': [{ entity_id: ENTITY, period: '2026-03', kind: 'ON_CYCLE' }]
						})
					)).length > 0
				);
				yield* payroll.act({
					'payroll_run.create': [{ entity_id: ENTITY, period: '2026-03', kind: 'ON_CYCLE' }]
				});
				const [mar] = (yield* storedQuery(t, {
					payroll_run: { where: { period: { eq: '2026-03' } }, limit: 1 }
				})).payroll_run.rows;
				assert.ok(mar !== undefined);
				assert.ok(
					yield* Effect.flip(
						exec.act({ 'payroll_run.update': [{ target: mar, set: { state: 'PAID' } }] })
					)
				);
				assert.ok(
					yield* Effect.flip(
						me.query({
							payroll_run: { fields: ['id'], payslips: { fields: ['net_pay'] }, limit: 10 }
						})
					)
				);
			}).pipe(Effect.provide(live(multiSeed, '2026-03-28T02:00:00.000Z')))
	);
});
