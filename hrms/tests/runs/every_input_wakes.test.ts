// Every input of the list (`INPUTS`) wakes the drafts it reaches, on the real workspace: one write to each, and the
// drafts of the company it is about are gone through again for the person it is about, or for everyone where it is about
// a company or its law. An input with no write here does not compile.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import type { Id } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import type { JsonObject } from '../../src/lib/foundation.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import {
	INPUTS,
	INPUT_MODELS,
	type InputModel
} from '../../src/data/model/payroll_run/service/inputs.ts';
import { HARD_LAW } from '../lives/world.ts';
import {
	EMPLOYMENT,
	ENTITY,
	OFF,
	PAY_GROUP,
	WORK,
	lawWith,
	pack,
	packTerms,
	ruleFixture,
	uuid,
	withSecond,
	workspace,
	written
} from '../kit.ts';
import { run, settled } from '../pay_kit.ts';

const WORKER = idOf('employee_profile', uuid(4));
/** A company under another law, and the one person who works there. */
const [ELSEWHERE, OTHER_GROUP, OTHER, OTHER_STINT] = [uuid(900), uuid(908), uuid(904), uuid(906)];
/** The rows there from the start, that a write changes. */
const ROW = {
	leave: uuid(7001),
	slot: uuid(7002),
	claim: uuid(7003),
	bonus: uuid(7004),
	loan: uuid(7005),
	instalment: uuid(7006),
	week: uuid(7007),
	heat: uuid(7008),
	finding: uuid(7009),
	found: uuid(7010),
	task: uuid(7011),
	spouse: uuid(7012)
};
const DAY = '2026-01-13';

const FROM_JANUARY = { employment_id: EMPLOYMENT, effective_from: '2026-01-01' };
const week = (monday: string) => ({
	...Object.fromEntries(
		['TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'].map((day) => [day, OFF])
	),
	MONDAY: monday
});
const base = withSecond(
	pack('ZX', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [{ date: DAY, shift: WORK, hours: 8 }], [])
);
const law = lawWith(ruleFixture('ZX'), { work_event_catalog: HARD_LAW.work_event_catalog });
const other = ruleFixture('ZZ');
const entry = { employment_id: EMPLOYMENT };
const seed = {
	...base,
	jurisdiction: [
		...law.jurisdiction,
		...other.jurisdiction.map((row) => ({ ...row, id: uuid(9400) }))
	],
	jurisdiction_change: [
		...law.jurisdiction_change,
		{
			id: ROW.found,
			jurisdiction_code: 'ZX',
			effective_from: '2026-02-01',
			finding_id: ROW.finding,
			law: { statutory_contribution_catalog: { FUND: { lookup: { rate: 0.09 } } } }
		},
		...other.jurisdiction_change.map((row, n) => ({ ...row, id: uuid(9401 + n) }))
	],
	statutory_finding: [
		{
			id: ROW.finding,
			jurisdiction_code: 'ZX',
			instrument_key: 'act-1',
			title: 'A rate',
			fit: 'VALUE',
			families: ['statutory_contribution_catalog'],
			status: 'PROPOSED',
			source_urls: ['https://law.example.gov/act-1'],
			source_quote: 'The rate is 9%.'
		}
	],
	entity: [
		...(base.entity ?? []),
		{
			id: ELSEWHERE,
			code: 'E2',
			name: 'Elsewhere',
			settings_code: 'ZZ',
			time_zone: 'Asia/Kuala_Lumpur'
		}
	],
	entity_change: [
		...(base.entity_change ?? []),
		{ id: uuid(902), entity_id: ELSEWHERE, effective_from: '2025-01-01' }
	],
	pay_group: (base.pay_group ?? []).flatMap((row) => [
		row,
		{ ...row, id: OTHER_GROUP, entity_id: ELSEWHERE }
	]),
	employment: (base.employment ?? []).map((row) =>
		row.id === OTHER_STINT ? { ...row, entity_id: ELSEWHERE } : row
	),
	contract_terms: (base.contract_terms ?? []).map((row) =>
		row.employment_id === OTHER_STINT ? { ...row, pay_group_id: OTHER_GROUP } : row
	),
	shift_pattern: [
		{
			id: ROW.week,
			entity_id: ENTITY,
			code: 'WEEK',
			name: 'Week',
			effective_range: { from: '2025-01-01', to: null },
			pattern: { days: week(WORK) }
		}
	],
	leave_catalog_entry: [{ id: ROW.leave, ...entry, catalog_code: 'NPL', encashment: false }],
	leave_catalog_entry_day: [
		{ id: ROW.slot, leave_entry_id: ROW.leave, incurred_on: '2026-01-14', part: 'AM' }
	],
	claim_catalog_entry: [
		{
			id: ROW.claim,
			...entry,
			catalog_code: 'MEDICAL_CLAIM',
			quantity: '40',
			incurred_on: DAY
		}
	],
	adhoc_catalog_entry: [
		{
			id: ROW.bonus,
			...entry,
			catalog_code: 'BONUS',
			description: 'Bonus',
			quantity: '100',
			incurred_on: DAY
		}
	],
	loan_catalog_entry: [
		{
			id: ROW.loan,
			...entry,
			catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
			quantity: '100',
			repayment_period: { from: DAY, to: DAY }
		}
	],
	loan_catalog_entry_repayment: [
		{
			id: ROW.instalment,
			...entry,
			loan_id: ROW.loan,
			paid_on: DAY,
			amount: '100'
		}
	],
	obligation: [
		{
			id: ROW.task,
			entity_id: ENTITY,
			kind: 'RECOVERY',
			occurrence_key: `recovery:${EMPLOYMENT}:2025-12`,
			title: 'Recover',
			state: 'OPEN'
		}
	],
	work_event: [
		{
			id: ROW.heat,
			entity_id: ENTITY,
			catalog_code: 'HEAT',
			description: 'Hot',
			from: DAY,
			to: DAY
		}
	],
	dependant: [
		{
			id: ROW.spouse,
			employee_id: WORKER,
			name: 'Spouse',
			relation: 'SPOUSE',
			effective_range: { from: '2025-01-01', to: null }
		}
	]
};

/** One write to each input that changes what is read of it: a row's new values, or a row of its own. */
const WRITES: {
	readonly [M in InputModel]: readonly [name: string, set: JsonObject, id?: string];
} = {
	employee_profile: ['employee_profile.update', { date_of_birth: '1985-01-01' }, WORKER],
	dependant: ['dependant.update', { has_income: true }, ROW.spouse],
	employment: ['employment.update', { service_started_on: '2024-06-01' }, EMPLOYMENT],
	contract_terms: [
		'contract_terms.create',
		{ ...FROM_JANUARY, rate: { amount: 3100, unit: 'MONTHLY' } }
	],
	statutory_parameters: [
		'statutory_parameters.create',
		{ ...FROM_JANUARY, parameters: { marital_status: 'MARRIED' } }
	],
	roster_entry: ['roster_entry.update', { shift_definition_id: OFF }, uuid(100)],
	leave_catalog_entry: ['leave_catalog_entry.update', { catalog_code: 'ANNUAL_LEAVE' }, ROW.leave],
	leave_catalog_entry_day: [
		'leave_catalog_entry.update',
		{ leave_catalog_entry_day: { create: [{ incurred_on: '2026-01-14', part: 'PM' }] } },
		ROW.leave
	],
	claim_catalog_entry: ['claim_catalog_entry.update', { quantity: '55' }, ROW.claim],
	adhoc_catalog_entry: ['adhoc_catalog_entry.update', { quantity: '120' }, ROW.bonus],
	loan_catalog_entry: ['loan_catalog_entry.update', { quantity: '150' }, ROW.loan],
	loan_catalog_entry_repayment: [
		'loan_catalog_entry_repayment.update',
		{ amount: '90' },
		ROW.instalment
	],
	employee_balance: ['employee_balance.update', { kept_from: '2025-12-01' }, uuid(5)],
	ledger_entry: [
		'ledger_entry.create',
		{
			balance_id: uuid(5),
			operation: 'ADD',
			account: 'claim',
			code: 'MEDICAL_CLAIM',
			measure: 'limit',
			amount: '20',
			unit: 'MONEY',
			effective_on: DAY,
			note: 'By hand'
		}
	],
	entity: ['entity.update', { time_zone: 'Asia/Jakarta' }, ENTITY],
	entity_change: ['entity_change.update', { pay_methods: { paid_leave: ['NPL'] } }, uuid(2)],
	pay_group: [
		'pay_group.update',
		{
			payment_schedule: {
				...objectValue(base.pay_group?.[0]?.payment_schedule),
				pay_cutoff_day: 5
			}
		},
		PAY_GROUP
	],
	shift_definition: [
		'shift_definition.update',
		{ variant: { ...objectValue(base.shift_definition?.[0]?.variant), end_time: '17:00' } },
		WORK
	],
	shift_pattern: ['shift_pattern.update', { pattern: { days: week(OFF) } }, ROW.week],
	holiday: [
		'holiday.create',
		{ entity_id: ENTITY, date: DAY, name: 'Day', kind: 'PUBLIC_HOLIDAY', given_to: 'EVERYONE' }
	],
	work_event: ['work_event.update', { to: '2026-01-15' }, ROW.heat],
	jurisdiction: [
		'jurisdiction.update',
		{ tax_year_start_month: 4 },
		String(law.jurisdiction[0]?.id)
	],
	jurisdiction_change: [
		'jurisdiction_change.create',
		{
			jurisdiction_code: 'ZX',
			effective_from: '2026-03-01',
			law: { statutory_contribution_catalog: { FUND: { lookup: { rate: 0.1 } } } }
		}
	],
	statutory_finding: ['statutory_finding.update', { status: 'CONFIRMED' }, ROW.finding],
	payroll_run: ['payroll_run.create', { entity_id: ENTITY, period: '2026-02', kind: 'ON_CYCLE' }],
	obligation: ['obligation.update', { state: 'FULFILLED', fulfilled_on: DAY }, ROW.task]
};

/** Whom a draft has to go through again: nobody, everyone, or these people. */
const woken = (t: Kit, id: Id<'payroll_run'>) =>
	t.stored_query.payroll_run({ name: 'row', where: { id: { eq: id } }, limit: 1 }).pipe(
		Effect.map(({ rows }) => {
			const calculation = rows[0]?.calculation;
			return calculation?.kind === 'working' ? (calculation.people ?? 'everyone') : 'nobody';
		})
	);

const revisionOf = (t: Kit, model: string, id: string) =>
	t.db.value(Schema.Int, { text: `SELECT revision FROM ${model} WHERE id = $1`, params: [id] });

/** The inputs in four parts, each on a workspace of its own: a run is gone through again after every write. */
const SHARE = Math.ceil(INPUT_MODELS.length / 4);
const PARTS = Array.from({ length: 4 }, (_, part) => {
	const models = INPUT_MODELS.slice(part * SHARE, (part + 1) * SHARE);
	return [models.join(', '), models] as const;
});
it.live.each(PARTS)('every input wakes the drafts it reaches, and no other: %s', ([, models]) =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		const own = yield* run(t, '2026-01', PAY_GROUP);
		const elsewhere = yield* run(t, '2026-01', OTHER_GROUP, ELSEWHERE);
		const found: Record<string, unknown> = {};
		for (const model of models) {
			yield* settled(t);
			assert.equal(yield* woken(t, own.id), 'nobody', model);
			const [name, set, id] = WRITES[model];
			const row =
				id === undefined
					? set
					: {
							target: { id, revision: yield* revisionOf(t, name.replace('.update', ''), id) },
							set
						};
			// an adjustment by hand is the HR controller's alone
			const by = model === 'ledger_entry' ? t.member(['hr_controller']) : t.admin;
			yield* written(yield* t.as(by), { [name]: [row] });
			t.clock.advance('10s');
			yield* t.run_due();
			found[model] = [yield* woken(t, own.id), yield* woken(t, elsewhere.id)];
		}
		assert.deepEqual(
			found,
			Object.fromEntries(
				models.map((model) => {
					const input = INPUTS[model];
					return [
						model,
						'moves' in input && WRITES[model][0].endsWith('.update')
							? ['everyone', 'everyone']
							: ['person' in input.reaches ? [WORKER] : 'everyone', 'nobody']
					];
				})
			)
		);
	}).pipe(Effect.provide(workspace({ seed, now: '2026-01-20T02:00:00.000Z' })))
);

it.live(
	'writes made together wake the drafts of each, and a deleted row those of whose it was',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const own = yield* run(t, '2026-01', PAY_GROUP);
			const elsewhere = yield* run(t, '2026-01', OTHER_GROUP, ELSEWHERE);
			const gone = (model: string, id: string) =>
				revisionOf(t, model, id).pipe(Effect.map((revision) => ({ target: { id, revision } })));
			const admin = yield* t.as(t.admin);
			yield* written(admin, {
				// the entry goes with its day: the day held the entry, and the entry the stint
				'leave_catalog_entry.delete': [yield* gone('leave_catalog_entry', ROW.leave)],
				'dependant.delete': [yield* gone('dependant', ROW.spouse)]
			});
			t.clock.advance('10s');
			yield* t.run_due();
			assert.deepEqual(
				[yield* woken(t, own.id), yield* woken(t, elsewhere.id)],
				[[WORKER], 'nobody']
			);
			yield* settled(t);
			// the other person's only terms, and a clock of the first
			yield* written(admin, {
				'contract_terms.delete': [yield* gone('contract_terms', uuid(914))],
				'roster_entry.delete': [yield* gone('roster_entry', uuid(100))]
			});
			t.clock.advance('10s');
			yield* t.run_due();
			for (const draft of [own, elsewhere])
				assert.deepEqual([...(yield* woken(t, draft.id))].toSorted(), [WORKER, OTHER].toSorted());
		}).pipe(Effect.provide(workspace({ seed, now: '2026-01-20T02:00:00.000Z' })))
);
