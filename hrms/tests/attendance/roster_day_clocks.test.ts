// The roster day form edits an interval as two clock times on the work date; the day keeps the instants it stores.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { overtimeStartDay } from '../../src/data/model/roster_entry/service/roster_workbook.ts';
import { clockOf, intervalOn } from '../../src/lib/ui/roster/month_board.ts';

const NIGHT = { start_time: '22:00', end_time: '06:00', ends_next_day: true };
const NONE = { start: null, end: null };

describe('roster day clock times', () => {
	it('places both clocks on the work date in the entity zone', () => {
		assert.deepEqual(
			intervalOn('2026-12-01', { start: '18:00', end: '20:30' }, 'Asia/Kuala_Lumpur', NONE),
			{
				start: '2026-12-01T10:00:00.000Z',
				end: '2026-12-01T12:30:00.000Z'
			}
		);
		assert.deepEqual(
			intervalOn('2026-12-01', { start: '18:00', end: '20:30' }, 'Asia/Manila', NONE),
			{
				start: '2026-12-01T10:00:00.000Z',
				end: '2026-12-01T12:30:00.000Z'
			}
		);
		assert.deepEqual(
			intervalOn('2026-12-01', { start: '18:00', end: '20:30' }, 'Europe/London', NONE),
			{
				start: '2026-12-01T18:00:00.000Z',
				end: '2026-12-01T20:30:00.000Z'
			}
		);
	});

	it('an end at or before the start is the next day', () => {
		assert.deepEqual(
			intervalOn('2026-12-01', { start: '22:00', end: '06:00' }, 'Asia/Kuala_Lumpur', NONE),
			{
				start: '2026-12-01T14:00:00.000Z',
				end: '2026-12-01T22:00:00.000Z'
			}
		);
		assert.deepEqual(
			intervalOn('2026-12-31', { start: '23:00', end: '00:00' }, 'Asia/Kuala_Lumpur', NONE),
			{
				start: '2026-12-31T15:00:00.000Z',
				end: '2026-12-31T16:00:00.000Z'
			}
		);
		assert.equal(
			intervalOn('2026-12-01', { start: '09:00', end: '09:00' }, 'Asia/Kuala_Lumpur', NONE).end,
			'2026-12-02T01:00:00.000Z'
		);
	});

	it('keeps an open or half-typed interval', () => {
		assert.deepEqual(
			intervalOn('2026-12-01', { start: '08:00', end: null }, 'Asia/Kuala_Lumpur', NONE),
			{
				start: '2026-12-01T00:00:00.000Z',
				end: null
			}
		);
		assert.deepEqual(
			intervalOn('2026-12-01', { start: null, end: '17:00' }, 'Asia/Kuala_Lumpur', NONE),
			{
				start: null,
				end: '2026-12-01T09:00:00.000Z'
			}
		);
		assert.deepEqual(
			intervalOn('not-a-date', { start: '08:00', end: '17:00' }, 'Asia/Kuala_Lumpur', NONE),
			{
				start: null,
				end: null
			}
		);
	});

	it('reads stored instants back as the clocks in the entity zone, across a clock change', () => {
		assert.equal(clockOf('2026-12-01T22:00:00.000Z', 'Asia/Kuala_Lumpur'), '06:00');
		assert.equal(clockOf('2026-12-01T22:00:00.000Z', 'Europe/London'), '22:00');
		assert.equal(clockOf(null, 'Asia/Kuala_Lumpur'), null);
		// the night of the spring change in New York: 22:00 to 06:00 is seven hours, the clocks as typed
		const night = intervalOn(
			'2026-03-07',
			{ start: '22:00', end: '06:00' },
			'America/New_York',
			NONE
		);
		assert.deepEqual(night, {
			start: '2026-03-08T03:00:00.000Z',
			end: '2026-03-08T10:00:00.000Z'
		});
		assert.deepEqual(
			{
				start: clockOf(night.start, 'America/New_York'),
				end: clockOf(night.end, 'America/New_York')
			},
			{ start: '22:00', end: '06:00' }
		);
	});

	it('a stored interval round-trips through its clocks', () => {
		const stored = { start: '2026-12-01T14:00:00.000Z', end: '2026-12-01T22:00:00.000Z' };
		const zone = 'Asia/Kuala_Lumpur';
		assert.deepEqual(
			intervalOn(
				'2026-12-01',
				{ start: clockOf(stored.start, zone), end: clockOf(stored.end, zone) },
				zone,
				NONE
			),
			stored
		);
	});

	it('an end left as it read keeps its stored instant, seconds included', () => {
		const zone = 'Asia/Kuala_Lumpur';
		// a kiosk clock-in at 08:03:27; only the clock-out is edited
		const punched = { start: '2026-12-01T00:03:27.123Z', end: '2026-12-01T09:00:41.000Z' };
		assert.deepEqual(intervalOn('2026-12-01', { start: '08:03', end: '18:30' }, zone, punched), {
			start: '2026-12-01T00:03:27.123Z',
			end: '2026-12-01T10:30:00.000Z'
		});
		// a start moved past the end carries the end to the next day: the end reads anew
		assert.deepEqual(intervalOn('2026-12-01', { start: '20:00', end: '17:00' }, zone, punched), {
			start: '2026-12-01T12:00:00.000Z',
			end: '2026-12-02T09:00:00.000Z'
		});
	});

	it('planned overtime after a night shift starts the morning after, as the workbook reads it', () => {
		assert.equal(overtimeStartDay('2026-12-01', '06:00', NIGHT), '2026-12-02');
		assert.equal(overtimeStartDay('2026-12-01', '07:30', NIGHT), '2026-12-02');
		assert.equal(overtimeStartDay('2026-12-01', '20:00', NIGHT), '2026-12-01');
		assert.equal(
			overtimeStartDay('2026-12-01', '06:00', {
				start_time: '09:00',
				end_time: '18:00',
				ends_next_day: false
			}),
			'2026-12-01'
		);
		assert.equal(overtimeStartDay('2026-12-01', '06:00', null), '2026-12-01');
		const day = overtimeStartDay('2026-12-01', '06:00', NIGHT);
		assert.deepEqual(intervalOn(day, { start: '06:00', end: '08:00' }, 'Asia/Kuala_Lumpur', NONE), {
			start: '2026-12-01T22:00:00.000Z',
			end: '2026-12-02T00:00:00.000Z'
		});
	});
});
