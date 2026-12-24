// A transfer is one write (transfer-semantics.md §3.2, §5): the old stint's last day with how it ended, and the next
// stint, as the Transfer sheet sends them, and every loan and instalment the old stint's own write takes along as that
// ending says (`loansOnLastDay`), commit together or not at all. The sheet sends nothing of a loan but HR's choice across
// laws. Synthetic: the neutral test law, and a copy of it under a second code for a move across jurisdictions; no amount
// of a real law is under test.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import type { Id } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import type { JsonObject } from '../../src/lib/foundation.ts';
import { buildLoanSchedule } from '../../src/data/model/entry/loan_catalog_entry/service/loan_schedule.ts';
import { idOf } from '../../src/lib/reads.ts';
import { pay } from '../pay_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	PAY_GROUP,
	agreedTerms,
	current,
	decimalNumber,
	keyOf,
	lawWith,
	nearestCent,
	pack,
	packTerms,
	refusal,
	ruleFixture,
	stintOf,
	storedQuery,
	uuid,
	withSister,
	workspace
} from '../kit.ts';

const NOW = '2026-08-20T02:00:00.000Z';
const FIRST = idOf('employment', EMPLOYMENT);
const PERSON = idOf('employee_profile', uuid(4));
const SISTER = idOf('entity', uuid(900));
const SISTER_GROUP = idOf('pay_group', uuid(908));
const LAST = '2026-08-31';
const NEXT = '2026-09-01';
const PERIOD = { from: '2026-09-01', to: '2026-12-31' };
const ADVANCE = idOf('loan_catalog_entry', uuid(300));
const MADE = idOf('employment', uuid(77));

const base = pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(3120, 'MANUAL_LABOUR'), {}, [], []);
type Seed = typeof base;
/** A loan of 1,200 on the pack's stint, on a monthly schedule over a period no run has taken. */
const lent = (seed: Seed, period = PERIOD): Seed => ({
	...seed,
	loan_catalog_entry: [
		{
			id: ADVANCE,
			entity_id: ENTITY,
			employment_id: EMPLOYMENT,
			catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
			quantity: 1200,
			repayment_period: period
		}
	],
	loan_catalog_entry_repayment: buildLoanSchedule({
		principal: 1200,
		...period,
		repayments: []
	}).create.map((row, index) => ({
		id: uuid(310 + index),
		entity_id: ENTITY,
		employment_id: EMPLOYMENT,
		loan_id: ADVANCE,
		amount: row.amount,
		paid_on: row.paid_on
	}))
});

/** The sister company under a second law (`ZY`): the fixture's law under another code, or these rows of it changed. */
const across = (seed: Seed, patch: JsonObject = {}): Seed => {
	const sister = withSister(seed);
	const law = lawWith(ruleFixture('ZZ'), patch);
	return {
		...sister,
		entity: (sister.entity ?? []).map((row) =>
			row.id === SISTER ? { ...row, settings_code: 'ZY' } : row
		),
		jurisdiction: [
			...(sister.jurisdiction ?? []),
			...law.jurisdiction.map((row, index) => ({
				...row,
				id: uuid(700 + index),
				code: 'ZY',
				name: 'Second test law'
			}))
		],
		jurisdiction_change: [
			...(sister.jurisdiction_change ?? []),
			...law.jurisdiction_change.map((row, index) => ({
				...row,
				id: uuid(710 + index),
				jurisdiction_code: 'ZY'
			}))
		]
	};
};

type Acts = Record<string, JsonObject[]>;
/** How the Transfer sheet ends the old stint: transferred under the same law, an exit under another. */
const TRANSFERRED = { kind: 'transfer', to: MADE };
/** A move under another law, the loans opened again there (`loans_to`) unless HR has final pay settle them. */
const MOVED = { kind: 'exit', ground: 'MUTUAL', encash_leave: true, reason: 'Transfer' };
/**
 * What the Transfer sheet sends: the old stint, as read now, ended the day before the next starts under the sister
 * company on its first terms and parameters.
 */
const planned = (t: Kit, ending: JsonObject = TRANSFERRED, group: Id<'pay_group'> = SISTER_GROUP) =>
	Effect.map(stintOf(t), (stint): Acts => ({
		// the next stint first: the old one names it
		'employment.create': [
			{
				id: MADE,
				employee_id: PERSON,
				entity_id: SISTER,
				effective_range: { from: NEXT, to: null },
				terms: [
					{
						effective_from: NEXT,
						engagement: 'EMPLOYEE',
						pay_group_id: group,
						...agreedTerms(3120, 'MANUAL_LABOUR')
					}
				],
				parameters: [
					{
						effective_from: NEXT,
						parameters: { residency_status: 'CITIZEN', marital_status: 'SINGLE' }
					}
				]
			}
		],
		'employment.update': [
			{
				target: { id: stint.id, revision: stint.revision },
				set: { effective_range: { from: stint.effective_range.from, to: LAST }, ending }
			}
		]
	}));
const send = (t: Kit, acts: Acts, key: string) =>
	Effect.flatMap(t.as(t.admin), (admin) => admin.act(acts, { key }));

const byId = <R extends { readonly id: string }>(rows: readonly R[]) =>
	rows.toSorted((left, right) => left.id.localeCompare(right.id));
/** The stints, loans and instalments as stored, each as the fields a transfer may move. */
const stored = (t: Kit) =>
	storedQuery(t, {
		employment: { fields: ['id', 'entity_id', 'effective_range', 'ending'], limit: 10 },
		loan_catalog_entry: {
			fields: ['id', 'entity_id', 'employment_id', 'catalog_code', 'quantity', 'repayment_period'],
			limit: 100
		},
		loan_catalog_entry_repayment: {
			fields: ['id', 'entity_id', 'employment_id', 'loan_id', 'amount', 'paid_on', 'kind'],
			limit: 100
		}
	}).pipe(
		Effect.map((found) => ({
			stints: byId(
				found.employment.rows.map((row) => ({
					id: row.id,
					entity_id: row.entity_id,
					from: row.effective_range.from,
					to: row.effective_range.to,
					ending: row.ending ?? null
				}))
			),
			loans: byId(
				found.loan_catalog_entry.rows.map((row) => ({
					id: row.id,
					entity_id: row.entity_id,
					employment_id: row.employment_id,
					catalog_code: row.catalog_code,
					quantity: decimalNumber(row.quantity),
					from: row.repayment_period.from,
					to: row.repayment_period.to
				}))
			),
			instalments: byId(
				found.loan_catalog_entry_repayment.rows.map((row) => ({
					id: row.id,
					entity_id: row.entity_id,
					employment_id: row.employment_id,
					loan_id: row.loan_id,
					amount: decimalNumber(row.amount),
					paid_on: row.paid_on,
					kind: row.kind
				}))
			)
		}))
	);
type Stored = Effect.Success<ReturnType<typeof stored>>;
/** After a transfer that did not commit: the person's one stint still open, none beside it, and no loan moved. */
const untouched = (t: Kit, before: Stored) =>
	Effect.gen(function* () {
		const after = yield* stored(t);
		assert.deepEqual(
			after.stints.map((row) => [row.id, row.to, row.ending]),
			[[FIRST, null, null]]
		);
		assert.deepEqual(after.loans, before.loans);
		assert.deepEqual(after.instalments, before.instalments);
	});
/** The stint the transfer started. */
const nextOf = (after: Stored) => {
	const made = after.stints.find((row) => row.id !== FIRST);
	assert.ok(made !== undefined, 'No next stint');
	return made;
};

describe('a transfer under the same law', () => {
	const seed = withSister(lent(base));
	const quiet = withSister(base);

	it.live(
		'ends the old stint, starts the next and moves each loan with its open schedule, in one write',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const before = yield* stored(t);
				assert.equal((yield* send(t, yield* planned(t), crypto.randomUUID())).kind, 'committed');
				const after = yield* stored(t);
				const made = nextOf(after);
				assert.equal(after.stints.length, 2);
				const left = after.stints.find((row) => row.id === FIRST);
				assert.deepEqual([left?.to, left?.ending], [LAST, TRANSFERRED]);
				assert.deepEqual([made.entity_id, made.from, made.to], [SISTER, NEXT, null]);
				// the loan and every instalment stand under the next stint and its company, otherwise as they were
				const under = { entity_id: SISTER, employment_id: made.id };
				assert.deepEqual(
					after.loans,
					before.loans.map((row) => ({ ...row, ...under }))
				);
				assert.deepEqual(
					after.instalments,
					before.instalments.map((row) => ({ ...row, ...under }))
				);
				assert.deepEqual((yield* t.run_due()).failed, []);
				// what follows the write leaves them there
				assert.deepEqual(yield* stored(t), after);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('leaves with the stint that paid them the instalments closed months took', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-08');
			assert.equal((yield* send(t, yield* planned(t), crypto.randomUUID())).kind, 'committed');
			const after = yield* stored(t);
			const made = nextOf(after);
			assert.deepEqual(
				after.loans.map((row) => row.employment_id),
				[made.id]
			);
			assert.deepEqual(
				after.instalments.map((row) => [row.paid_on, row.employment_id, row.entity_id]).toSorted(),
				[
					['2026-08-01', FIRST, ENTITY],
					['2026-09-01', made.id, SISTER],
					['2026-10-01', made.id, SISTER],
					['2026-11-01', made.id, SISTER]
				]
			);
		}).pipe(
			Effect.provide(
				workspace({
					seed: withSister(lent(base, { from: '2026-08-01', to: '2026-11-30' })),
					now: NOW
				})
			)
		)
	);

	it.live('with no loan, is the two stints alone', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			assert.equal((yield* send(t, yield* planned(t), crypto.randomUUID())).kind, 'committed');
			const after = yield* stored(t);
			const made = nextOf(after);
			assert.equal(after.stints.find((row) => row.id === FIRST)?.to, LAST);
			assert.deepEqual([made.entity_id, made.from, made.to], [SISTER, NEXT, null]);
			assert.deepEqual(after.loans, []);
		}).pipe(Effect.provide(workspace({ seed: quiet, now: NOW })))
	);

	it.live(
		'sent again under its key, answers from its commit: one next stint, each loan moved once',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const acts = yield* planned(t);
				const key = crypto.randomUUID();
				assert.equal((yield* send(t, acts, key)).kind, 'committed');
				const first = yield* stored(t);
				// an unknown outcome is settled by sending the same write again, never by planning another
				assert.equal((yield* send(t, acts, key)).kind, 'committed');
				assert.deepEqual(yield* stored(t), first);
				assert.equal(first.stints.length, 2);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'takes the instalments as they stand when it is written, whatever the sheet had read of them',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const acts = yield* planned(t);
				const [instalment] = (yield* stored(t)).instalments;
				assert.ok(instalment !== undefined);
				yield* (yield* t.as(t.admin)).act({
					'loan_catalog_entry_repayment.update': [
						{
							target: yield* current(t, 'loan_catalog_entry_repayment', instalment.id),
							set: { payment_reference: 'Agreed by phone' }
						}
					]
				});
				assert.equal((yield* send(t, acts, crypto.randomUUID())).kind, 'committed');
				const after = yield* stored(t);
				assert.ok(after.instalments.every((row) => row.employment_id === nextOf(after).id));
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

describe('a transfer across jurisdictions', () => {
	const seed = across(lent(base));
	/** The loan's instalments as stored: where each stands, what it takes and when. */
	const instalments = (after: Stored) =>
		after.instalments
			.map((row) => [row.employment_id, row.entity_id, row.amount, row.paid_on, row.kind])
			.toSorted((left, right) => String(left[3]).localeCompare(String(right[3])));

	it.live(
		'is an exit under the old law; where HR has final pay settle the loan, it stays with the old employer, settled whole on its last day',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const before = yield* stored(t);
				assert.equal(
					(yield* send(t, yield* planned(t, MOVED), crypto.randomUUID())).kind,
					'committed'
				);
				const after = yield* stored(t);
				const made = nextOf(after);
				assert.deepEqual([made.entity_id, made.from], [SISTER, NEXT]);
				const left = after.stints.find((row) => row.id === FIRST);
				assert.deepEqual([left?.to, left?.ending], [LAST, MOVED]);
				// of its instalments only the settlement is left, and nothing is opened under the next stint
				assert.deepEqual(after.loans, before.loans);
				assert.deepEqual(instalments(after), [[FIRST, ENTITY, 1200, LAST, 'FINAL_SETTLEMENT']]);
				assert.deepEqual((yield* t.run_due()).failed, []);
				assert.deepEqual(yield* stored(t), after);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'where HR has the loan go on, it is opened again under the next stint: what is owed spread anew from its first day, what closed months took left where it was paid',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-08');
				assert.equal(
					(yield* send(t, yield* planned(t, { ...MOVED, loans_to: MADE }), crypto.randomUUID()))
						.kind,
					'committed'
				);
				const after = yield* stored(t);
				assert.deepEqual(
					after.loans.map((row) => [
						row.employment_id,
						row.entity_id,
						row.quantity,
						row.from,
						row.to
					]),
					[[MADE, SISTER, 1200, '2026-08-01', '2026-11-30']]
				);
				// August's 300 was taken by the old employer; the 900 owed is spread over the months left of the period
				assert.deepEqual(instalments(after), [
					[FIRST, ENTITY, 300, '2026-08-01', 'INSTALMENT'],
					[MADE, SISTER, 300, '2026-09-01', 'INSTALMENT'],
					[MADE, SISTER, 300, '2026-10-01', 'INSTALMENT'],
					[MADE, SISTER, 300, '2026-11-01', 'INSTALMENT']
				]);
				assert.deepEqual((yield* t.run_due()).failed, []);
				assert.deepEqual(yield* stored(t), after);
			}).pipe(
				Effect.provide(
					workspace({
						seed: across(lent(base, { from: '2026-08-01', to: '2026-11-30' })),
						now: NOW
					})
				)
			)
	);

	it.live(
		'a loan whose period has run out by then is opened again over the year from the next stint’s first day',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				assert.equal(
					(yield* send(t, yield* planned(t, { ...MOVED, loans_to: MADE }), crypto.randomUUID()))
						.kind,
					'committed'
				);
				const after = yield* stored(t);
				assert.deepEqual(
					after.loans.map((row) => [row.employment_id, row.from, row.to]),
					[[MADE, '2026-06-01', '2027-09-01']]
				);
				assert.deepEqual(
					instalments(after).map((row) => row[0]),
					Array.from({ length: 13 }, () => MADE)
				);
				assert.equal(
					nearestCent(after.instalments.reduce((sum, row) => sum + (row.amount ?? 0), 0)),
					1200
				);
			}).pipe(
				Effect.provide(
					workspace({
						seed: across(lent(base, { from: '2026-06-01', to: '2026-08-31' })),
						now: NOW
					})
				)
			)
	);

	it.live('a loan whose code the other law has no row of is settled, whatever HR chose', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			assert.equal(
				(yield* send(t, yield* planned(t, { ...MOVED, loans_to: MADE }), crypto.randomUUID())).kind,
				'committed'
			);
			assert.deepEqual(instalments(yield* stored(t)), [
				[FIRST, ENTITY, 1200, LAST, 'FINAL_SETTLEMENT']
			]);
		}).pipe(
			Effect.provide(
				workspace({
					seed: across(lent(base), { loan_catalog: { LOAN_RECOVERY_FESTIVE_ADVANCE: null } }),
					now: NOW
				})
			)
		)
	);

	it.live('written as a transfer, is refused: a move under another law ends the employment', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const before = yield* stored(t);
			const refused = yield* refusal(send(t, yield* planned(t), crypto.randomUUID()));
			assert.equal(keyOf(refused), 'errors.employment_ending_names_next');
			yield* untouched(t, before);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

describe('a transfer that cannot commit whole', () => {
	const seed = withSister(lent(base));

	it.live(
		'on a stint another write moved since the sheet read it, conflicts and writes nothing',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const acts = yield* planned(t);
				yield* (yield* t.as(t.admin)).act({
					'employment.update': [
						{ target: yield* current(t, 'employment', FIRST), set: { employee_number: 'W9' } }
					]
				});
				const before = yield* stored(t);
				const failed = yield* Effect.flip(send(t, acts, crypto.randomUUID()));
				assert.equal(failed._tag, 'ActConflict');
				yield* untouched(t, before);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('refused in one of its writes, writes none of them: no loan moves', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const before = yield* stored(t);
			// the next stint names the old company's payroll: its terms are refused, and with them the whole move
			const acts = yield* planned(t, TRANSFERRED, idOf('pay_group', PAY_GROUP));
			const refused = yield* refusal(send(t, acts, crypto.randomUUID()));
			assert.equal(keyOf(refused), 'errors.contract_terms_pay_group_other_company');
			yield* untouched(t, before);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});
