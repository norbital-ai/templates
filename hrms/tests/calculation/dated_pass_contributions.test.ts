// A scheme owed only while a dated pass stands: what a pass keyed late corrects in closed months, against the same facts
// known from the start. The scheme is fictional.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { carriedFor, cents, ownLines, pay, signed, slip } from '../pay_kit.ts';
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

/** What was charged to PASS_FUND for each month, on its own payslip or carried by a later one, by party. */
const fundByMonth = (t: Kit) =>
	storedQuery(t, { payslip: { limit: 12 } }).pipe(
		Effect.map(({ payslip }) => {
			const totals = new Map<string, number>();
			for (const row of payslip.rows)
				for (const line of Schema.decodeUnknownSync(PayslipBreakdown)(row.breakdown).lines) {
					if (line.code !== 'PASS_FUND' && line.code !== 'PASS_FUND_EMPLOYER') continue;
					const key = `${line.period ?? row.period}/${line.party}`;
					const charge = line.party === 'EMPLOYER' ? signed(line) : -signed(line);
					totals.set(key, cents((totals.get(key) ?? 0) + charge));
				}
			return Object.fromEntries([...totals].filter(([, value]) => value !== 0));
		})
	);

const readParams = (t: Kit) =>
	storedQuery(t, {
		statutory_parameters: {
			where: { employment_id: { eq: EMPLOYMENT } },
			limit: 50
		}
	}).pipe(Effect.map(({ statutory_parameters }) => statutory_parameters.rows));

describe('a scheme owed while a dated pass stands', () => {
	it.live(
		'charges nothing in July to a joiner whose pass is pending, and 7% from August, when the pass takes effect',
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
		'a pass moved back from August to July after July is closed charges July’s 7% on August’s payslip',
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
				assert.deepEqual(yield* fundByMonth(t), {
					'2026-07/EMPLOYEE': 96,
					'2026-07/EMPLOYER': 96,
					'2026-08/EMPLOYEE': 119,
					'2026-08/EMPLOYER': 119
				});

				yield* assertCleanOracle(t, '2026-08-31');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-08-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'a pass moved on from July to August after July is closed gives July’s 7% back on August’s payslip',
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
				assert.deepEqual(yield* fundByMonth(t), {
					'2026-08/EMPLOYEE': 119,
					'2026-08/EMPLOYER': 119
				});

				yield* assertCleanOracle(t, '2026-08-31');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-08-25T02:00:00.000Z' })));
		}
	);

	// random changes to the pass, its first month and its expiry between closed months: every month ends charged what it is
	// charged where the same facts were known from the start
	for (const seed of [408, 409, 2026]) {
		it.live(
			`random changes to a dated pass (seed ${String(seed)}) leave every month charged as if known from the start`,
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
						const actual = yield* fundByMonth(t);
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
						return yield* fundByMonth(oracle);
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
