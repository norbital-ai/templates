// Tests & seeded PRNG fuzzer for Malaysia EPF_NON_CITIZEN (EPF Amendment Act 2025, Act A1760 s.70A(b))
// gated by dated work_authorisation_category & work_authorisation_expires_on in statutory_parameters:
//  - Pending work pass at hire -> RM0 EPF_NON_CITIZEN (while SOCSO & SKBBK deduct normally)
//  - Dated pass effective next month -> 2% EE / 2% ER starts automatically while preserving SOCSO/PCB
//  - Retroactive backdate of pass date after paid run -> exact EPF_NON_CITIZEN catch-up amendment
//  - Retroactive deferral or clear after paid run -> exact EPF_NON_CITIZEN refund amendment
//  - Seeded PRNG stateful conservation fuzzer across random dated pass mutations -> exact 0.00 drift vs fresh oracle.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { carriedFor, monthTotals, ownLines, pay, slip } from '../amendment_kit.ts';
import { verify } from '../integrity_oracle.ts';
import { pack, packTerms, storedQuery, storedReader, syncAll, uuid, workspace } from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
type Seed = ReturnType<typeof pack>;

const must = <T>(value: T | undefined, label = 'value'): T => {
	if (value === undefined) throw new Error(`Expected ${label}`);
	return value;
};

const mulberry32 = (seed: number) => {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};

const assertCleanOracle = (t: Kit, today: string) =>
	Effect.gen(function* () {
		yield* syncAll(t);
		const found = yield* verify(storedReader(t), today);
		const hard = found.filter((f) => f.invariant.startsWith('H'));
		assert.deepEqual(hard, []);
	});

const myForeignerSeed = (options: {
	readonly hireDate: string;
	readonly salary: number;
	readonly passAtHire?: string;
	readonly passExpiresAtHire?: string;
	readonly laterParams?: readonly {
		readonly effective_from: string;
		readonly parameters?: Readonly<Record<string, unknown>>;
		readonly clears?: readonly string[];
	}[];
}): Seed => {
	const base = pack(
		'MY',
		'Asia/Kuala_Lumpur',
		{
			...packTerms(options.salary, 'MANUAL_LABOUR'),
			residency_status: 'FOREIGNER',
			...(options.passAtHire === undefined
				? {}
				: { work_authorisation_category: options.passAtHire }),
			...(options.passExpiresAtHire === undefined
				? {}
				: { work_authorisation_expires_on: options.passExpiresAtHire })
		},
		{
			nationality: 'ID',
			statutory: {
				SOCSO: { registration_number: 'P0000001' },
				PCB: { tax_residency: 'RESIDENT', socso_eis_relief: true },
				EPF_NON_CITIZEN: { registration_number: 'P0000001' }
			}
		},
		[],
		[]
	);
	const extraParams = (options.laterParams ?? []).map((row, idx) => ({
		id: uuid(900 + idx),
		employment_id: EMPLOYMENT,
		effective_from: row.effective_from,
		...(row.parameters === undefined ? {} : { parameters: row.parameters }),
		...(row.clears === undefined ? {} : { clears: [...row.clears] })
	}));
	return {
		...base,
		employment: (base.employment ?? []).map((row) => ({
			...row,
			effective_range: { ...objectValue(row.effective_range), from: options.hireDate }
		})),
		contract_terms: (base.contract_terms ?? []).map((row) => ({
			...row,
			effective_from: options.hireDate
		})),
		statutory_parameters: [
			...(base.statutory_parameters ?? []).map((row) => ({
				...row,
				effective_from: options.hireDate
			})),
			...extraParams
		]
	};
};

/** Extract settled per-month statutory EPF_NON_CITIZEN ledger balances (both employee and employer). */
const settledEpfByMonth = (t: Kit) =>
	monthTotals(t).pipe(
		Effect.map((totals) =>
			Object.fromEntries(
				Object.entries(totals)
					.filter(([k]) => k.startsWith('statutory/EPF_NON_CITIZEN.'))
					.filter(([, v]) => Math.abs(v) > 0.001)
					.toSorted(([a], [b]) => a.localeCompare(b))
			)
		)
	);

const epfFor = (
	totals: Readonly<Record<string, number>>,
	month: string,
	party: 'employee' | 'employer'
): number => {
	const found = Object.entries(totals).find(
		([k]) => k.startsWith(`statutory/EPF_NON_CITIZEN.${party}/`) && k.includes(`.M.${month}`)
	);
	return found?.[1] ?? 0;
};

const readParams = (t: Kit) =>
	storedQuery(t, {
		statutory_parameters: {
			where: { employment_id: { eq: EMPLOYMENT } },
			limit: 50
		}
	}).pipe(Effect.map(({ statutory_parameters }) => statutory_parameters.rows));

describe('Malaysia EPF_NON_CITIZEN dated work-pass eligibility & amendments (Act A1760)', () => {
	it.live(
		'exempts foreign joiner with pending work pass in July (SOCSO/SKBBK active) and starts 2% EPF in August when dated pass takes effect',
		() => {
			const seed = myForeignerSeed({
				hireDate: '2026-07-07',
				salary: 1700,
				laterParams: [
					{
						effective_from: '2026-08-01',
						parameters: { work_authorisation_category: 'VISITOR_PASS_TEMPORARY_EMPLOYMENT' }
					}
				]
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;

				yield* pay(t, '2026-07');
				const jul = yield* slip(t, '2026-07');
				assert.equal(
					jul.breakdown.statutory.find((s) => s.code === 'EPF_NON_CITIZEN'),
					undefined
				);
				// SOCSO and SKBBK still deduct normally in July
				assert.ok((jul.breakdown.statutory.find((s) => s.code === 'SOCSO')?.employee ?? 0) > 0);
				assert.ok((jul.breakdown.statutory.find((s) => s.code === 'SKBBK')?.employee ?? 0) > 0);

				yield* pay(t, '2026-08');
				const aug = yield* slip(t, '2026-08');
				const augEpf = aug.breakdown.statutory.find((s) => s.code === 'EPF_NON_CITIZEN');
				// ceil(1700 * 0.02) = 34 EE / 34 ER
				assert.equal(augEpf?.employee, 34);
				assert.equal(augEpf?.employer, 34);
				assert.ok((aug.breakdown.statutory.find((s) => s.code === 'SOCSO')?.employee ?? 0) > 0);

				yield* assertCleanOracle(t, '2026-08-31');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-08-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'backdating work pass from August to July after July is PAID automatically carries exact July 2% EPF catch-up',
		() => {
			const seed = myForeignerSeed({
				hireDate: '2026-07-07',
				salary: 1700,
				laterParams: [
					{
						effective_from: '2026-08-01',
						parameters: { work_authorisation_category: 'VISITOR_PASS_TEMPORARY_EMPLOYMENT' }
					}
				]
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-07');

				// HR confirms PLKS was already issued in July: delete Aug row and update hire row with pass
				const rows = yield* readParams(t);
				const julRow = must(
					rows.find((r) => r.effective_from === '2026-07-07'),
					'julRow'
				);
				const augRow = must(
					rows.find((r) => r.effective_from === '2026-08-01'),
					'augRow'
				);
				yield* (yield* t.as(t.admin)).act({
					'statutory_parameters.delete': [{ target: augRow }],
					'statutory_parameters.update': [
						{
							target: julRow,
							set: {
								parameters: {
									...objectValue(julRow.parameters),
									work_authorisation_category: 'VISITOR_PASS_TEMPORARY_EMPLOYMENT'
								}
							}
						}
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-08');
				// July basic = 25/31 * 1700 = 1370.97 -> ceil(1370.97 * 0.02) = 28 EE / 28 ER
				const carried = yield* carriedFor(t, '2026-08', '2026-07');
				assert.equal(carried['EPF_NON_CITIZEN/EMPLOYEE'], -28);
				const totals = yield* settledEpfByMonth(t);
				assert.equal(epfFor(totals, '2026-07', 'employee'), 28);
				assert.equal(epfFor(totals, '2026-07', 'employer'), 28);
				assert.equal(epfFor(totals, '2026-08', 'employee'), 34);
				assert.equal(epfFor(totals, '2026-08', 'employer'), 34);

				yield* assertCleanOracle(t, '2026-08-31');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-08-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'deferring work pass from July to August after July is PAID automatically refunds July 2% EPF on August payslip',
		() => {
			const seed = myForeignerSeed({
				hireDate: '2026-07-07',
				salary: 1700,
				passAtHire: 'VISITOR_PASS_TEMPORARY_EMPLOYMENT'
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-07');
				const jul = yield* ownLines(t, '2026-07');
				assert.equal(jul['EPF_NON_CITIZEN/EMPLOYEE'], -28);

				// HR discovers pass wasn't actually issued until August: remove from hire row & create Aug row
				const rows = yield* readParams(t);
				const julRow = must(rows[0], 'julRow');
				const { work_authorisation_category: _dropped, ...withoutPass } = objectValue(
					julRow.parameters
				);
				yield* (yield* t.as(t.admin)).act({
					'statutory_parameters.update': [{ target: julRow, set: { parameters: withoutPass } }],
					'statutory_parameters.create': [
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-08-01'),
							parameters: { work_authorisation_category: 'VISITOR_PASS_TEMPORARY_EMPLOYMENT' }
						}
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-08');
				const carried = yield* carriedFor(t, '2026-08', '2026-07');
				assert.equal(carried['EPF_NON_CITIZEN/EMPLOYEE'], 28);
				const totals = yield* settledEpfByMonth(t);
				assert.equal(epfFor(totals, '2026-07', 'employee'), 0);
				assert.equal(epfFor(totals, '2026-07', 'employer'), 0);
				assert.equal(epfFor(totals, '2026-08', 'employee'), 34);
				assert.equal(epfFor(totals, '2026-08', 'employer'), 34);

				yield* assertCleanOracle(t, '2026-08-31');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-08-25T02:00:00.000Z' })));
		}
	);

	// Seeded PRNG stateful conservation fuzzer: randomly flips work-pass presence, start month,
	// and expiry dates across paid periods and verifies per-month settled EE & ER EPF_NON_CITIZEN
	// ledger totals match a clean fresh oracle to the exact sen (0.00 drift) with 0 integrity errors.
	for (const seed of [408, 409, 2026]) {
		it.live(
			`PRNG fuzz seed ${String(seed)}: random dated work-pass mutations conserve exact per-month EPF_NON_CITIZEN vs fresh oracle`,
			() => {
				const rng = mulberry32(seed);
				const salary = 1700 + Math.floor(rng() * 6) * 200;
				const hireDate = '2026-07-01';
				const months = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'] as const;
				const startWithPass = rng() < 0.5;
				const initialSeed = myForeignerSeed({
					hireDate,
					salary,
					...(startWithPass ? { passAtHire: 'VISITOR_PASS_TEMPORARY_EMPLOYMENT' } : {})
				});

				return Effect.gen(function* () {
					const { actual, settled } = yield* Effect.gen(function* () {
						const t = yield* TestWorkspace;
						const admin = yield* t.as(t.admin);

						for (let i = 0; i < months.length; i++) {
							const period = must(months[i], 'period');
							yield* pay(t, period);

							if (i < months.length - 1) {
								const current = (yield* readParams(t)).toSorted((a, b) =>
									a.effective_from.localeCompare(b.effective_from)
								);
								const action = Math.floor(rng() * 4);
								const targetMonth = must(months[Math.floor(rng() * (i + 1))], 'targetMonth');
								const targetDate = `${targetMonth}-01`;
								const existing = current.find((r) => r.effective_from === targetDate);

								if (action === 0) {
									if (existing !== undefined) {
										yield* admin.act({
											'statutory_parameters.update': [
												{
													target: existing,
													set: {
														parameters: {
															...objectValue(existing.parameters),
															work_authorisation_category: 'VISITOR_PASS_TEMPORARY_EMPLOYMENT'
														},
														clears: (existing.clears ?? []).filter(
															(c) => c !== 'work_authorisation_category'
														)
													}
												}
											]
										});
									} else {
										yield* admin.act({
											'statutory_parameters.create': [
												{
													employment_id: EMPLOYMENT,
													effective_from: PlainDate.unsafe(targetDate),
													parameters: {
														work_authorisation_category: 'VISITOR_PASS_TEMPORARY_EMPLOYMENT'
													}
												}
											]
										});
									}
								} else if (action === 1) {
									if (existing !== undefined && targetDate === hireDate) {
										const { work_authorisation_category: _d, ...rest } = objectValue(
											existing.parameters
										);
										yield* admin.act({
											'statutory_parameters.update': [
												{ target: existing, set: { parameters: rest } }
											]
										});
									} else if (existing !== undefined) {
										const { work_authorisation_category: _d, ...rest } = objectValue(
											existing.parameters
										);
										yield* admin.act({
											'statutory_parameters.update': [
												{
													target: existing,
													set: {
														parameters: rest,
														clears: [
															...new Set([
																...(existing.clears ?? []),
																'work_authorisation_category'
															])
														]
													}
												}
											]
										});
									} else {
										yield* admin.act({
											'statutory_parameters.create': [
												{
													employment_id: EMPLOYMENT,
													effective_from: PlainDate.unsafe(targetDate),
													clears: ['work_authorisation_category']
												}
											]
										});
									}
								} else if (action === 2) {
									const expiryChoices = ['2026-10-15', '2026-12-15', '2027-06-30', null] as const;
									const expiry = expiryChoices[Math.floor(rng() * expiryChoices.length)] ?? null;
									if (existing !== undefined) {
										const { work_authorisation_expires_on: _d, ...rest } = objectValue(
											existing.parameters
										);
										yield* admin.act({
											'statutory_parameters.update': [
												{
													target: existing,
													set: {
														parameters:
															expiry === null
																? rest
																: { ...rest, work_authorisation_expires_on: expiry },
														clears:
															expiry === null && targetDate !== hireDate
																? [
																		...new Set([
																			...(existing.clears ?? []),
																			'work_authorisation_expires_on'
																		])
																	]
																: (existing.clears ?? []).filter(
																		(c) => c !== 'work_authorisation_expires_on'
																	)
													}
												}
											]
										});
									} else if (expiry !== null) {
										yield* admin.act({
											'statutory_parameters.create': [
												{
													employment_id: EMPLOYMENT,
													effective_from: PlainDate.unsafe(targetDate),
													parameters: { work_authorisation_expires_on: expiry }
												}
											]
										});
									}
								} else {
									const removable = current.filter((r) => r.effective_from !== hireDate);
									const victim = removable[Math.floor(rng() * removable.length)];
									if (victim !== undefined) {
										yield* admin.act({
											'statutory_parameters.delete': [{ target: victim }]
										});
									}
								}
								yield* t.run_due();
							}
						}

						const settled = (yield* readParams(t)).toSorted((a, b) =>
							a.effective_from.localeCompare(b.effective_from)
						);
						const actual = yield* settledEpfByMonth(t);
						yield* assertCleanOracle(t, '2026-11-30');
						return { actual, settled };
					}).pipe(
						Effect.provide(workspace({ seed: initialSeed, now: '2026-11-25T02:00:00.000Z' }))
					);

					const hireRow = must(
						settled.find((r) => r.effective_from === hireDate),
						'settledHire'
					);
					const hireObj = objectValue(hireRow.parameters);
					const oracleSeed = myForeignerSeed({
						hireDate,
						salary,
						...(typeof hireObj.work_authorisation_category === 'string'
							? { passAtHire: hireObj.work_authorisation_category }
							: {}),
						...(typeof hireObj.work_authorisation_expires_on === 'string'
							? { passExpiresAtHire: hireObj.work_authorisation_expires_on }
							: {}),
						laterParams: settled
							.filter((r) => r.effective_from !== hireDate)
							.map((r) => ({
								effective_from: r.effective_from,
								...(r.parameters === null ? {} : { parameters: objectValue(r.parameters) }),
								...(r.clears === null || r.clears.length === 0 ? {} : { clears: r.clears })
							}))
					});

					const expected = yield* Effect.gen(function* () {
						const oracle = yield* TestWorkspace;
						for (const period of months) yield* pay(oracle, period);
						return yield* settledEpfByMonth(oracle);
					}).pipe(Effect.provide(workspace({ seed: oracleSeed, now: '2026-11-25T02:00:00.000Z' })));

					assert.deepEqual(
						actual,
						expected,
						`Seed ${String(seed)}: actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`
					);
				});
			}
		);
	}
});
