// The roster's two sheets through their file syncs, as the board's toolbar starts them: the plan and the work entries
// each write only their own fields through `roster_entry.import`, a refusal names its row in the catalogue's words and
// writes nothing, and a sheet written out reads back as no change.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Caller, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { rosterSheets } from '../../src/data/model/roster_entry/service/roster_workbook.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	EMPLOYMENT,
	ENTITY,
	WORK,
	lawWith,
	pack,
	storedQuery,
	uuid,
	withLead,
	workspace
} from '../kit.ts';
import { exported, imported, workbookOf, type Sheet } from './sheets.ts';

const NIGHT = uuid(70);
const KEPT = uuid(71);
const LEADER = uuid(41);
const span = (start: string, end: string) => ({ start, end });
/** A worker W1 on the day shift, a night shift to plan, a team leader, and one stored day with seconds on its clocks. */
const seed = (() => {
	const base = withLead(
		lawWith(pack('ZZ', 'Asia/Kuala_Lumpur', {}, {}, [], []), {
			registered_rule: {
				ROSTER_DAILY_TOTAL: {
					target_collection: 'roster_entry',
					events: ['create', 'update'],
					order: 1,
					description: 'Require consent beyond four hours of planned overtime.',
					lookup: { max_minutes: 240 },
					validate: `return interval_minutes(get(ctx.entry, 'planned_overtime_intervals', [])) <= ctx.lookup.max_minutes ||
 (get(ctx.entry, 'consent.overtime', false) && get(ctx.entry, 'consent.reference', '') !== '');`
				}
			}
		})
	);
	return {
		...base,
		// a team leader of the company, whose schedules the Lead's team decides
		sys_user: [
			...(base.sys_user ?? []),
			{
				id: LEADER,
				name: 'Crew lead',
				email: 'crew@example.test',
				kind: 'staff',
				team: 'team_leader'
			}
		],
		employee_profile: [
			...(base.employee_profile ?? []),
			{ id: uuid(4100), user_id: LEADER, name: 'Crew lead' }
		],
		employment: [
			...(base.employment ?? []),
			{
				id: uuid(4101),
				employee_id: uuid(4100),
				entity_id: ENTITY,
				employee_number: 'TL1',
				effective_range: { from: '2025-01-01', to: null }
			}
		],
		shift_definition: [
			...(base.shift_definition ?? []),
			{
				id: NIGHT,
				entity_id: ENTITY,
				code: 'NIGHT',
				name: 'NIGHT',
				effective_range: { from: '2025-01-01', to: null },
				variant: {
					day_type: 'WORK',
					start_time: '20:30',
					end_time: '06:30',
					ends_next_day: true,
					breaks: []
				}
			}
		],
		roster_entry: [
			{
				id: KEPT,
				employment_id: EMPLOYMENT,
				work_date: '2026-04-02',
				shift_definition_id: WORK,
				planned_overtime_intervals: [span('2026-04-02T22:30:00.000Z', '2026-04-03T00:30:00.000Z')],
				actual_worked_intervals: [span('2026-04-02T12:21:37.000Z', '2026-04-03T01:11:00.000Z')],
				consent: { night_work: false, overtime: true, reference: 'form-9' },
				findings: []
			}
		]
	};
})();

const period = (month: string) => ({
	entity_id: ENTITY,
	from: PlainDate.unsafe(`${month}-01`),
	to: PlainDate.unsafe(`${month}-28`)
});
const plan = (t: Kit, sheet: Sheet, who?: Caller, schedule = false) =>
	imported(t, 'roster_entry.$import.plan', sheet, who, (caller, file) =>
		caller.sync_control('roster_entry', 'plan', {
			mode: 'import',
			file,
			context: { ...period('2026-03'), schedule }
		})
	);
const work = (t: Kit, sheet: Sheet | Uint8Array) =>
	imported(t, 'roster_entry.$import.work_entries', sheet, undefined, (caller, file) =>
		caller.sync_control('roster_entry', 'work_entries', {
			mode: 'import',
			file,
			context: period('2026-03')
		})
	);
const PLAN = ['employee_number', 'work_date', 'shift_code', 'planned_ot_start', 'planned_ot_end'];
const WORKED = ['employee_number', 'work_date', 'clock_in', 'clock_out'];
/** W1's stored day, by its date. */
const day = (t: Kit, date: string) =>
	storedQuery(t, {
		roster_entry: {
			where: {
				employment_id: { eq: idOf('employment', EMPLOYMENT) },
				work_date: { eq: PlainDate.unsafe(date) }
			},
			limit: 1
		}
	}).pipe(Effect.map(({ roster_entry }) => roster_entry.rows[0]));

it.layer(workspace({ seed, now: '2026-03-20T02:00:00.000Z' }), { excludeTestServices: true })(
	'the roster sheets',
	(it) => {
		it.effect('a plan sheet and a work entries sheet each write only their own fields', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const planned = yield* plan(t, [
					PLAN,
					['W1', '2026-03-02', 'DAY', '17:00', '19:00'],
					['W1', '2026-03-03', 'DAY', null, null]
				]);
				assert.deepEqual([planned.applied, planned.created], [true, 2]);
				const clocked = yield* work(t, [
					WORKED,
					['W1', '2026-03-02', '08:00', '19:05'],
					// a row with no clock changes nothing
					['W1', '2026-03-03', null, null]
				]);
				assert.deepEqual([clocked.created, clocked.updated], [0, 1]);
				const first = yield* day(t, '2026-03-02');
				assert.equal(first?.shift_definition_id, WORK);
				assert.deepEqual(first?.planned_overtime_intervals, [
					span('2026-03-02T09:00:00.000Z', '2026-03-02T11:00:00.000Z')
				]);
				assert.deepEqual(first?.actual_worked_intervals, [
					span('2026-03-02T00:00:00.000Z', '2026-03-02T11:05:00.000Z')
				]);
				assert.equal((yield* day(t, '2026-03-03'))?.actual_worked_intervals, null);
				// the plan again, with another shift: the day's clocks stay
				yield* plan(t, [PLAN, ['W1', '2026-03-02', 'NIGHT', '17:00', '19:00']]);
				const again = yield* day(t, '2026-03-02');
				assert.equal(again?.shift_definition_id, NIGHT);
				assert.equal(again?.actual_worked_intervals?.length, 1);
				// a day no sheet names is as it was
				assert.equal((yield* day(t, '2026-04-02'))?.revision, 1);
			})
		);

		it.effect('reads local clocks in the company zone and rolls an overnight interval', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* work(t, [
					WORKED,
					['W1', '2026-03-05', '22:00', '06:00'],
					['W1', '2026-03-06', '2026-03-06T22:00:00+08:00', '2026-03-07T06:00:00+08:00'],
					// an Excel time cell is a fraction of a day
					['W1', '2026-03-09', 8 / 24, 17 / 24]
				]);
				const stored = (date: string) =>
					day(t, date).pipe(Effect.map((entry) => entry?.actual_worked_intervals?.[0]));
				assert.deepEqual(
					yield* stored('2026-03-05'),
					span('2026-03-05T14:00:00.000Z', '2026-03-05T22:00:00.000Z')
				);
				assert.deepEqual(
					yield* stored('2026-03-06'),
					span('2026-03-06T14:00:00.000Z', '2026-03-06T22:00:00.000Z')
				);
				assert.deepEqual(
					yield* stored('2026-03-09'),
					span('2026-03-09T00:00:00.000Z', '2026-03-09T09:00:00.000Z')
				);
			})
		);

		it.effect('a bare overtime time falls on the side of a night shift it is nearer', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* plan(t, [
					PLAN,
					// the morning after the shift ends
					['W1', '2026-03-10', 'NIGHT', '06:30', '08:30'],
					// the evening before it starts
					['W1', '2026-03-11', 'NIGHT', '18:30', '20:30'],
					// a dated cell needs no working out
					['W1', '2026-03-12', 'NIGHT', '2026-03-13 06:30', '2026-03-13 08:30']
				]);
				const overtime = (date: string) =>
					day(t, date).pipe(Effect.map((entry) => entry?.planned_overtime_intervals?.[0]));
				assert.deepEqual(
					yield* overtime('2026-03-10'),
					span('2026-03-10T22:30:00.000Z', '2026-03-11T00:30:00.000Z')
				);
				assert.deepEqual(
					yield* overtime('2026-03-11'),
					span('2026-03-11T10:30:00.000Z', '2026-03-11T12:30:00.000Z')
				);
				assert.deepEqual(
					yield* overtime('2026-03-12'),
					span('2026-03-12T22:30:00.000Z', '2026-03-13T00:30:00.000Z')
				);
			})
		);

		it.effect(
			"marks planned overtime as time off and carries the day's consent; a blank leaves both",
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const header = [
						...PLAN,
						'ot_as_time_off',
						'consent_night_work',
						'consent_overtime',
						'consent_reference'
					];
					// five hours of overtime: the fixture's rule warns of the day unless its consent is on record
					const row = (...marks: Sheet[number]) => [
						'W1',
						'2026-03-16',
						'DAY',
						'16:00',
						'21:00',
						...marks
					];
					yield* plan(t, [header, row('yes', 'yes', 'true', 'form-1')]);
					const marked = yield* day(t, '2026-03-16');
					assert.equal(marked?.overtime_as_time_off, true);
					assert.deepEqual(marked?.consent, {
						night_work: true,
						overtime: true,
						reference: 'form-1'
					});
					assert.deepEqual(marked?.findings, []);
					// blanks state nothing: the day is not written again
					const blank = yield* plan(t, [header, row(null, null, null, null)]);
					assert.deepEqual([blank.created, blank.updated], [0, 0]);
					yield* plan(t, [header, row('no', null, null, null)]);
					const cleared = yield* day(t, '2026-03-16');
					assert.equal(cleared?.overtime_as_time_off, false);
					assert.equal(cleared?.consent?.reference, 'form-1');
					// a day outside the rule with no ground is written with its warning
					yield* plan(t, [PLAN, ['W1', '2026-03-17', 'DAY', '16:00', '21:00']]);
					assert.match(
						JSON.stringify((yield* day(t, '2026-03-17'))?.findings),
						/ROSTER_DAILY_TOTAL/
					);
				})
		);

		it.effect('refuses the whole sheet for one bad row, naming the row and the reason', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const good = ['W1', '2026-03-23', 'DAY', null, null];
				const refusal = (sheet: Sheet) => plan(t, sheet).pipe(Effect.map((end) => end.refused));
				assert.equal(
					yield* refusal([PLAN, good, ['W1', '2026-03-24', 'EVENING', null, null]]),
					'Row 3: EVENING is not a shift code in effect on 2026-03-24.'
				);
				assert.equal(yield* refusal([PLAN, good, good]), 'Row 3 repeats row 2.');
				assert.equal(
					yield* refusal([PLAN, good, ['W9', '2026-03-24', 'DAY', null, null]]),
					'Row 3: no employee of this company has the number W9.'
				);
				assert.equal(
					yield* refusal([PLAN, good, ['W1', '2024-12-31', 'DAY', null, null]]),
					'Row 3: W1 is not employed on 2024-12-31.'
				);
				assert.equal(
					yield* refusal([PLAN, good, ['W1', '2026-03-24', 'DAY', '17:00', null]]),
					'Row 3: a start time needs its end time, and an end its start.'
				);
				assert.equal(
					yield* refusal([PLAN, good, ['W1', '2026-03-24', 'DAY', '5pm', '19:00']]),
					'Row 3: "5pm" is not a time (HH:MM) or a date and time (YYYY-MM-DD HH:MM).'
				);
				assert.equal(
					yield* refusal([PLAN, good, ['W1', '2026-03-24', 'DAY', '17:00', '17:00']]),
					'Row 3: the end time is not after the start.'
				);
				assert.equal(
					yield* refusal([
						[...PLAN, 'consent_night_work', 'consent_reference'],
						[...good, 'yes', null]
					]),
					'Row 2: enter the signed consent reference.'
				);
				// an overnight clock that runs into the next day's
				const overlap = yield* work(t, [
					WORKED,
					['W1', '2026-03-23', '22:00', '06:00'],
					['W1', '2026-03-24', '05:00', '14:00']
				]);
				assert.equal(overlap.refused, 'Row 3: the clock in is before the clock out of 2026-03-23.');
				assert.equal(yield* day(t, '2026-03-23'), undefined);
				// a cell that is not its column's kind is the host's to refuse, at its row and column
				const undated = yield* plan(t, [PLAN, ['W1', '23 March', 'DAY', null, null]]);
				assert.deepEqual(undated.findings, ['2 Date: expected a date (YYYY-MM-DD)']);
			})
		);

		it.effect(
			'the period it writes out reads back as no change, seconds, overtime and consent kept',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const april = period('2026-04');
					const planSheet = yield* exported(t, (caller) =>
						caller.sync_control('roster_entry', 'plan', {
							mode: 'export',
							to: 'csv',
							context: april
						})
					);
					assert.deepEqual(
						planSheet.split('\n')[0],
						'Employee number,Date,Shift,Planned OT start,Planned OT end,OT as time off,Consent to night work,Consent to overtime,Consent reference'
					);
					assert.deepEqual(planSheet.split('\n')[1]?.split(','), [
						'W1',
						'2026-04-02',
						'DAY',
						'2026-04-03 06:30',
						'2026-04-03 08:30',
						'',
						'false',
						'true',
						'form-9'
					]);
					const workSheet = yield* exported(t, (caller) =>
						caller.sync_control('roster_entry', 'work_entries', {
							mode: 'export',
							to: 'csv',
							context: april
						})
					);
					assert.deepEqual(workSheet.split('\n')[1]?.split(','), [
						'W1',
						'2026-04-02',
						'20:21',
						'2026-04-03 09:11'
					]);
					const cells = (text: string) => text.split('\n').map((line) => line.split(','));
					const replanned = yield* plan(t, cells(planSheet));
					const reclocked = yield* work(t, cells(workSheet));
					assert.deepEqual(
						[replanned.created, replanned.updated, reclocked.created, reclocked.updated],
						[0, 0, 0, 0]
					);
					// the workbook the board downloads names its columns as each import reads them
					const downloaded = rosterSheets(
						[
							{
								number: 'W1',
								name: 'Worker',
								date: '2026-04-02',
								shift: 'DAY',
								planned: span('2026-04-02T22:30:00.000Z', '2026-04-03T00:30:00.000Z'),
								time_off: false,
								worked: span('2026-04-02T12:21:37.000Z', '2026-04-03T01:11:00.000Z')
							}
						],
						'Asia/Kuala_Lumpur'
					);
					const refilled = [
						yield* plan(t, downloaded.get('Plan') ?? []),
						yield* work(t, downloaded.get('Work entries') ?? [])
					];
					assert.deepEqual(
						refilled.map((end) => [end.applied, end.created, end.updated]),
						[
							[true, 0, 0],
							[true, 0, 0]
						]
					);
					assert.equal((yield* day(t, '2026-04-02'))?.revision, 1);
				})
		);

		it.effect(
			'an Excel date-time cell is read as the time it shows; a bare number is no time',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					// a time clock's export: the day a date cell, each clock a date-time cell
					const clocked = yield* workbookOf([
						WORKED,
						[
							'W1',
							new Date('2026-03-26T00:00:00Z'),
							new Date('2026-03-26T22:00:00Z'),
							new Date('2026-03-27T06:00:00Z')
						]
					]);
					assert.equal((yield* work(t, clocked)).created, 1);
					assert.deepEqual((yield* day(t, '2026-03-26'))?.actual_worked_intervals, [
						span('2026-03-26T14:00:00.000Z', '2026-03-26T22:00:00.000Z')
					]);
					assert.equal(
						(yield* work(t, [WORKED, ['W1', '2026-03-27', 8, 17]])).refused,
						'Row 2: "8" is not a time (HH:MM) or a date and time (YYYY-MM-DD HH:MM).'
					);
				})
		);

		it.effect('a shift code typed loosely still finds its shift', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* plan(t, [PLAN, ['W1', '2026-03-25', 'night', null, null]]);
				assert.equal((yield* day(t, '2026-03-25'))?.shift_definition_id, NIGHT);
			})
		);

		it.effect("a team leader's plan goes for approval, read as a team leader may", () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const leader = yield* t.as(
					t.member(['employee', 'team_leader'], { id: LEADER, teams: ['team_leader'] })
				);
				const held = yield* plan(t, [PLAN, ['W1', '2026-03-30', 'DAY', null, null]], leader, true);
				assert.equal(held.pending, true);
				assert.equal((yield* day(t, '2026-03-30'))?.$approval?.status, 'Pending');
			})
		);
	}
);
