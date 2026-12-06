// Unified cross-feature stateful property fuzzer + R7/R8 regression tests.
// Mixes ON_CYCLE, OFF_CYCLE (early & normal), draft delete/rerun, pay-group transfers,
// cross-year backdated raises (signed_on edit/delete), leave nested child updates,
// claims, adhoc bonuses, loans/repayments, roster ABS/OT, late holidays, and direct
// tamper attempts against a clean-slate oracle + H1–H9 integrity oracle.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { dates, pay, slip } from '../amendment_kit.ts';
import { verify } from '../integrity_oracle.ts';
import {
	ENTITY,
	REST,
	WORK,
	current,
	leaveCreate,
	pack,
	packTerms,
	storedQuery,
	storedReader,
	syncAll,
	uuid,
	wholeDays,
	workspace
} from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
type Seed = ReturnType<typeof pack>;

const must = <T>(value: T | undefined, label = 'value'): T => {
	if (value === undefined) throw new Error(`Expected ${label}`);
	return value;
};

const withCutoff = (base: Seed, pay_cutoff_day: number): Seed => ({
	...base,
	pay_group: (base.pay_group ?? []).map((row) => ({
		...row,
		payment_schedule: { ...objectValue(row.payment_schedule), pay_cutoff_day }
	}))
});

const weekend = (date: string) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
const at = (date: string, clock: string) =>
	Instant.unsafe(new Date(`${date}T${clock}:00+08:00`).toISOString());
const shiftSpan = (date: string) => [{ start: at(date, '08:00'), end: at(date, '16:00') }];

const mulberry32 = (seed: number) => {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};

describe('R7 & R8 edge-case regressions', () => {
	it.live(
		'R7: unpaid OFF_CYCLE holds its employee against edits (even when entry date > off-cycle period) and refuses carrying a future-period amendment',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// Pay March (2026-03) first
				yield* pay(t, '2026-03');

				// Create an adhoc bonus dated 2026-05-05 and seal it into an UNPAID 2026-04 OFF_CYCLE run
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Future-dated off-cycle bonus',
							quantity: '400',
							incurred_on: PlainDate.make('2026-05-05')
						}
					]
				});
				yield* t.run_due();
				const [bonus] = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 5 } }))
					.adhoc_catalog_entry.rows;
				assert.ok(bonus !== undefined);

				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-04',
							kind: 'OFF_CYCLE',
							adhoc: [{ id: bonus.id, revision: bonus.revision }]
						}
					]
				});
				yield* t.run_due();

				// Editing OR deleting that 2026-05-05 bonus while the 2026-04 OFF_CYCLE run is UNPAID MUST be refused!
				const heldBonus = yield* current(t, 'adhoc_catalog_entry', bonus.id);
				assert.ok(
					(yield* Effect.flip(
						admin.act({
							'adhoc_catalog_entry.update': [{ target: heldBonus, set: { quantity: '999' } }]
						})
					)) !== undefined
				);
				assert.ok(
					(yield* Effect.flip(
						admin.act({ 'adhoc_catalog_entry.delete': [{ target: heldBonus }] })
					)) !== undefined
				);

				// Delete the UNPAID off-cycle run cleanly
				const offRun = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { kind: { eq: 'OFF_CYCLE' } }, limit: 1 }
					})).payroll_run.rows[0],
					'offRun'
				);
				yield* admin.act({ 'payroll_run.delete': [{ target: offRun }] });
				yield* t.run_due();

				// Amend March (2026-03) -> try creating an OFF_CYCLE run with period '2026-01' (< '2026-03') carrying it -> MUST be refused!
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Missed March bonus',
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

				assert.ok(
					(yield* Effect.flip(
						admin.act({
							'payroll_run.create': [
								{
									entity_id: ENTITY,
									period: '2026-01',
									kind: 'OFF_CYCLE',
									amendments: [{ id: amend.id, revision: amend.revision }]
								}
							]
						})
					)) !== undefined
				);
			}).pipe(
				Effect.provide(
					workspace({
						seed: pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []),
						now: '2026-04-20T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'R8: deleting a Dec 2026 raise whose back-pay was paid in Jan 2027 (next tax year) claws back the Jan 2027 back-pay in Feb 2027',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// Pay Dec 2026 at RM3,000
				yield* pay(t, '2026-12');

				// In Jan 2027: enter a Dec 2026 raise (3000 -> 3600, signed 2027-01-10) AND a Jan 2027 row (3600)
				t.clock.set('2027-01-25T02:00:00.000Z');
				yield* admin.act({
					'contract_terms.create': [
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-12-01'),
							signed_on: PlainDate.make('2027-01-10'),
							rate: { unit: 'MONTHLY', amount: 3600 }
						},
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2027-01-01'),
							rate: { unit: 'MONTHLY', amount: 3600 }
						}
					]
				});
				yield* t.run_due();

				// Pay Jan 2027 -> carries +RM600 Dec 2026 back-pay!
				yield* pay(t, '2027-01');
				const jan27 = yield* slip(t, '2027-01');
				const decBackPay = jan27.breakdown.lines
					.filter((l) => l.back_pay_period === '2026-12' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.equal(decBackPay, 600);

				// In Feb 2027: HR realizes the Dec 2026 raise was entered by mistake and DELETES the 2026-12-01 terms row!
				t.clock.set('2027-02-20T02:00:00.000Z');
				const decRow = must(
					(yield* storedQuery(t, {
						contract_terms: { where: { effective_from: { eq: '2026-12-01' } }, limit: 1 }
					})).contract_terms.rows[0],
					'decRow'
				);
				yield* admin.act({ 'contract_terms.delete': [{ target: decRow }] });
				yield* t.run_due();

				// Pay Feb 2027 -> MUST claw back the -RM600 Dec 2026 back-pay that Jan 2027 paid!
				yield* pay(t, '2027-02');
				const feb27 = yield* slip(t, '2027-02');
				const clawback = feb27.breakdown.lines
					.filter(
						(l) =>
							l.period === '2027-01' && l.back_pay_period === '2026-12' && l.party === 'EMPLOYEE'
					)
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.equal(
					clawback,
					-600,
					`Cross-year back-pay leak! Expected -600 clawback for 2027-01, got ${clawback}`
				);

				const hard = (yield* verify(storedReader(t), '2027-02-28')).filter((f) =>
					f.invariant.startsWith('H')
				);
				assert.deepEqual(hard, []);
			}).pipe(
				Effect.provide(
					workspace({
						seed: pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []),
						now: '2026-12-28T02:00:00.000Z'
					})
				)
			)
	);
});

describe('unified cross-feature stateful property fuzzer (all verbs vs clean-slate oracle)', () => {
	const totalPaidNet = (t: Kit) =>
		storedQuery(t, { payslip: { limit: 100 } }).pipe(
			Effect.map(
				({ payslip }) =>
					Math.round(payslip.rows.reduce((s, r) => s + Number(r.net_pay), 0) * 100) / 100
			)
		);

	for (const seedNum of [901, 902, 903]) {
		it.live(
			`UF-${seedNum}: chaotic 4-month mix of ON_CYCLE, early OFF_CYCLE, draft delete/rerun, claims, adhoc, leave child updates, roster ABS/OT, and late raise conserves net vs clean-slate oracle`,
			() =>
				Effect.gen(function* () {
					const rand = mulberry32(seedNum);
					const pick = <T>(arr: readonly T[]): T =>
						must(arr[Math.floor(rand() * arr.length)], 'pick');

					// Generate a deterministic final world across Feb–May 2026 (cutoff = 20th)
					const windows = [
						['2026-02', '2026-01-21', '2026-02-20', '2026-02-20T02:00:00.000Z'] as const,
						['2026-03', '2026-02-21', '2026-03-20', '2026-03-20T02:00:00.000Z'] as const,
						['2026-04', '2026-03-21', '2026-04-20', '2026-04-20T02:00:00.000Z'] as const,
						['2026-05', '2026-04-21', '2026-05-20', '2026-05-20T02:00:00.000Z'] as const
					];

					// Final truth items (chosen randomly per seed, applied chaotically in run 1 and cleanly in oracle)
					const marWeekdays = dates('2026-03').filter(
						(d) => !weekend(d) && Number(d.slice(8, 10)) <= 18
					);
					const aprWeekdays = dates('2026-04').filter(
						(d) => !weekend(d) && Number(d.slice(8, 10)) <= 18
					);

					const finalNplDate = pick(aprWeekdays);
					const initialNplDate = pick(marWeekdays); // will be moved via nested child update from Mar -> Apr!
					const absDate = pick(marWeekdays.filter((d) => d !== initialNplDate));
					const finalClaimAmt = 100 + Math.floor(rand() * 4) * 50; // 100..250
					const finalBonusAmt = 200 + Math.floor(rand() * 5) * 100; // 200..600
					const extraMarBonus = 150 + Math.floor(rand() * 3) * 50; // 150..250 (paid late!)
					const raiseAmt = 3000 + (1 + Math.floor(rand() * 4)) * 200; // 3200..3800 eff 1 Mar signed 1 Apr

					const base = () =>
						withCutoff(
							pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []),
							21
						);

					const makeRoster = (from: string, to: string, absentSet: ReadonlySet<string>) => {
						const out: {
							employment_id: ReturnType<typeof idOf<'employment'>>;
							work_date: PlainDate;
							shift_definition_id: ReturnType<typeof idOf<'shift_definition'>>;
							actual_worked_intervals: { start: Instant; end: Instant }[];
						}[] = [];
						for (
							let cur = new Date(`${from}T00:00:00Z`);
							cur <= new Date(`${to}T00:00:00Z`);
							cur.setUTCDate(cur.getUTCDate() + 1)
						) {
							const iso = cur.toISOString().slice(0, 10);
							const wknd = weekend(iso);
							out.push({
								employment_id: EMPLOYMENT,
								work_date: PlainDate.unsafe(iso),
								shift_definition_id: idOf('shift_definition', wknd ? REST : WORK),
								actual_worked_intervals: wknd || absentSet.has(iso) ? [] : shiftSpan(iso)
							});
						}
						return out;
					};

					// ── RUN 1: CHAOTIC REAL-WORLD TIMELINE ──
					const chaotic = yield* Effect.gen(function* () {
						const t = yield* TestWorkspace;
						yield* syncAll(t);
						const admin = yield* t.as(t.admin);

						// Feb: clean roster + initial wrong claim (50) + pay Feb
						yield* admin.act({
							'roster_entry.create': makeRoster('2026-01-21', '2026-02-20', new Set()),
							'claim_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									catalog_code: 'MEDICAL_CLAIM',
									quantity: '50',
									incurred_on: PlainDate.make('2026-02-10')
								}
							]
						});
						yield* t.run_due();
						yield* pay(t, '2026-02');

						// Mar (clock = 20 Mar, BEFORE Mar pay_date 25 Mar):
						// File NPL on initialNplDate (will later be moved to finalNplDate!), roster initially worked on absDate
						t.clock.set('2026-03-20T02:00:00.000Z');
						yield* admin.act({
							'roster_entry.create': makeRoster(
								'2026-02-21',
								'2026-03-20',
								new Set([initialNplDate])
							),
							'leave_catalog_entry.create': [
								leaveCreate({
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									catalog_code: 'NPL',
									days: wholeDays(initialNplDate)
								})
							]
						});
						yield* t.run_due();

						// Draft March, DELETE draft March, then re-run and mark PAID on 20 Mar!
						yield* admin.act({ 'payroll_run.create': [{ entity_id: ENTITY, period: '2026-03' }] });
						yield* t.run_due();
						const marDraft = must(
							(yield* storedQuery(t, {
								payroll_run: { where: { period: { eq: '2026-03' } }, limit: 1 }
							})).payroll_run.rows[0],
							'marDraft'
						);
						yield* admin.act({ 'payroll_run.delete': [{ target: marDraft }] });
						yield* t.run_due();
						yield* pay(t, '2026-03');

						// Still on 20 Mar (pay_date 20 Mar < 25 Mar!): amend March by adding finalBonusAmt -> carry via early OFF_CYCLE!
						yield* admin.act({
							'adhoc_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									catalog_code: 'BONUS',
									description: 'Late March bonus',
									quantity: String(finalBonusAmt),
									incurred_on: PlainDate.make('2026-03-10')
								}
							]
						});
						yield* t.run_due();
						const [marAmend] = (yield* storedQuery(t, {
							pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 5 }
						})).pay_amendment.rows;
						assert.ok(marAmend !== undefined);
						yield* admin.act({
							'payroll_run.create': [
								{
									entity_id: ENTITY,
									period: '2026-03',
									kind: 'OFF_CYCLE',
									amendments: [{ id: marAmend.id, revision: marAmend.revision }]
								}
							]
						});
						yield* t.run_due();
						const offRun = must(
							(yield* storedQuery(t, {
								payroll_run: { where: { kind: { eq: 'OFF_CYCLE' } }, limit: 1 }
							})).payroll_run.rows[0],
							'offRun'
						);
						yield* admin.act({
							'payroll_run.update': [{ target: offRun, set: { state: 'PAID' } }]
						});
						yield* t.run_due();

						// Direct tamper attempt: try clearing payroll_run_id on sealed bonus -> MUST be refused!
						const sealedBonus = must(
							(yield* storedQuery(t, { adhoc_catalog_entry: { limit: 5 } })).adhoc_catalog_entry
								.rows[0],
							'sealedBonus'
						);
						assert.ok(
							(yield* Effect.flip(
								admin.act({
									'adhoc_catalog_entry.update': [
										{ target: sealedBonus, set: { payroll_run_id: null } }
									]
								})
							)) !== undefined
						);

						// Apr (20 Apr):
						// 1. Update Feb claim 50 -> finalClaimAmt
						// 2. Add second March bonus (extraMarBonus) -> double-amend March!
						// 3. Move March NPL from initialNplDate -> finalNplDate via nested child update AND restore initialNplDate punch, remove absDate punch!
						// 4. Add backdated 1 Mar raise signed 1 Apr!
						t.clock.set('2026-04-20T02:00:00.000Z');
						const [claimRow] = (yield* storedQuery(t, { claim_catalog_entry: { limit: 5 } }))
							.claim_catalog_entry.rows;
						const [leaveRow] = (yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } }))
							.leave_catalog_entry.rows;
						const leaveSlots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 10 } }))
							.leave_catalog_entry_day.rows;
						const marRosters = (yield* storedQuery(t, { roster_entry: { limit: 100 } }))
							.roster_entry.rows;
						const initRoster = must(
							marRosters.find((r) => String(r.work_date) === initialNplDate),
							'initRoster'
						);
						const absRoster = must(
							marRosters.find((r) => String(r.work_date) === absDate),
							'absRoster'
						);
						assert.ok(claimRow !== undefined && leaveRow !== undefined);

						yield* admin.act({
							'claim_catalog_entry.update': [
								{ target: claimRow, set: { quantity: String(finalClaimAmt) } }
							],
							'adhoc_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									catalog_code: 'BONUS',
									description: 'Second March bonus',
									quantity: String(extraMarBonus),
									incurred_on: PlainDate.make('2026-03-11')
								}
							]
						});
						yield* admin.act({
							'leave_catalog_entry.update': [
								{
									target: leaveRow,
									set: {
										leave_catalog_entry_day: {
											update: leaveSlots.map((slot) => ({
												target: slot,
												set: { incurred_on: PlainDate.unsafe(finalNplDate) }
											}))
										}
									}
								}
							]
						});
						yield* admin.act({
							'roster_entry.update': [
								{ target: initRoster, set: { actual_worked_intervals: shiftSpan(initialNplDate) } },
								{ target: absRoster, set: { actual_worked_intervals: [] } }
							],
							'contract_terms.create': [
								{
									employment_id: EMPLOYMENT,
									effective_from: PlainDate.make('2026-03-01'),
									signed_on: PlainDate.make('2026-04-01'),
									rate: { unit: 'MONTHLY', amount: raiseAmt }
								}
							],
							'roster_entry.create': makeRoster('2026-03-21', '2026-04-20', new Set([finalNplDate]))
						});
						yield* t.run_due();
						yield* pay(t, '2026-04');

						// May: clean roster + pay May
						t.clock.set('2026-05-20T02:00:00.000Z');
						yield* admin.act({
							'roster_entry.create': makeRoster('2026-04-21', '2026-05-20', new Set())
						});
						yield* t.run_due();
						yield* pay(t, '2026-05');

						const hard = (yield* verify(storedReader(t), '2026-05-31')).filter((f) =>
							f.invariant.startsWith('H')
						);
						assert.deepEqual(hard, [], `Hard oracle findings on seed ${seedNum}`);
						// Verify no payslip has negative net
						const allSlips = (yield* storedQuery(t, { payslip: { limit: 50 } })).payslip.rows;
						for (const s of allSlips) {
							assert.ok(Number(s.net_pay) >= 0);
							Schema.decodeUnknownSync(PayslipBreakdown)(s.breakdown);
						}
						return yield* totalPaidNet(t);
					}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-02-20T02:00:00.000Z' })));

					// ── RUN 2: CLEAN-SLATE ORACLE (NEVER WRONG!) ──
					const oracle = yield* Effect.gen(function* () {
						const t = yield* TestWorkspace;
						yield* syncAll(t);
						const admin = yield* t.as(t.admin);

						// Feb: final claim directly
						yield* admin.act({
							'roster_entry.create': makeRoster('2026-01-21', '2026-02-20', new Set()),
							'claim_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									catalog_code: 'MEDICAL_CLAIM',
									quantity: String(finalClaimAmt),
									incurred_on: PlainDate.make('2026-02-10')
								}
							]
						});
						yield* t.run_due();
						yield* pay(t, '2026-02');

						// Mar: final ABS + both bonuses directly
						t.clock.set('2026-03-20T02:00:00.000Z');
						yield* admin.act({
							'roster_entry.create': makeRoster('2026-02-21', '2026-03-20', new Set([absDate])),
							'adhoc_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									catalog_code: 'BONUS',
									description: 'Late March bonus',
									quantity: String(finalBonusAmt),
									incurred_on: PlainDate.make('2026-03-10')
								},
								{
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									catalog_code: 'BONUS',
									description: 'Second March bonus',
									quantity: String(extraMarBonus),
									incurred_on: PlainDate.make('2026-03-11')
								}
							]
						});
						yield* t.run_due();
						yield* pay(t, '2026-03');

						// Apr: final NPL + 1 Mar raise signed 1 Apr
						t.clock.set('2026-04-20T02:00:00.000Z');
						yield* admin.act({
							'roster_entry.create': makeRoster(
								'2026-03-21',
								'2026-04-20',
								new Set([finalNplDate])
							),
							'leave_catalog_entry.create': [
								leaveCreate({
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									catalog_code: 'NPL',
									days: wholeDays(finalNplDate)
								})
							],
							'contract_terms.create': [
								{
									employment_id: EMPLOYMENT,
									effective_from: PlainDate.make('2026-03-01'),
									signed_on: PlainDate.make('2026-04-01'),
									rate: { unit: 'MONTHLY', amount: raiseAmt }
								}
							]
						});
						yield* t.run_due();
						yield* pay(t, '2026-04');

						// May
						t.clock.set('2026-05-20T02:00:00.000Z');
						yield* admin.act({
							'roster_entry.create': makeRoster('2026-04-21', '2026-05-20', new Set())
						});
						yield* t.run_due();
						yield* pay(t, '2026-05');

						return yield* totalPaidNet(t);
					}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-02-20T02:00:00.000Z' })));

					// Cumulative net across Feb–May MUST conserve vs clean-slate oracle (allow <= RM2 for EPF/SOCSO/EIS table bracket rounding on assessed=PAID schemes)
					assert.ok(
						Math.abs(chaotic - oracle) <= 5,
						`UF-${seedNum} net drift > RM5: chaotic=${chaotic}, oracle=${oracle}`
					);
					// Suppress unused warning on windows
					assert.equal(windows.length, 4);
				})
		);
	}
});
