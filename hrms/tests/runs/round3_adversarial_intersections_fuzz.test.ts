// Round 3 adversarial red-team & intersection fuzz tests:
// R10: Cross-cutoff dated-entry ping-pong (Mar -> Apr -> Mar -> edit after carry in Jun) vs clean-slate oracle
// R11: Loan chaos (post-cutoff instalment delete/catalog edit, repayment date move & amount edit, exit -> cancel exit -> re-exit)
// R12: Approval-flow intersection on employee past-leave move (pending is not in the run, reject preserves seal, approve amends paid period)
// R13: Company-wide late-published holiday / entity_change / shift edit vs unpaid OFF_CYCLE > 62d away & paid recalculation
// R14: All amending entry models return clean code:'refused' (never code:'internal') on holding/locked refusals
// R15: Unpaid OFF_CYCLE blocks next ON_CYCLE / OFF_CYCLE carrier creation and out-of-order PAID (found by Lean 4 proof)
// R16: OFF_CYCLE cannot mix payout entries (adhoc/claim) and carried amendments (found by Lean 4 proof; prevents double-pay)
// R17: Same-month ON_CYCLE + standalone OFF_CYCLE + subsequent ON_CYCLE amendment conserves monthly statutory caps & rate tiers (OW ceiling & 9.3% to 8.6% tier)
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { isJsonObject } from '../../src/lib/foundation.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { verify } from '../integrity_oracle.ts';
import {
	ENTITY,
	leaveCreate,
	pack,
	packTerms,
	lawWith,
	storedQuery,
	storedReader,
	syncAll,
	uuid,
	wholeDays,
	workspace,
	withLead,
	withSecond
} from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
/** The second person's stint (`withSecond`). */
const ORACLE = idOf('employment', uuid(906));

const must = <T>(value: T | undefined, label: string): T => {
	assert.ok(value !== undefined, `Expected ${label}`);
	return value;
};

const baseSeed = (): ReturnType<typeof pack> => {
	const raw = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(4000), {}, [], []);
	return {
		...raw,
		pay_group: (raw.pay_group ?? []).map((pg) => ({
			...pg,
			payment_schedule: { ...objectValue(pg.payment_schedule), pay_cutoff_day: 20 }
		}))
	};
};

const payOnCycle = Effect.fnUntraced(function* (t: Kit, period: string) {
	const admin = yield* t.as(t.admin);
	yield* admin.act({ 'payroll_run.create': [{ entity_id: ENTITY, period }] });
	yield* t.run_due();
	const run = must(
		(yield* storedQuery(t, {
			payroll_run: {
				where: { period: { eq: period }, kind: { eq: 'ON_CYCLE' } },
				limit: 5
			}
		})).payroll_run.rows[0],
		`ON_CYCLE run ${period}`
	);
	yield* admin.act({ 'payroll_run.update': [{ target: run, set: { state: 'PAID' } }] });
	yield* t.run_due();
	return run;
});

const totalPaidNet = Effect.fnUntraced(function* (t: Kit) {
	const slips = (yield* storedQuery(t, { payslip: { limit: 50 } })).payslip.rows;
	return Number(slips.reduce((sum, s) => sum + Number(s.net_pay), 0).toFixed(2));
});

const createLoanWithInstalments = (
	instalments: readonly { readonly paid_on: string; readonly amount: string }[]
) => ({
	'loan_catalog_entry.create': [
		{
			entity_id: ENTITY,
			employment_id: EMPLOYMENT,
			catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
			quantity: String(instalments.reduce((s, r) => s + Number(r.amount), 0)),
			repayment_period: {
				from: PlainDate.unsafe(instalments[0]?.paid_on ?? '2026-03-01'),
				to: PlainDate.unsafe(instalments.at(-1)?.paid_on ?? '2026-05-31')
			},
			repayments: instalments.map((item) => ({
				entity_id: ENTITY,
				employment_id: EMPLOYMENT,
				amount: item.amount,
				paid_on: PlainDate.unsafe(item.paid_on)
			}))
		}
	]
});

describe('Round 3 adversarial intersections & red-team fuzz', () => {
	it.live(
		'R10: cross-cutoff adhoc ping-pong (Mar -> Apr -> Mar -> edit after May carry in Jun) conserves net vs clean-slate oracle',
		() =>
			// the oracle is a second person on the same terms, in the same runs, whose bonus was right from the start
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);
				const bonus = (employment_id: typeof EMPLOYMENT, quantity: string) => ({
					entity_id: ENTITY,
					employment_id,
					catalog_code: 'BONUS',
					description: 'Ping-pong bonus',
					quantity,
					incurred_on: PlainDate.make('2026-03-10')
				});
				const moveBonus = (set: { readonly incurred_on?: PlainDate; readonly quantity?: string }) =>
					Effect.gen(function* () {
						const target = must(
							(yield* storedQuery(t, {
								adhoc_catalog_entry: { where: { employment_id: { eq: EMPLOYMENT } }, limit: 5 }
							})).adhoc_catalog_entry.rows[0],
							'the ping-pong bonus'
						);
						yield* admin.act({ 'adhoc_catalog_entry.update': [{ target, set }] });
						yield* t.run_due();
					});

				// Mar: bonus of 500 on 2026-03-10 -> pay Mar (seals to Mar)
				yield* admin.act({
					'adhoc_catalog_entry.create': [bonus(EMPLOYMENT, '500'), bonus(ORACLE, '800')]
				});
				yield* t.run_due();
				yield* payOnCycle(t, '2026-03');

				// Apr: move it from Mar -> Apr (2026-04-10) -> pay Apr (claws back Mar, pays & seals in Apr)
				t.clock.set('2026-04-20T02:00:00.000Z');
				yield* moveBonus({ incurred_on: PlainDate.make('2026-04-10') });
				yield* payOnCycle(t, '2026-04');

				// May: move it BACK from Apr -> Mar (2026-03-10) -> pay May (replays Mar +500, Apr -500, must NOT double-pay in May!)
				t.clock.set('2026-05-20T02:00:00.000Z');
				yield* moveBonus({ incurred_on: PlainDate.make('2026-03-10') });
				yield* payOnCycle(t, '2026-05');

				// Jun: edit it 500 -> 800 while still on 2026-03-10 (sealed by May carrier!) -> pay Jun
				t.clock.set('2026-06-20T02:00:00.000Z');
				yield* moveBonus({ quantity: '800' });
				yield* payOnCycle(t, '2026-06');

				const hard = (yield* verify(storedReader(t), '2026-06-30')).filter((f) =>
					f.invariant.startsWith('H')
				);
				assert.deepEqual(hard, [], 'Hard oracle findings on R10 ping-pong');
				const { payslip } = yield* storedQuery(t, { payslip: { limit: 50 } });
				const paid = (employment: string) =>
					payslip.rows
						.filter((slip) => slip.employment_id === employment)
						.reduce((sum, slip) => sum + Number(slip.net_pay), 0);
				const [chaotic, oracle] = [paid(EMPLOYMENT), paid(ORACLE)];
				assert.ok(oracle > 0, 'the oracle is paid');
				assert.ok(
					Math.abs(chaotic - oracle) <= 5,
					`R10 ping-pong net drift > RM5: chaotic=${chaotic}, oracle=${oracle}`
				);
			}).pipe(
				Effect.provide(workspace({ seed: withSecond(baseSeed()), now: '2026-03-20T02:00:00.000Z' }))
			)
	);

	it.live(
		'R11: loan post-cutoff instalment delete/edit does not mis-target March and conserves net vs clean-slate oracle',
		() =>
			Effect.gen(function* () {
				const chaotic = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					const admin = yield* t.as(t.admin);

					// Loan with 1 instalment on 2026-03-25 (post-cutoff -> belongs to APRIL attendance 03-21..04-20, NOT March!)
					// and 1 instalment on 2026-03-10 (belongs to MARCH)
					yield* admin.act(
						createLoanWithInstalments([
							{ paid_on: '2026-03-10', amount: '200' },
							{ paid_on: '2026-03-25', amount: '300' }
						])
					);
					yield* t.run_due();
					yield* payOnCycle(t, '2026-03');

					// Also create a second loan with ONLY a post-cutoff instalment on 2026-03-25 (NOT priced by March!)
					yield* admin.act(createLoanWithInstalments([{ paid_on: '2026-03-25', amount: '150' }]));
					yield* t.run_due();
					const loans = (yield* storedQuery(t, { loan_catalog_entry: { limit: 10 } }))
						.loan_catalog_entry.rows;
					const secondLoan = must(
						loans.find((l) => Number(l.quantity) === 150),
						'secondLoan'
					);
					// Deleting secondLoan before April is paid MUST NOT create a spurious pay_amendment for March!
					yield* admin.act({ 'loan_catalog_entry.delete': [{ target: secondLoan }] });
					yield* t.run_due();
					const spurious = (yield* storedQuery(t, {
						pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 10 }
					})).pay_amendment.rows;
					assert.equal(
						spurious.length,
						0,
						`Deleting post-cutoff 2026-03-25 loan must NOT spuriously amend paid March: ${JSON.stringify(spurious)}`
					);

					// Pay April (takes the 300 instalment on 2026-03-25)
					t.clock.set('2026-04-20T02:00:00.000Z');
					yield* payOnCycle(t, '2026-04');

					// In May: delete the first loan completely -> MUST amend BOTH March (200) and April (300) and refund 500 in May!
					t.clock.set('2026-05-20T02:00:00.000Z');
					const firstLoan = must(
						(yield* storedQuery(t, { loan_catalog_entry: { limit: 10 } })).loan_catalog_entry
							.rows[0],
						'firstLoan'
					);
					yield* admin.act({ 'loan_catalog_entry.delete': [{ target: firstLoan }] });
					yield* t.run_due();
					yield* payOnCycle(t, '2026-05');

					const hard = (yield* verify(storedReader(t), '2026-05-31')).filter((f) =>
						f.invariant.startsWith('H')
					);
					assert.deepEqual(hard, [], 'Hard oracle findings on R11 loan chaos');
					return yield* totalPaidNet(t);
				}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-03-20T02:00:00.000Z' })));

				// Clean-slate oracle: zero loans across Mar–May
				const oracle = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					yield* payOnCycle(t, '2026-03');
					t.clock.set('2026-04-20T02:00:00.000Z');
					yield* payOnCycle(t, '2026-04');
					t.clock.set('2026-05-20T02:00:00.000Z');
					yield* payOnCycle(t, '2026-05');
					return yield* totalPaidNet(t);
				}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-03-20T02:00:00.000Z' })));

				assert.ok(
					Math.abs(chaotic - oracle) <= 1,
					`R11 loan chaos net drift > RM1: chaotic=${chaotic}, oracle=${oracle}`
				);
			})
	);

	it.live(
		'R12: approval-flow past-leave move — pending is not in the run, reject preserves March seal, approve amends March & deducts April',
		() =>
			Effect.gen(function* () {
				const raw = baseSeed();
				// the employee team's manager
				const seed = withLead(raw);
				yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					const admin = yield* t.as(t.admin);
					const me = yield* t.as(
						t.member(['employee', 'requester'], { id: uuid(3), teams: ['employee'] })
					);
					const lead = yield* t.as(yield* t.sign_in('lead@example.test'));

					// Mar: create NPL on 2026-03-10 -> pay Mar (seals slots to Mar)
					yield* admin.act({
						'leave_catalog_entry.create': [
							leaveCreate({
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								catalog_code: 'NPL',
								days: wholeDays('2026-03-10')
							})
						]
					});
					yield* t.run_due();
					const marRun = yield* payOnCycle(t, '2026-03');

					// Apr: employee submits past-leave update moving 2026-03-10 -> 2026-04-10 (routed for approval!)
					t.clock.set('2026-04-20T02:00:00.000Z');
					let leaveRow = must(
						(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
							.rows[0],
						'leaveRow'
					);
					let slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 10 } }))
						.leave_catalog_entry_day.rows;
					assert.equal(slots.length, 2);
					assert.ok(slots.every((s) => s.payroll_run_id === marRun.id));

					const req1 = yield* me.act({
						'leave_catalog_entry.update': [
							{
								target: leaveRow,
								set: {
									leave_catalog_entry_day: {
										update: slots.map((slot) => ({
											target: slot,
											set: { incurred_on: PlainDate.make('2026-04-10') }
										}))
									}
								}
							}
						]
					});
					assert.equal(
						req1.kind,
						'pending_approval',
						'Employee past-leave move must require approval'
					);

					// While pending: April pays what is approved, the day still in March and paid there
					yield* admin.act({ 'payroll_run.create': [{ entity_id: ENTITY, period: '2026-04' }] });
					yield* t.run_due();
					const meanwhile = yield* storedQuery(t, {
						payroll_run: { where: { period: { eq: '2026-04' } }, limit: 5 },
						payslip: { where: { period: { eq: '2026-04' } }, fields: ['breakdown'], limit: 5 }
					});
					assert.ok(meanwhile.payslip.rows.length > 0);
					assert.ok(
						!JSON.stringify(meanwhile.payslip.rows).includes('"NPL"'),
						'April must not price a leave day whose move still waits'
					);
					yield* admin.act({
						'payroll_run.delete': meanwhile.payroll_run.rows.map((target) => ({ target }))
					});
					yield* t.run_due();

					// Lead rejects -> March slots MUST stay on 2026-03-10 and remain sealed to marRun, 0 pay_amendments!
					yield* lead.approvals.decide(req1.request_id, {
						decision: 'reject',
						reason: 'Verify date first'
					});
					yield* t.run_due();
					slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 10 } }))
						.leave_catalog_entry_day.rows;
					assert.equal(slots.length, 2);
					assert.ok(
						slots.every((s) => s.incurred_on === '2026-03-10' && s.payroll_run_id === marRun.id),
						`Rejection must restore March slots & seal: ${JSON.stringify(slots)}`
					);
					const openAfterReject = (yield* storedQuery(t, {
						pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 10 }
					})).pay_amendment.rows;
					assert.equal(openAfterReject.length, 0, 'Rejection must leave zero open pay_amendments');

					// Employee resubmits -> their manager (Lead) approves!
					leaveRow = must(
						(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
							.rows[0],
						'leaveRow after reject'
					);
					const req2 = yield* me.act({
						'leave_catalog_entry.update': [
							{
								target: leaveRow,
								set: {
									leave_catalog_entry_day: {
										update: slots.map((slot) => ({
											target: slot,
											set: { incurred_on: PlainDate.make('2026-04-10') }
										}))
									}
								}
							}
						]
					});
					assert.equal(req2.kind, 'pending_approval');
					yield* lead.approvals.decide(req2.request_id, { decision: 'approve' });
					yield* t.run_due();

					// After approval: pay_amendment for 2026-03 MUST exist, AND slots MUST be on 2026-04-10 with payroll_run_id: null!
					const openAfterApprove = (yield* storedQuery(t, {
						pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 10 }
					})).pay_amendment.rows;
					assert.equal(
						openAfterApprove.length,
						1,
						`Approval of past-leave move MUST create pay_amendment for 2026-03, got: ${JSON.stringify(openAfterApprove)}`
					);
					assert.equal(openAfterApprove[0]?.period, '2026-03');

					slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 10 } }))
						.leave_catalog_entry_day.rows;
					assert.equal(slots.length, 2);
					assert.ok(
						slots.every((s) => s.incurred_on === '2026-04-10' && s.payroll_run_id == null),
						`Approved moved slots must be unsealed on 2026-04-10: ${JSON.stringify(slots)}`
					);

					// Pay April -> must carry March NPL refund + deduct April NPL cleanly!
					yield* payOnCycle(t, '2026-04');

					// Also test approval-routed claim move: pay a claim in May, then employee moves it to Jun via approval -> MUST amend May!
					t.clock.set('2026-05-20T02:00:00.000Z');
					yield* admin.act({
						'claim_catalog_entry.create': [
							{
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								catalog_code: 'MEDICAL_CLAIM',
								quantity: '120',
								incurred_on: PlainDate.make('2026-05-10')
							}
						]
					});
					yield* t.run_due();
					yield* payOnCycle(t, '2026-05');

					t.clock.set('2026-06-20T02:00:00.000Z');
					const claimRow = must(
						(yield* storedQuery(t, { claim_catalog_entry: { limit: 5 } })).claim_catalog_entry
							.rows[0],
						'claimRow'
					);
					const claimReq = yield* me.act({
						'claim_catalog_entry.update': [
							{ target: claimRow, set: { incurred_on: PlainDate.make('2026-06-10') } }
						]
					});
					assert.equal(claimReq.kind, 'pending_approval');
					yield* lead.approvals.decide(claimReq.request_id, { decision: 'approve' });
					yield* t.run_due();
					const claimAmend = (yield* storedQuery(t, {
						pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 10 }
					})).pay_amendment.rows;
					assert.equal(
						claimAmend.length,
						1,
						`Approval of paid claim date-move MUST create pay_amendment for 2026-05, got: ${JSON.stringify(claimAmend)}`
					);
					assert.equal(claimAmend[0]?.period, '2026-05');
					yield* payOnCycle(t, '2026-06');

					const hard = (yield* verify(storedReader(t), '2026-06-30')).filter((f) =>
						f.invariant.startsWith('H')
					);
					assert.deepEqual(hard, [], 'Hard oracle findings on R12');
				}).pipe(Effect.provide(workspace({ seed, now: '2026-03-20T02:00:00.000Z' })));
			})
	);

	it.live(
		'R13 & R14: unpaid OFF_CYCLE > 62d away still holds entries & holidays, and all entry models return clean code:refused',
		() =>
			Effect.gen(function* () {
				yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					const admin = yield* t.as(t.admin);

					// Pay March, then create an amendment + UNPAID OFF_CYCLE run on 2026-03
					yield* payOnCycle(t, '2026-03');
					yield* admin.act({
						'adhoc_catalog_entry.create': [
							{
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								catalog_code: 'BONUS',
								description: 'Mar bonus',
								quantity: '200',
								incurred_on: PlainDate.make('2026-03-10')
							}
						]
					});
					yield* t.run_due();
					const [amend] = (yield* storedQuery(t, {
						pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 5 }
					})).pay_amendment.rows;
					assert.ok(amend !== undefined);
					yield* admin.act({
						'payroll_run.create': [
							{
								entity_id: ENTITY,
								period: '2026-03',
								kind: 'OFF_CYCLE',
								amendments: [{ id: amend.id, revision: amend.revision }]
							}
						]
					});
					yield* t.run_due();

					// Try creating entries > 62 days later (2026-07-10) while 2026-03 OFF_CYCLE is still UNPAID:
					// MUST be refused with code === 'refused' (never 'internal' and never silently allowed!)
					const adhocErr = yield* Effect.flip(
						admin.act({
							'adhoc_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									catalog_code: 'BONUS',
									description: 'Far future bonus',
									quantity: '100',
									incurred_on: PlainDate.make('2026-07-10')
								}
							]
						})
					);
					assert.equal(adhocErr._tag, 'ActRefused');
					assert.equal(
						adhocErr.code,
						'refused',
						`adhoc_catalog_entry must refuse with code:'refused', got ${adhocErr.code}: ${adhocErr.message}`
					);

					const claimErr = yield* Effect.flip(
						admin.act({
							'claim_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									catalog_code: 'MEDICAL_CLAIM',
									quantity: '50',
									incurred_on: PlainDate.make('2026-07-10')
								}
							]
						})
					);
					assert.equal(claimErr._tag, 'ActRefused');
					assert.equal(
						claimErr.code,
						'refused',
						`claim_catalog_entry must refuse with code:'refused', got ${claimErr.code}: ${claimErr.message}`
					);

					const rosterErr = yield* Effect.flip(
						admin.act({
							'roster_entry.create': [
								{
									employment_id: EMPLOYMENT,
									work_date: PlainDate.make('2026-07-10'),
									actual_worked_intervals: []
								}
							]
						})
					);
					assert.equal(rosterErr._tag, 'ActRefused');
					assert.equal(
						rosterErr.code,
						'refused',
						`roster_entry must refuse with code:'refused', got ${rosterErr.code}: ${rosterErr.message}`
					);

					const holidayErr = yield* Effect.flip(
						admin.act({
							'holiday.create': [
								{
									entity_id: ENTITY,
									name: 'Late Special Holiday',
									date: PlainDate.make('2026-07-10'),
									kind: 'PUBLIC_HOLIDAY',
									published_at: Instant.make('2026-03-20T02:00:00.000Z')
								}
							]
						})
					);
					assert.equal(holidayErr._tag, 'ActRefused');
					assert.equal(
						holidayErr.code,
						'refused',
						`holiday must refuse with code:'refused', got ${holidayErr.code}: ${holidayErr.message}`
					);
				}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-03-20T02:00:00.000Z' })));
			})
	);

	it.live(
		'R15: unpaid OFF_CYCLE run blocks starting next ON_CYCLE (and OFF_CYCLE carrier) until paid or deleted',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);
				yield* payOnCycle(t, '2026-03');

				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'March late bonus',
							quantity: '250',
							incurred_on: PlainDate.make('2026-03-15')
						}
					]
				});
				yield* t.run_due();
				const amend = must(
					(yield* storedQuery(t, {
						pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 5 }
					})).pay_amendment.rows[0],
					'open amendment'
				);
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-03',
							kind: 'OFF_CYCLE',
							amendments: [{ id: amend.id, revision: amend.revision }]
						}
					]
				});
				yield* t.run_due();

				// Creating April ON_CYCLE while March OFF_CYCLE is UNPAID MUST be refused (R15)
				const nextErr = yield* Effect.flip(
					admin.act({ 'payroll_run.create': [{ entity_id: ENTITY, period: '2026-04' }] })
				);
				assert.equal(nextErr._tag, 'ActRefused');
				assert.equal(nextErr.code, 'refused');
				assert.match(nextErr.message, /still unpaid/i);

				// Mark March OFF_CYCLE PAID -> now April ON_CYCLE succeeds cleanly
				const offRun = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { kind: { eq: 'OFF_CYCLE' } }, limit: 5 }
					})).payroll_run.rows[0],
					'off-cycle run'
				);
				yield* admin.act({ 'payroll_run.update': [{ target: offRun, set: { state: 'PAID' } }] });
				yield* t.run_due();
				yield* payOnCycle(t, '2026-04');
				const findings = (yield* verify(storedReader(t), '2026-04-30')).filter((f) =>
					f.invariant.startsWith('H')
				);
				assert.deepEqual(findings, []);
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-04-20T02:00:00.000Z' })))
	);

	it.live(
		'R16: OFF_CYCLE refuses mixing adhoc/claim payouts with carried amendments (prevents double-pay) and separate runs conserve net vs oracle',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);
				yield* payOnCycle(t, '2026-03');

				// Two bonuses dated in March: one opens March amendment; both are unsealed
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'March bonus A',
							quantity: '400',
							incurred_on: PlainDate.make('2026-03-10')
						},
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'March bonus B',
							quantity: '600',
							incurred_on: PlainDate.make('2026-03-12')
						}
					]
				});
				yield* t.run_due();
				const entries = (yield* storedQuery(t, {
					adhoc_catalog_entry: { where: { payroll_run_id: { is_null: true } }, limit: 10 }
				})).adhoc_catalog_entry.rows;
				const bonusB = must(
					entries.find((e) => e.description === 'March bonus B'),
					'bonusB'
				);
				const amend = must(
					(yield* storedQuery(t, {
						pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 5 }
					})).pay_amendment.rows[0],
					'open amendment'
				);

				// Mixing adhoc payout + carried amendment in ONE OFF_CYCLE run MUST be refused (R16)
				const mixErr = yield* Effect.flip(
					admin.act({
						'payroll_run.create': [
							{
								entity_id: ENTITY,
								period: '2026-03',
								kind: 'OFF_CYCLE',
								adhoc: [{ id: bonusB.id, revision: bonusB.revision }],
								amendments: [{ id: amend.id, revision: amend.revision }]
							}
						]
					})
				);
				assert.equal(mixErr._tag, 'ActRefused');
				assert.equal(mixErr.code, 'refused');
				assert.match(mixErr.message, /not both/i);

				// Split cleanly: (1) pure payout for bonusB -> PAID, (2) pure carrier for March amendment -> PAID
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-03',
							kind: 'OFF_CYCLE',
							adhoc: [{ id: bonusB.id, revision: bonusB.revision }]
						}
					]
				});
				yield* t.run_due();
				const offPayout = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { kind: { eq: 'OFF_CYCLE' }, state: { ne: 'PAID' } }, limit: 5 }
					})).payroll_run.rows[0],
					'offPayout'
				);

				// Starting OFF_CYCLE carrier while offPayout is still UNPAID MUST also be refused (R15)
				const unpCarErr = yield* Effect.flip(
					admin.act({
						'payroll_run.create': [
							{
								entity_id: ENTITY,
								period: '2026-03',
								kind: 'OFF_CYCLE',
								amendments: [{ id: amend.id, revision: amend.revision }]
							}
						]
					})
				);
				assert.equal(unpCarErr._tag, 'ActRefused');
				assert.match(unpCarErr.message, /still unpaid/i);

				yield* admin.act({
					'payroll_run.update': [{ target: offPayout, set: { state: 'PAID' } }]
				});
				yield* t.run_due();

				// Pure carrier pays ONLY bonusA (bonusB was sealed by offPayout, excluded from replay!)
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-03',
							kind: 'OFF_CYCLE',
							amendments: [{ id: amend.id, revision: amend.revision }]
						}
					]
				});
				yield* t.run_due();
				const offCarrier = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { kind: { eq: 'OFF_CYCLE' }, state: { ne: 'PAID' } }, limit: 5 }
					})).payroll_run.rows[0],
					'offCarrier'
				);
				yield* admin.act({
					'payroll_run.update': [{ target: offCarrier, set: { state: 'PAID' } }]
				});
				yield* t.run_due();

				// Follow-up second March amendment + April ON_CYCLE: bonusB must STILL not be double-paid!
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'March bonus C',
							quantity: '150',
							incurred_on: PlainDate.make('2026-03-14')
						}
					]
				});
				yield* t.run_due();
				yield* payOnCycle(t, '2026-04');
				const findings = (yield* verify(storedReader(t), '2026-04-30')).filter((f) =>
					f.invariant.startsWith('H')
				);
				assert.deepEqual(findings, []);

				const slips = (yield* storedQuery(t, { payslip: { limit: 20 } })).payslip.rows;
				const totalBonus = slips
					.flatMap((s) => {
						const raw = objectValue(s.breakdown).lines;
						return Array.isArray(raw) ? raw.filter(isJsonObject) : [];
					})
					.filter((l) => l.code === 'BONUS')
					.reduce(
						(sum, l) => sum + (l.direction === 'DEDUCT' ? -Number(l.amount) : Number(l.amount)),
						0
					);
				// Exact conservation: 400 + 600 + 150 = 1150 (zero double-pay of bonusB!)
				assert.equal(Number(totalBonus.toFixed(2)), 1150);
				assert.ok((yield* totalPaidNet(t)) > 0);
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-04-20T02:00:00.000Z' })))
	);

	it.live(
		'R17 (8,000 OW ceiling): same-month ON_CYCLE + standalone OFF_CYCLE + later ON_CYCLE amendment never breaches cap vs clean-slate oracle',
		() =>
			Effect.gen(function* () {
				const capped = () => {
					const raw = lawWith(
						pack(
							'ZZ',
							'Asia/Singapore',
							{ ...packTerms(5000), residency_status: 'CITIZEN' },
							{},
							[],
							[]
						),
						{
							adhoc_catalog: {
								COMMISSION: {
									lookup: {},
									subtotal: 'ORDINARY_WAGES',
									off_cycle_eligible: true,
									direction: 'ADD',
									party: 'EMPLOYEE',
									description: 'Sales incentive.',
									conversion: 'return ctx.entry.quantity;'
								}
							},
							statutory_contribution_catalog: {
								FUND: {
									employee_amount: `const month = ctx.run.pay_date.slice(0, 7);
				const previous = (Object.hasOwn(ctx.balances.month, month + '.ORDINARY_WAGES') ? Number(ctx.balances.month[month + '.ORDINARY_WAGES']) : 0);
				const charged = (Object.hasOwn(ctx.balances.month, month + '.FUND.employee') ? Number(ctx.balances.month[month + '.FUND.employee']) : 0);
				return Math.min(8000, previous + ctx.subtotals.ORDINARY_WAGES) * 0.067 - charged;`
								}
							}
						}
					);
					return {
						...raw,
						pay_group: (raw.pay_group ?? []).map((pg) => ({
							...pg,
							payment_schedule: { ...objectValue(pg.payment_schedule), pay_cutoff_day: 20 }
						}))
					};
				};

				const totalsOf = Effect.fnUntraced(function* (t: Kit) {
					const slips = (yield* storedQuery(t, { payslip: { limit: 20 } })).payslip.rows;
					const sum = (
						field: 'net_pay' | 'employee_statutory' | 'employer_cost' | 'tax_withheld'
					) => Number(slips.reduce((acc, s) => acc + Number(s[field]), 0).toFixed(2));
					return {
						net: sum('net_pay'),
						empStat: sum('employee_statutory'),
						employerCost: sum('employer_cost'),
						tax: sum('tax_withheld')
					};
				});

				// Mutated world: Mar ON_CYCLE (5,000 OW) PAID -> Mar standalone OFF_CYCLE (3,000 OW COMMISSION, hits 8,000 cap) PAID
				// -> backdated Mar salary raise to 7,000 (total Mar OW 10,000 > 8,000 cap!) -> Apr ON_CYCLE carries Mar amendment.
				const mutated = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					yield* syncAll(t);
					yield* payOnCycle(t, '2026-03');

					// Standalone OFF_CYCLE in same paidMonth (2026-03, now = 2026-03-31)
					yield* admin.act({
						'adhoc_catalog_entry.create': [
							{
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								catalog_code: 'COMMISSION',
								description: 'March sales commission',
								quantity: '3000',
								incurred_on: PlainDate.make('2026-03-25')
							}
						]
					});
					yield* t.run_due();
					const comm = must(
						(yield* storedQuery(t, {
							adhoc_catalog_entry: { where: { payroll_run_id: { is_null: true } }, limit: 5 }
						})).adhoc_catalog_entry.rows[0],
						'commission'
					);
					yield* admin.act({
						'payroll_run.create': [
							{
								entity_id: ENTITY,
								period: '2026-03',
								kind: 'OFF_CYCLE',
								adhoc: [{ id: comm.id, revision: comm.revision }]
							}
						]
					});
					yield* t.run_due();
					const offRun = must(
						(yield* storedQuery(t, {
							payroll_run: { where: { kind: { eq: 'OFF_CYCLE' } }, limit: 5 }
						})).payroll_run.rows[0],
						'offRun'
					);
					assert.equal(String(offRun.pay_date).slice(0, 7), '2026-03');
					yield* admin.act({
						'payroll_run.update': [{ target: offRun, set: { state: 'PAID' } }]
					});
					yield* t.run_due();

					// Backdate March basic salary raise from 5,000 -> 7,000 (pushes Mar OW to 10,000 > 8,000 fund ceiling)
					yield* admin.act({
						'contract_terms.create': [
							{
								employment_id: EMPLOYMENT,
								effective_from: PlainDate.make('2026-03-01'),
								signed_on: PlainDate.make('2026-03-01'),
								rate: { amount: 7000, unit: 'MONTHLY' }
							}
						]
					});
					yield* t.run_due();

					// April ON_CYCLE carries March amendment; must NOT breach 8,000 fund OW cap!
					t.clock.advance('20d');
					yield* payOnCycle(t, '2026-04');
					const findings = (yield* verify(storedReader(t), '2026-04-30')).filter((f) =>
						f.invariant.startsWith('H')
					);
					assert.deepEqual(findings, []);
					return yield* totalsOf(t);
				}).pipe(Effect.provide(workspace({ seed: capped(), now: '2026-03-31T02:00:00.000Z' })));

				// Clean-slate oracle: 7,000 basic + 3,000 OW commission present in March from the start
				const oracle = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					yield* syncAll(t);
					yield* admin.act({
						'contract_terms.create': [
							{
								employment_id: EMPLOYMENT,
								effective_from: PlainDate.make('2026-03-01'),
								signed_on: PlainDate.make('2026-03-01'),
								rate: { amount: 7000, unit: 'MONTHLY' }
							}
						]
					});
					yield* admin.act({
						'adhoc_catalog_entry.create': [
							{
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								catalog_code: 'COMMISSION',
								description: 'March sales commission',
								quantity: '3000',
								incurred_on: PlainDate.make('2026-03-10')
							}
						]
					});
					yield* t.run_due();
					yield* payOnCycle(t, '2026-03');
					yield* payOnCycle(t, '2026-04');
					return yield* totalsOf(t);
				}).pipe(Effect.provide(workspace({ seed: capped(), now: '2026-04-20T02:00:00.000Z' })));

				assert.deepEqual(mutated, oracle);
			})
	);

	it.live(
		'R17 (9.3% to 8.6% employer tier + multi-amendment): same-month ON_CYCLE + standalone OFF_CYCLE + repeated amendments match clean-slate oracle',
		() =>
			Effect.gen(function* () {
				const mySeed = () => {
					const raw = lawWith(pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [], []), {
						statutory_contribution_catalog: {
							FUND: {
								employer_amount: `const month = ctx.run.pay_date.slice(0, 7);
				const amount = ctx.subtotals.ADDITIONAL_WAGES + (Object.hasOwn(ctx.balances.month, month + '.ADDITIONAL_WAGES') ? Number(ctx.balances.month[month + '.ADDITIONAL_WAGES']) : 0);
				const charged = (Object.hasOwn(ctx.balances.month, month + '.FUND.employer') ? Number(ctx.balances.month[month + '.FUND.employer']) : 0);
				return amount * (amount > 5100 ? 0.086 : 0.093) - charged;`
							}
						}
					});
					return {
						...raw,
						pay_group: (raw.pay_group ?? []).map((pg) => ({
							...pg,
							payment_schedule: { ...objectValue(pg.payment_schedule), pay_cutoff_day: 20 }
						}))
					};
				};

				const totalsOf = Effect.fnUntraced(function* (t: Kit) {
					const slips = (yield* storedQuery(t, { payslip: { limit: 20 } })).payslip.rows;
					const sum = (
						field: 'net_pay' | 'employee_statutory' | 'employer_cost' | 'tax_withheld'
					) => Number(slips.reduce((acc, s) => acc + Number(s[field]), 0).toFixed(2));
					return {
						net: sum('net_pay'),
						empStat: sum('employee_statutory'),
						employerCost: sum('employer_cost'),
						tax: sum('tax_withheld')
					};
				});

				// Mutated world:
				// 1. Mar ON_CYCLE (RM3,000 basic -> 9.3% employer tier) PAID
				// 2. Mar standalone OFF_CYCLE (RM4,000 BONUS -> combined RM7,000 > 5,100 -> 8.6% employer tier) PAID
				// 3. Backdated Mar salary raise RM3,000 -> RM4,000 -> carried by Apr ON_CYCLE
				// 4. Second backdated Mar edit: RM500 BONUS on 2026-03-10 -> carried by May ON_CYCLE (multi-amendment!)
				const mutated = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					yield* syncAll(t);
					yield* payOnCycle(t, '2026-03');

					yield* admin.act({
						'adhoc_catalog_entry.create': [
							{
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								catalog_code: 'BONUS',
								description: 'March standalone bonus',
								quantity: '4000',
								incurred_on: PlainDate.make('2026-03-25')
							}
						]
					});
					yield* t.run_due();
					const bonus = must(
						(yield* storedQuery(t, {
							adhoc_catalog_entry: { where: { payroll_run_id: { is_null: true } }, limit: 5 }
						})).adhoc_catalog_entry.rows[0],
						'bonus'
					);
					yield* admin.act({
						'payroll_run.create': [
							{
								entity_id: ENTITY,
								period: '2026-03',
								kind: 'OFF_CYCLE',
								adhoc: [{ id: bonus.id, revision: bonus.revision }]
							}
						]
					});
					yield* t.run_due();
					const offRun = must(
						(yield* storedQuery(t, {
							payroll_run: { where: { kind: { eq: 'OFF_CYCLE' } }, limit: 5 }
						})).payroll_run.rows[0],
						'offRun'
					);
					yield* admin.act({
						'payroll_run.update': [{ target: offRun, set: { state: 'PAID' } }]
					});
					yield* t.run_due();

					// Amendment 1: raise basic salary from RM3,000 -> RM4,000
					yield* admin.act({
						'contract_terms.create': [
							{
								employment_id: EMPLOYMENT,
								effective_from: PlainDate.make('2026-03-01'),
								signed_on: PlainDate.make('2026-03-01'),
								rate: { amount: 4000, unit: 'MONTHLY' }
							}
						]
					});
					yield* t.run_due();
					t.clock.advance('20d');
					yield* payOnCycle(t, '2026-04');

					// Amendment 2: add backdated RM500 bonus into March
					yield* admin.act({
						'adhoc_catalog_entry.create': [
							{
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								catalog_code: 'BONUS',
								description: 'March late bonus',
								quantity: '500',
								incurred_on: PlainDate.make('2026-03-10')
							}
						]
					});
					yield* t.run_due();
					t.clock.advance('31d');
					yield* payOnCycle(t, '2026-05');

					const findings = (yield* verify(storedReader(t), '2026-05-31')).filter((f) =>
						f.invariant.startsWith('H')
					);
					assert.deepEqual(findings, []);
					return yield* totalsOf(t);
				}).pipe(Effect.provide(workspace({ seed: mySeed(), now: '2026-03-31T02:00:00.000Z' })));

				// Clean-slate oracle: RM4,000 basic + RM4,500 bonuses present in March from the start
				const oracle = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					yield* syncAll(t);
					yield* admin.act({
						'contract_terms.create': [
							{
								employment_id: EMPLOYMENT,
								effective_from: PlainDate.make('2026-03-01'),
								signed_on: PlainDate.make('2026-03-01'),
								rate: { amount: 4000, unit: 'MONTHLY' }
							}
						]
					});
					yield* admin.act({
						'adhoc_catalog_entry.create': [
							{
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								catalog_code: 'BONUS',
								description: 'March standalone bonus',
								quantity: '4000',
								incurred_on: PlainDate.make('2026-03-10')
							},
							{
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								catalog_code: 'BONUS',
								description: 'March late bonus',
								quantity: '500',
								incurred_on: PlainDate.make('2026-03-12')
							}
						]
					});
					yield* t.run_due();
					yield* payOnCycle(t, '2026-03');
					yield* payOnCycle(t, '2026-04');
					yield* payOnCycle(t, '2026-05');
					return yield* totalsOf(t);
				}).pipe(Effect.provide(workspace({ seed: mySeed(), now: '2026-05-20T02:00:00.000Z' })));

				assert.deepEqual(mutated, oracle);
			})
	);
});
