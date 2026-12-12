// Date-driven eligibility, paid-period corrections and an independent replay over a fictional scheme.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { carriedFor, monthTotals, ownLines, pay, slip } from '../amendment_kit.ts';
import { verify } from '../integrity_oracle.ts';
import {
	lawWith,
	pack,
	packTerms,
	storedQuery,
	storedReader,
	syncAll,
	uuid,
	workspace
} from '../kit.ts';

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

const passSeed = (options: {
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
	const seed = pack(
		'ZZ',
		'Asia/Kuala_Lumpur',
		{
			...packTerms(options.salary),
			residency_status: 'FOREIGNER',
			...(options.passAtHire === undefined
				? {}
				: { work_authorisation_category: options.passAtHire }),
			...(options.passExpiresAtHire === undefined
				? {}
				: { work_authorisation_expires_on: options.passExpiresAtHire })
		},
		{},
		[],
		[]
	);
	const base = lawWith(seed, {
		statutory_contribution_catalog: {
			PASS_FUND: {
				description: 'A matching contribution while a site pass is valid on pay day.',
				kind: 'CONTRIBUTION',
				depends_on: [],
				subtotal: 'NET',
				employer_cost_subtotal: 'NET',
				balance_window: 'MONTH',
				lookup: { rate: 0.07 },
				eligibility: `const terms = ctx.subject.employment.terms;
					return get(terms, 'work_authorisation_category', '') === 'SITE_ACCESS'
						&& get(terms, 'work_authorisation_expires_on', '9999-12-31') >= ctx.run.pay_date;`,
				employee_amount: 'return Math.ceil(ctx.subtotals.ORDINARY_WAGES * ctx.lookup.rate);',
				employer_amount: 'return Math.ceil(ctx.subtotals.ORDINARY_WAGES * ctx.lookup.rate);'
			}
		}
	});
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

/** Extract settled per-month statutory PASS_FUND ledger balances (both employee and employer). */
const settledByMonth = (t: Kit) =>
	monthTotals(t).pipe(
		Effect.map((totals) =>
			Object.fromEntries(
				Object.entries(totals)
					.filter(([k]) => k.startsWith('statutory/PASS_FUND.'))
					.filter(([, v]) => Math.abs(v) > 0.001)
					.toSorted(([a], [b]) => a.localeCompare(b))
			)
		)
	);

const fundFor = (
	totals: Readonly<Record<string, number>>,
	month: string,
	party: 'employee' | 'employer'
): number => {
	const found = Object.entries(totals).find(
		([k]) => k.startsWith(`statutory/PASS_FUND.${party}/`) && k.includes(`.M.${month}`)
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

describe('Dated work-pass eligibility and amendments', () => {
	it.live(
		'exempts foreign joiner with pending work pass in July (FUND/TAX active) and starts 7% contribution in August when dated pass takes effect',
		() => {
			const seed = passSeed({
				hireDate: '2026-07-07',
				salary: 1700,
				laterParams: [
					{
						effective_from: '2026-08-01',
						parameters: { work_authorisation_category: 'SITE_ACCESS' }
					}
				]
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;

				yield* pay(t, '2026-07');
				const jul = yield* slip(t, '2026-07');
				assert.equal(
					jul.breakdown.statutory.find((s) => s.code === 'PASS_FUND'),
					undefined
				);
				// FUND and TAX still deduct normally in July
				assert.ok((jul.breakdown.statutory.find((s) => s.code === 'FUND')?.employee ?? 0) > 0);
				assert.ok((jul.breakdown.statutory.find((s) => s.code === 'TAX')?.employee ?? 0) > 0);

				yield* pay(t, '2026-08');
				const aug = yield* slip(t, '2026-08');
				const augFund = aug.breakdown.statutory.find((s) => s.code === 'PASS_FUND');
				// ceil(1700 * 0.07) = 119 EE / 119 ER
				assert.equal(augFund?.employee, 119);
				assert.equal(augFund?.employer, 119);
				assert.ok((aug.breakdown.statutory.find((s) => s.code === 'FUND')?.employee ?? 0) > 0);

				yield* assertCleanOracle(t, '2026-08-31');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-08-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'backdating work pass from August to July after July is PAID automatically carries exact July 7% contribution catch-up',
		() => {
			const seed = passSeed({
				hireDate: '2026-07-07',
				salary: 1700,
				laterParams: [
					{
						effective_from: '2026-08-01',
						parameters: { work_authorisation_category: 'SITE_ACCESS' }
					}
				]
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-07');

				// HR confirms the pass was already issued in July: delete Aug row and update hire row with pass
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
									work_authorisation_category: 'SITE_ACCESS'
								}
							}
						}
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-08');
				// July basic = 25/31 * 1700 = 1370.97 -> ceil(1370.97 * 0.07) = 96 EE / 96 ER
				const carried = yield* carriedFor(t, '2026-08', '2026-07');
				assert.equal(carried['PASS_FUND/EMPLOYEE'], -96);
				const totals = yield* settledByMonth(t);
				assert.equal(fundFor(totals, '2026-07', 'employee'), 96);
				assert.equal(fundFor(totals, '2026-07', 'employer'), 96);
				assert.equal(fundFor(totals, '2026-08', 'employee'), 119);
				assert.equal(fundFor(totals, '2026-08', 'employer'), 119);

				yield* assertCleanOracle(t, '2026-08-31');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-08-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'deferring work pass from July to August after July is PAID automatically refunds July 7% contribution on August payslip',
		() => {
			const seed = passSeed({
				hireDate: '2026-07-07',
				salary: 1700,
				passAtHire: 'SITE_ACCESS'
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-07');
				const jul = yield* ownLines(t, '2026-07');
				assert.equal(jul['PASS_FUND/EMPLOYEE'], -96);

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
							parameters: { work_authorisation_category: 'SITE_ACCESS' }
						}
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-08');
				const carried = yield* carriedFor(t, '2026-08', '2026-07');
				assert.equal(carried['PASS_FUND/EMPLOYEE'], 96);
				const totals = yield* settledByMonth(t);
				assert.equal(fundFor(totals, '2026-07', 'employee'), 0);
				assert.equal(fundFor(totals, '2026-07', 'employer'), 0);
				assert.equal(fundFor(totals, '2026-08', 'employee'), 119);
				assert.equal(fundFor(totals, '2026-08', 'employer'), 119);

				yield* assertCleanOracle(t, '2026-08-31');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-08-25T02:00:00.000Z' })));
		}
	);

	// Seeded PRNG stateful conservation fuzzer: randomly flips work-pass presence, start month,
	// and expiry dates across paid periods and verifies per-month settled EE & ER PASS_FUND
	// ledger totals match a clean fresh oracle to the exact sen (0.00 drift) with 0 integrity errors.
	for (const seed of [408, 409, 2026]) {
		it.live(
			`PRNG fuzz seed ${String(seed)}: random dated work-pass mutations conserve exact per-month PASS_FUND vs fresh oracle`,
			() => {
				const rng = mulberry32(seed);
				const salary = 1700 + Math.floor(rng() * 6) * 200;
				const hireDate = '2026-07-01';
				const months = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'] as const;
				const startWithPass = rng() < 0.5;
				const initialSeed = passSeed({
					hireDate,
					salary,
					...(startWithPass ? { passAtHire: 'SITE_ACCESS' } : {})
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
															work_authorisation_category: 'SITE_ACCESS'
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
														work_authorisation_category: 'SITE_ACCESS'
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
						const actual = yield* settledByMonth(t);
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
					const oracleSeed = passSeed({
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
						return yield* settledByMonth(oracle);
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
