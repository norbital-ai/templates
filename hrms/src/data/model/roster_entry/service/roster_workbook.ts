/**
 * The roster's two sheets, each its own file sync. Plan is the scheme: a person-day's shift, planned overtime and
 * consent. Work entries are what happened: a clock in and a clock out. Each writes only its own fields, a blank row and
 * a day its file leaves out stay as they are, and times are told in the company's zone.
 */
import { DateTime, Effect, Option } from 'effect';
import {
	Instant,
	type Id,
	type InputFields,
	type PlainDate,
	type SyncCtx
} from '@norbital-ai/fuselage';
import { addDays, isIsoDate } from '../../../../lib/foundation.js';

type RosterInterval = { readonly start: Instant; readonly end: Instant };
type StoredInterval = { readonly start: string; readonly end?: string | null | undefined };
/** A timed shift's clock hours, which place a night shift's overtime on the right morning. */
type Timed = {
	readonly start_time: string;
	readonly end_time: string;
	readonly ends_next_day: boolean;
};

/** What the board passes both sheets: its company, the days it shows, and whether its reader is a team leader. */
export const ROSTER_CONTEXT = {
	entity_id: { kind: 'ref', to: 'entity' },
	from: { kind: 'date' },
	to: { kind: 'date' },
	schedule: { kind: 'bool', default: false }
} as const satisfies InputFields;
type RosterContext = { readonly entity_id: Id<'entity'>; readonly schedule?: boolean };

/** The zone a company's times are told in: its own, else its law's. */
export const rosterZone = Effect.fnUntraced(function* (ctx: SyncCtx, context: RosterContext) {
	const { entity, jurisdiction } = yield* ctx.query({
		entity: {
			output: 'self_service',
			where: { id: { eq: context.entity_id } },
			fields: ['settings_code', 'time_zone'],
			limit: 1
		},
		jurisdiction: {
			...(context.schedule === true ? { output: 'kiosk' as const } : {}),
			fields: ['code', 'timezone'],
			limit: 10000
		}
	});
	const [company] = entity.rows;
	const zone =
		company?.time_zone ??
		jurisdiction.rows.find((law) => law.code === company?.settings_code)?.timezone;
	return zone ?? (yield* ctx.refuse('errors.employment_no_law'));
});

type Clock = { readonly instant: Instant; readonly dated: boolean; readonly time: string };
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
const WALL = /^(\d{4}-\d{2}-\d{2})[T ]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/i;
const two = (value: number | string) => String(value).padStart(2, '0');

/** The day Excel counts from: a date or time cell arrives as its count of days since, the time of day its fraction. */
const EXCEL_DAY_0 = Date.UTC(1899, 11, 30);

/**
 * A clock cell on `day` in `zone`: `HH:MM`, a wall `YYYY-MM-DD HH:MM`, an instant with its offset, or an Excel cell,
 * which arrives as its number: under one a time of `day`, else a date and time. A typed number arrives the same, so
 * one is read as a date and time only beside `day`.
 */
const clockAt = (text: string, day: string, zone: string): Option.Option<Clock> => {
	const serial = Number(text);
	const minutes = Math.round(serial * 1440);
	const days = Math.floor(minutes / 1440) - (Date.parse(day) - EXCEL_DAY_0) / 86_400_000;
	const cell = `${two(Math.floor((minutes % 1440) / 60))}:${two(minutes % 60)}`;
	const [, hour, minute] = TIME.exec(text) ?? [];
	const [, date, time] = WALL.exec(text) ?? [];
	const wall =
		serial >= 1
			? Math.abs(days) <= 1
				? { dated: true, date: addDays(day, days), time: cell }
				: undefined
			: serial >= 0
				? { dated: false, date: day, time: cell }
				: hour !== undefined
					? { dated: false, date: day, time: `${two(hour)}:${minute}` }
					: date !== undefined && time !== undefined && isIsoDate(date)
						? { dated: true, date, time }
						: undefined;
	const at: Option.Option<DateTime.DateTime> =
		wall !== undefined
			? DateTime.makeZoned(`${wall.date}T${wall.time}`, { timeZone: zone, adjustForTimeZone: true })
			: INSTANT.test(text)
				? DateTime.make(text)
				: Option.none();
	return Option.map(at, (instant) => ({
		instant: Instant.unsafe(DateTime.formatIso(instant)),
		dated: wall?.dated ?? true,
		time: wall?.time.slice(0, 5) ?? text.slice(11, 16)
	}));
};

/** The day planned overtime starting at a bare time (`HH:MM`) falls on: past midnight, nearer a night shift's end than its next start. */
export const overtimeStartDay = (
	day: string,
	time: string,
	timed: Timed | null | undefined
): string => {
	const minutesOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
	return timed?.ends_next_day === true &&
		minutesOf(time) * 2 < minutesOf(timed.start_time) + minutesOf(timed.end_time)
		? addDays(day, 1)
		: day;
};

/**
 * The interval a row's two clock cells name on its day. An end before its start, with no date of its own, is the next
 * day's; overtime at a bare time starts on the side of a night shift (`timed`) it is nearer.
 */
export const intervalOf = Effect.fnUntraced(function* (
	ctx: SyncCtx,
	row: { readonly index: number; readonly $at: number; readonly day: string },
	cells: readonly [
		readonly [field: string, text: string | null | undefined],
		readonly [field: string, text: string | null | undefined]
	],
	zone: string,
	timed?: Timed | null
) {
	const [[startField, start], [endField, end]] = cells;
	if (start == null && end == null) return null;
	if (start == null || end == null)
		return yield* ctx.refuse('errors.import_time_unpaired', {
			row: row.index,
			field: start == null ? startField : endField,
			values: { row: row.$at }
		});
	const first = clockAt(start, row.day, zone);
	const day = Option.match(first, {
		onNone: () => row.day,
		onSome: (clock) => (clock.dated ? row.day : overtimeStartDay(row.day, clock.time, timed))
	});
	const from = day === row.day ? first : clockAt(start, day, zone);
	const to = clockAt(end, day, zone);
	if (Option.isNone(from) || Option.isNone(to))
		return yield* ctx.refuse('errors.import_time_unreadable', {
			row: row.index,
			field: Option.isNone(from) ? startField : endField,
			values: { row: row.$at, value: Option.isNone(from) ? start : end }
		});
	const starts = Date.parse(from.value.instant);
	const ends =
		!to.value.dated && Date.parse(to.value.instant) < starts
			? clockAt(to.value.time, addDays(day, 1), zone)
			: to;
	if (Option.isNone(ends) || Date.parse(ends.value.instant) <= starts)
		return yield* ctx.refuse('errors.import_time_order', {
			row: row.index,
			field: endField,
			values: { row: row.$at }
		});
	return { start: from.value.instant, end: ends.value.instant } satisfies RosterInterval;
});

/** Compared to the minute: that is all a sheet holds, so an untouched row reads as unchanged. */
const toMinute = (intervals: readonly StoredInterval[] | null | undefined) =>
	JSON.stringify(
		(intervals ?? []).flatMap(({ start, end }) =>
			end == null ? [] : [[start, end].map((at) => Math.floor(Date.parse(at) / 60_000))]
		)
	);

/** A person-day as a sheet states it: its key and the fields its row sets. */
type SheetDay = {
	readonly $at: number;
	readonly employment_id: Id<'employment'>;
	readonly work_date: PlainDate;
	readonly shift_definition_id?: Id<'shift_definition'>;
	readonly planned_overtime_intervals?: readonly RosterInterval[] | null;
	readonly overtime_as_time_off?: boolean;
	readonly actual_worked_intervals?: readonly RosterInterval[];
	readonly consent?: {
		readonly night_work: boolean;
		readonly overtime: boolean;
		readonly reference: string;
	};
};

/**
 * The sheet's days less what each already holds: a day takes only the fields its row changes, and one it changes
 * nothing of is left out, so a sheet written out and read back writes nothing.
 */
export const changedDays = Effect.fnUntraced(function* (
	ctx: SyncCtx,
	context: RosterContext,
	days: readonly SheetDay[]
) {
	// every stored day the sheet could name, or none: a part would rewrite days it did not read
	const { roster_entry } = yield* ctx.query({
		roster_entry: {
			...(context.schedule === true ? { output: 'schedule' as const } : {}),
			where: {
				employment_id: { in: days.map((day) => day.employment_id) },
				work_date: { in: days.map((day) => day.work_date) }
			},
			fields: [
				'employment_id',
				'work_date',
				'shift_definition_id',
				'planned_overtime_intervals',
				'overtime_as_time_off',
				'actual_worked_intervals',
				...(context.schedule === true ? [] : (['consent'] as const))
			]
		}
	});
	const stored = new Map(
		roster_entry.rows.map((entry) => [`${entry.employment_id} ${entry.work_date}`, entry])
	);
	return days.flatMap(({ $at, employment_id, work_date, ...set }) => {
		const entry = stored.get(`${employment_id} ${work_date}`);
		const held = entry !== undefined && 'consent' in entry ? entry.consent : undefined;
		const fields = {
			...(set.shift_definition_id !== undefined &&
			set.shift_definition_id !== entry?.shift_definition_id
				? { shift_definition_id: set.shift_definition_id }
				: {}),
			...(set.consent !== undefined &&
			!(
				set.consent.night_work === held?.night_work &&
				set.consent.overtime === held.overtime &&
				set.consent.reference === held.reference
			)
				? { consent: set.consent }
				: {}),
			...(set.planned_overtime_intervals !== undefined &&
			toMinute(set.planned_overtime_intervals) !== toMinute(entry?.planned_overtime_intervals)
				? { planned_overtime_intervals: set.planned_overtime_intervals }
				: {}),
			...(set.overtime_as_time_off !== undefined &&
			set.overtime_as_time_off !== (entry?.overtime_as_time_off ?? false)
				? { overtime_as_time_off: set.overtime_as_time_off }
				: {}),
			...(set.actual_worked_intervals !== undefined &&
			toMinute(set.actual_worked_intervals) !== toMinute(entry?.actual_worked_intervals)
				? { actual_worked_intervals: set.actual_worked_intervals }
				: {})
		};
		return Object.keys(fields).length === 0 ? [] : [{ $at, employment_id, work_date, ...fields }];
	});
});

/** An instant as a sheet's clock cell on `date` in `zone`: its time, with its date when it falls on another day. */
export const clockText = (zone: string) => {
	// sv-SE writes `YYYY-MM-DD HH:mm`, the form a cell reads back
	const local = new Intl.DateTimeFormat('sv-SE', {
		timeZone: zone,
		dateStyle: 'short',
		timeStyle: 'short'
	});
	return (at: string | null | undefined, date: string): string | null => {
		if (at == null) return null;
		const text = local.format(new Date(at));
		return text.startsWith(date) ? text.slice(11) : text;
	};
};

/** A person-day as the workbook writes it out. */
export type RosterDay = {
	readonly number: string;
	readonly name: string;
	readonly date: string;
	readonly shift: string | null;
	readonly planned: { readonly start: string; readonly end: string } | null;
	readonly time_off: boolean;
	readonly worked: { readonly start: string; readonly end: string } | null;
};

/** The month's two sheets, ready to fill in: a time that falls on another day than the work date carries that date. */
export const rosterSheets = (rows: readonly RosterDay[], zone: string) => {
	const clock = clockText(zone);
	return new Map([
		[
			'Plan',
			[
				[
					'Employee number',
					'Name',
					'Date',
					'Shift',
					'Planned OT start',
					'Planned OT end',
					'OT as time off'
				],
				...rows.map((row) => [
					row.number,
					row.name,
					row.date,
					row.shift,
					clock(row.planned?.start, row.date),
					clock(row.planned?.end, row.date),
					// a blank leaves the mark as it stands: `no` takes it off
					row.time_off ? 'yes' : null
				])
			]
		],
		[
			'Work entries',
			[
				['Employee number', 'Name', 'Date', 'Clock in', 'Clock out'],
				...rows.map((row) => [
					row.number,
					row.name,
					row.date,
					clock(row.worked?.start, row.date),
					clock(row.worked?.end, row.date)
				])
			]
		]
	]);
};
