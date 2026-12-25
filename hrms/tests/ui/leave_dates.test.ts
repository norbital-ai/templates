// A leave list says when: a day, half of one, or a range, in the reader's language. The employee's list reads it for
// their own entries; HR's reads apart only what its table's cell cannot tell.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import en from '../../src/i18n/+messages.ts';
import zh from '../../src/i18n/+zh.messages.ts';
import { daysIn } from '../../src/lib/foundation.ts';
import { LEAVE_APART, LEAVE_SPAN, leaveDates, leaveDatesOf } from '../../src/lib/ui/leave_dates.ts';
import { EMPLOYMENT, ENTITY, pack, packTerms, uuid, wholeDays, workspace } from '../kit.ts';

const words = (locale: string, catalog: Readonly<Record<string, string>>) => ({
	locale,
	t: (key: string, vars: Readonly<Record<string, string | number>> = {}) =>
		Object.entries(vars).reduce(
			(text, [name, value]) => text.replace(`{${name}}`, String(value)),
			catalog[key] ?? key
		)
});
const EN = words('en', en);
const ZH = words('zh', zh);
/** The text with every kind of space as a plain one. */
const plain = (text: string | undefined) => text?.replace(/\s/g, ' ');
const slots = (days: ReturnType<typeof wholeDays>) =>
	days.map(({ date, part }) => ({ incurred_on: date, part }));
const said = (ctx: typeof EN, days: ReturnType<typeof wholeDays>) =>
	plain(leaveDates(ctx, slots(days)));

const AM = (date: string) => ({ date, part: 'AM' as const });
const PM = (date: string) => ({ date, part: 'PM' as const });

describe('a leave’s dates', () => {
	it('are a day, half of one, or a range, with how many days where the range holds others', () => {
		assert.equal(said(EN, wholeDays('2026-12-01')), 'Dec 1, 2026');
		assert.equal(said(EN, [PM('2026-12-01')]), 'Dec 1, 2026 (half day)');
		assert.equal(said(EN, wholeDays('2026-12-03', '2026-12-01', '2026-12-02')), 'Dec 1 – 3, 2026');
		assert.equal(said(EN, wholeDays('2026-12-04', '2026-12-07')), 'Dec 4 – 7, 2026 (2 days)');
		assert.equal(
			said(EN, [...wholeDays('2026-12-01'), AM('2026-12-02')]),
			'Dec 1 – 2, 2026 (1.5 days)'
		);
		assert.equal(said(EN, [PM('2026-12-01'), AM('2026-12-02')]), 'Dec 1 – 2, 2026 (1 day)');
		assert.equal(said(EN, wholeDays('2026-12-31', '2027-01-01')), 'Dec 31, 2026 – Jan 1, 2027');
		assert.equal(leaveDates(EN, []), '');
	});
	it('read in Chinese too', () => {
		assert.equal(said(ZH, [AM('2026-12-01')]), '2026年12月1日（半天）');
		assert.equal(said(ZH, wholeDays('2026-12-04', '2026-12-07')), '2026年12月4日至7日（2 天）');
		assert.equal(said(ZH, wholeDays('2026-11-30', '2026-12-01')), '2026年11月30日至12月1日');
		assert.equal(said(ZH, wholeDays('2026-12-31', '2027-01-01')), '2026年12月31日至2027年1月1日');
	});
});

const DAY = uuid(901),
	LONG = uuid(902),
	PAID_OUT = uuid(903);
const taken: Readonly<Record<string, ReturnType<typeof wholeDays>>> = {
	[DAY]: [AM('2026-03-02')],
	[LONG]: wholeDays(...daysIn('2026-04-01', '2026-06-30')),
	[PAID_OUT]: wholeDays('2026-07-01', '2026-07-02')
};
const seed = {
	...pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []),
	leave_catalog_entry: Object.keys(taken).map((id) => ({
		id,
		employment_id: EMPLOYMENT,
		catalog_code: 'ANNUAL_LEAVE',
		encashment: id === PAID_OUT
	})),
	leave_catalog_entry_day: Object.entries(taken).flatMap(([id, days], entry) =>
		slots(days).map((slot, index) => ({
			id: uuid(10_000 + entry * 1000 + index),
			leave_entry_id: id,
			...slot
		}))
	)
};

const Day = Schema.optionalKey(Schema.Struct({ incurred_on: Schema.String }));
const Entries = Schema.decodeUnknownEffect(
	Schema.Struct({
		leave_catalog_entry: Schema.Struct({
			rows: Schema.Array(
				Schema.Struct({
					id: Schema.String,
					encashment: Schema.NullOr(Schema.Boolean),
					leave_catalog_entry_day: Schema.Struct({
						count: Schema.optionalKey(Schema.Number),
						min: Day,
						max: Day
					})
				})
			)
		})
	})
);

describe('the dates a leave list reads', () => {
	it.live('are the employee’s own, and apart from HR’s table the long and the paid-out', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const me = yield* t.as(
				t.member(['employee', 'requester'], { id: uuid(3), teams: ['employee'] })
			);
			const own = yield* me
				.query({ leave_catalog_entry: LEAVE_SPAN })
				.pipe(Effect.flatMap(Entries));
			const mine = leaveDatesOf(EN, own.leave_catalog_entry.rows);
			assert.deepEqual(
				Object.keys(taken).map((id) => plain(mine.get(id))),
				['Mar 2, 2026 (half day)', 'Apr 1 – Jun 30, 2026', '—']
			);

			const hr = yield* t.as(
				t.member(['hr_controller'], { id: uuid(3), teams: ['hr_controller'] })
			);
			const apart = yield* hr
				.query({
					leave_catalog_entry: {
						where: { employment_id: { is: { entity_id: { eq: ENTITY } } }, ...LEAVE_APART },
						...LEAVE_SPAN
					}
				})
				.pipe(Effect.flatMap(Entries));
			assert.deepEqual([...leaveDatesOf(EN, apart.leave_catalog_entry.rows)].toSorted(), [
				[LONG, mine.get(LONG)],
				[PAID_OUT, '—']
			]);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-12-10T02:00:00.000Z' })))
	);
});
