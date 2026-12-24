// Who may write where: a row moved to another company is that company's too, the kiosk writes no roster entry itself
// (its punch is the server's call), and a loan is made only by HR. Synthetic: one `ZZ` company and a sister; no figure
// is under test.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import {
	EMPLOYMENT,
	ENTITY,
	WORK,
	current,
	pack,
	packTerms,
	refusal,
	uuid,
	withSecond,
	withSister,
	workspace
} from '../kit.ts';

const NOW = '2026-08-20T02:00:00.000Z';
const SISTER = idOf('entity', uuid(900));
const HOLIDAY = idOf('holiday', uuid(20));
const STINT = idOf('employment', EMPLOYMENT);
const base = withSister(
	pack(
		'ZZ',
		'Asia/Kuala_Lumpur',
		packTerms(3120),
		{},
		[],
		[{ date: '2026-12-25', kind: 'PUBLIC_HOLIDAY' }]
	)
);
describe('a row moved to another company', () => {
	// the second person works for the sister company, and is the pack company's HR controller: they read the sister
	// company only with the optional request permission. Ordinary employees cannot even link it.
	const second = withSecond(base);
	const seed = {
		...second,
		employment: (second.employment ?? []).map((row) =>
			row.id === uuid(906) ? { ...row, entity_id: SISTER } : row
		),
		entity_hr_controller: [{ id: uuid(71), entity_id: ENTITY, user_id: uuid(903) }]
	};

	it.live('is refused to an HR controller who does not hold that company', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const hr = yield* t.as(
				t.member(['employee', 'entity_hr_controller'], {
					id: uuid(903),
					teams: ['entity_hr_controller']
				})
			);
			const target = yield* current(t, 'holiday', HOLIDAY);
			const moved = yield* refusal(
				hr.act({ 'holiday.update': [{ target, set: { entity_id: SISTER } }] })
			);
			assert.equal(moved.code, 'not_found');
			const linked = yield* t.as(
				t.member(['employee', 'requester', 'entity_hr_controller'], {
					id: uuid(903),
					teams: ['entity_hr_controller']
				})
			);
			const outside = yield* refusal(
				linked.act({ 'holiday.update': [{ target, set: { entity_id: SISTER } }] })
			);
			assert.equal(outside.key, 'errors.entity_not_assigned');
			// a change that keeps the row in the company it holds still passes
			const renamed = yield* hr.act({
				'holiday.update': [{ target, set: { name: 'Christmas Day' } }]
			});
			assert.equal(renamed.kind, 'committed');
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

describe('a kiosk', () => {
	const ROSTERED = idOf('roster_entry', uuid(100));
	it.live('writes no roster entry itself, whatever the company: a new day or a clock on one', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const kiosk = yield* t.as(t.member(['kiosk']));
			const actual_worked_intervals = [{ start: Instant.make('2026-08-20T00:00:00.000Z') }];
			// the pack's own company is an ordinary one and the stint is in force today: the kiosk reads neither a stint
			// nor a roster day, so it can name none
			const made = yield* refusal(
				kiosk.act({
					'roster_entry.create': [
						{
							employment_id: STINT,
							work_date: PlainDate.make('2026-08-20'),
							shift_definition_id: idOf('shift_definition', WORK),
							actual_worked_intervals
						}
					]
				})
			);
			assert.equal(made.code, 'not_found');
			const clocked = yield* refusal(
				kiosk.act({
					'roster_entry.update': [
						{
							target: yield* current(t, 'roster_entry', ROSTERED),
							set: { actual_worked_intervals }
						}
					]
				})
			);
			assert.equal(clocked.code, 'not_found');
			// and its policy holds no write on any model: a punch is the call's, under the call's own policy
			assert.deepEqual(
				Object.values(t.manifest.policies['kiosk']?.grants ?? {}).flatMap((grant) =>
					Object.keys(grant).filter((held) => held !== 'outputs')
				),
				[]
			);
		}).pipe(
			Effect.provide(
				workspace({
					seed: {
						...base,
						roster_entry: [
							{ id: ROSTERED, employment_id: EMPLOYMENT, work_date: '2026-08-19', findings: [] }
						]
					},
					now: NOW
				})
			)
		)
	);
});

describe('a loan', () => {
	const loan = {
		entity_id: ENTITY,
		employment_id: STINT,
		catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
		quantity: '1000',
		repayment_period: { from: PlainDate.make('2026-09-01'), to: PlainDate.make('2026-11-30') }
	};

	it.live('is made by HR controllers and the HR manager, and by no other role', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// the worker's own login, under each role: only roster roles and L1 can reference the stint, and none may lend on it
			for (const policies of [
				['senior_management'],
				['employee', 'manager'],
				['employee', 'supervisor'],
				['employee', 'team_leader'],
				['employee']
			])
				assert.equal(
					(yield* refusal(
						(yield* t.as(t.member(policies, { id: uuid(3) }))).act({
							'loan_catalog_entry.create': [loan]
						})
					)).code,
					policies.some((role) => ['manager', 'supervisor', 'team_leader'].includes(role))
						? 'forbidden'
						: 'not_found',
					policies.join(', ')
				);
			for (const policies of [['hr_controller'], ['hr_manager']]) {
				const made = yield* (yield* t.as(t.member(policies))).act({
					'loan_catalog_entry.create': [loan]
				});
				assert.equal(made.kind, 'committed', policies.join(', '));
			}
		}).pipe(Effect.provide(workspace({ seed: base, now: NOW })))
	);
});
