// The kiosk's one call, `kiosk_punch`: the station says who punched and at which company. The server stamps its own
// clock, finds the work day in the company's zone and the shift the punch opens or closes, and writes the roster day.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace, type Caller, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { idOf } from '../../src/lib/reads.js';
import {
	EMPLOYMENT,
	ENTITY,
	REST,
	WORK,
	pack,
	packTerms,
	refusal,
	stintOver,
	storedQuery,
	uuid,
	workspace
} from '../kit.js';

const PERSON = uuid(4);
const NIGHT = uuid(60);
const WEEK = uuid(61);
const SISTER = idOf('entity', uuid(900));
// the company keeps Kuala Lumpur time, eight hours ahead of the workspace's clock
const kl = (day: string, time: string) => new Date(`${day}T${time}:00+08:00`).toISOString();

// A worker on the day shift (08:00 to 16:00) from Monday to Friday by pattern. The roster names Tuesday the 8th a day
// shift, Wednesday the 9th a rest day, Thursday the 10th a night shift (22:00 to 06:00) and Sunday the 13th a day shift.
// Friday the 11th is a public holiday; Monday the 14th is one only for those off on the Sunday it replaces; Tuesday the
// 15th is a whole day of leave. A sister company is confidential.
const base = pack(
	'ZZ',
	'Asia/Kuala_Lumpur',
	{ ...packTerms(8000), shift_pattern_id: WEEK },
	{},
	[
		{ date: '2026-12-08', shift: WORK, hours: 0 },
		{ date: '2026-12-09', shift: REST, hours: 0 },
		{ date: '2026-12-13', shift: WORK, hours: 0 }
	],
	[{ date: '2026-12-11', kind: 'PUBLIC_HOLIDAY' }]
);
const seed = {
	...base,
	entity: [
		...(base.entity ?? []),
		{ ...base.entity?.[0], id: SISTER, code: 'E2', name: 'Sister', confidential: true }
	],
	shift_definition: [
		...(base.shift_definition ?? []),
		{
			...base.shift_definition?.[0],
			id: NIGHT,
			code: 'NIGHT',
			name: 'Night',
			variant: {
				day_type: 'WORK',
				start_time: '22:00',
				end_time: '06:00',
				ends_next_day: true,
				breaks: []
			}
		}
	],
	shift_pattern: [
		{
			id: WEEK,
			entity_id: ENTITY,
			code: 'WEEK',
			pattern: {
				days: {
					MONDAY: WORK,
					TUESDAY: WORK,
					WEDNESDAY: WORK,
					THURSDAY: WORK,
					FRIDAY: WORK,
					SATURDAY: REST,
					SUNDAY: REST
				}
			}
		}
	],
	roster_entry: [
		...(base.roster_entry ?? []),
		{
			id: uuid(150),
			employment_id: EMPLOYMENT,
			work_date: '2026-12-10',
			shift_definition_id: NIGHT,
			findings: []
		}
	],
	holiday: [
		...(base.holiday ?? []),
		{
			...base.holiday?.[0],
			id: uuid(30),
			date: '2026-12-14',
			name: 'In lieu of Sunday',
			given_to: 'ONLY_IF_OFF_ON_REPLACED_DATE',
			replaces: '2026-12-13'
		}
	],
	leave_catalog_entry: [
		{ id: uuid(300), entity_id: ENTITY, employment_id: EMPLOYMENT, catalog_code: 'ANNUAL' }
	],
	leave_catalog_entry_day: [
		{ id: uuid(310), leave_entry_id: uuid(300), incurred_on: '2026-12-15', part: 'AM' },
		{ id: uuid(311), leave_entry_id: uuid(300), incurred_on: '2026-12-15', part: 'PM' }
	]
};

const Answer = Schema.Record(Schema.String, Schema.Unknown);
/** One punch by the worker at the company's station. */
const punch = (caller: Caller) =>
	caller.run('kiosk_punch', { employee: PERSON, entity: ENTITY }, Answer);
/** The worker's roster days as stored: each day's shift and its clock, an interval as `[start, end]`. */
const roster = (t: Kit) =>
	storedQuery(t, {
		roster_entry: {
			where: { employment_id: { eq: idOf('employment', EMPLOYMENT) } },
			fields: ['work_date', 'shift_definition_id', 'actual_worked_intervals'],
			limit: 100
		}
	}).pipe(
		Effect.map(({ roster_entry }) =>
			Object.fromEntries(
				roster_entry.rows.map((row) => [
					row.work_date,
					{
						shift: row.shift_definition_id,
						clock: (row.actual_worked_intervals ?? []).map(({ start, end }) => [start, end ?? null])
					}
				])
			)
		)
	);
const seeded = {
	'2026-12-08': { shift: WORK, clock: [] },
	'2026-12-09': { shift: REST, clock: [] },
	'2026-12-10': { shift: NIGHT, clock: [] },
	'2026-12-13': { shift: WORK, clock: [] }
};

describe('a kiosk punch', () => {
	it.live('is stamped by the server and placed on the work day its shift began', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const kiosk = yield* t.as(t.member(['kiosk']));
			// who punched and at which company: the call declares no date and no time
			assert.deepEqual(Object.keys(t.manifest.automations['kiosk_punch']?.input ?? {}), [
				'employee',
				'entity'
			]);

			// Tuesday 08:05 in Kuala Lumpur: inside the rostered day shift
			assert.deepEqual(yield* punch(kiosk), {
				outcome: 'clocked_in',
				employee_number: 'W1',
				at: kl('2026-12-08', '08:05'),
				shift: { label: 'DAY (08:00–16:00)', source: 'roster' }
			});
			// a date or a time the station sends is refused, and nothing is written from it
			const call: string = 'kiosk_punch';
			const sent = yield* refusal(
				kiosk.run(
					call,
					{
						employee: PERSON,
						entity: ENTITY,
						work_date: '2020-01-01',
						at: '2020-01-01T00:00:00.000Z'
					},
					Answer
				)
			);
			assert.equal(sent.code, 'invalid_input');
			// the same punch made again within the minute
			t.clock.advance('30s');
			assert.deepEqual(yield* punch(kiosk), {
				outcome: 'too_soon',
				employee_number: 'W1',
				seconds: 30
			});
			// the second punch of the day leaves
			t.clock.set(kl('2026-12-08', '16:02'));
			assert.equal((yield* punch(kiosk))['outcome'], 'clocked_out');

			// Thursday's night shift ends on Friday morning, a public holiday with no roster day of its own
			t.clock.set(kl('2026-12-10', '22:00'));
			assert.equal((yield* punch(kiosk))['outcome'], 'clocked_in');
			t.clock.set(kl('2026-12-11', '06:05'));
			assert.deepEqual(yield* punch(kiosk), {
				outcome: 'clocked_out',
				employee_number: 'W1',
				at: kl('2026-12-11', '06:05'),
				shift: { label: 'Night (22:00–06:00)', source: 'roster' }
			});
			assert.deepEqual(yield* roster(t), {
				...seeded,
				'2026-12-08': {
					shift: WORK,
					clock: [[kl('2026-12-08', '08:05'), kl('2026-12-08', '16:02')]]
				},
				'2026-12-10': {
					shift: NIGHT,
					clock: [[kl('2026-12-10', '22:00'), kl('2026-12-11', '06:05')]]
				}
			});
		}).pipe(Effect.provide(workspace({ seed, now: kl('2026-12-08', '08:05') })))
	);

	it.live('writes nothing for a person the day does not roster', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const kiosk = yield* t.as(t.member(['kiosk']));
			const away = (reason: string, detail: string | null) => ({
				outcome: 'not_rostered',
				employee_number: 'W1',
				reason,
				detail
			});
			// Wednesday: the roster's rest day
			assert.deepEqual(yield* punch(kiosk), away('REST', 'REST'));
			// Friday: a public holiday on a day the roster leaves out
			t.clock.set(kl('2026-12-11', '08:00'));
			assert.deepEqual(yield* punch(kiosk), away('HOLIDAY', 'PUBLIC_HOLIDAY'));
			// Saturday: the pattern's rest day
			t.clock.set(kl('2026-12-12', '08:00'));
			assert.deepEqual(yield* punch(kiosk), away('REST', 'REST'));
			// Tuesday: a whole day of leave
			t.clock.set(kl('2026-12-15', '08:00'));
			assert.deepEqual(yield* punch(kiosk), away('LEAVE', null));
			assert.deepEqual(yield* roster(t), seeded);

			// a kiosk reads no confidential company, so it can name none
			assert.equal(
				(yield* refusal(kiosk.run('kiosk_punch', { employee: PERSON, entity: SISTER }, Answer)))
					.code,
				'not_found'
			);
			// and the call is the kiosk's: the worker's own login may not start it
			const worker = yield* t.as(t.member(['employee'], { id: uuid(3) }));
			assert.equal((yield* refusal(punch(worker))).code, 'forbidden');
		}).pipe(Effect.provide(workspace({ seed, now: kl('2026-12-09', '08:00') })))
	);

	it.live('opens the pattern’s shift on a day the roster leaves out', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const kiosk = yield* t.as(t.member(['kiosk']));
			// Monday is a holiday only for those off on the Sunday it replaces, and the worker was rostered to work it
			assert.deepEqual(yield* punch(kiosk), {
				outcome: 'clocked_in',
				employee_number: 'W1',
				at: kl('2026-12-14', '08:00'),
				shift: { label: 'DAY (08:00–16:00)', source: 'shift_pattern' }
			});
			assert.deepEqual((yield* roster(t))['2026-12-14'], {
				shift: WORK,
				clock: [[kl('2026-12-14', '08:00'), null]]
			});
		}).pipe(Effect.provide(workspace({ seed, now: kl('2026-12-14', '08:00') })))
	);

	it.live('closes a night shift the morning after the person’s last day', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const kiosk = yield* t.as(t.member(['kiosk']));
			assert.equal((yield* punch(kiosk))['outcome'], 'clocked_in');
			// 06:05 the next morning: no stint holds the day, and the shift begun on the last one is still closed
			t.clock.set(kl('2026-12-11', '06:05'));
			assert.equal((yield* punch(kiosk))['outcome'], 'clocked_out');
			assert.deepEqual((yield* roster(t))['2026-12-10'], {
				shift: NIGHT,
				clock: [[kl('2026-12-10', '22:00'), kl('2026-12-11', '06:05')]]
			});
			// with nothing left open, a former worker's punch records nothing
			t.clock.advance('5min');
			assert.deepEqual(yield* punch(kiosk), { outcome: 'not_employed' });
		}).pipe(
			Effect.provide(
				workspace({
					seed: stintOver(seed, '2025-01-01', '2026-12-10'),
					now: kl('2026-12-10', '22:00')
				})
			)
		)
	);
});
