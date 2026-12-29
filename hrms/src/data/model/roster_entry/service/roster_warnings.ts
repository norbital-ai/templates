import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { Effect, Result } from 'effect';
import type { Reader } from '../../../../service/reads/io.js';
import { lawsAt } from '../../jurisdiction/service/law.js';
import {
	Refusal,
	addDays,
	isJsonObject,
	monthEndOf,
	type Json
} from '../../../../service/foundation/+service.js';
import {
	closedSpans,
	dateWeekday,
	dayTypeOf,
	intervalSpans,
	spanMinutes
} from './time_evidence.js';
import type { JsonObject } from '../../../../service/contracts/io.js';

export type DayType = 'WORK' | 'REST' | 'OFF' | 'ABS';
/** A roster day as its checks read it, stored or about to be. */
type RosterDay = {
	readonly work_date: string;
	readonly planned_overtime_intervals?: unknown;
	readonly actual_worked_intervals?: unknown;
};
/** One with its shift's type: a day with no shift is a working day. */
type TypedDay = RosterDay & { readonly day_type: DayType };
const HOURS = new Intl.NumberFormat('en', {
	useGrouping: false,
	minimumFractionDigits: 2,
	maximumFractionDigits: 2
});
/** A stored day no run could price counts no hours: the run names it, and it must not keep another day from being put right. */
const hoursIn = (intervals: unknown) =>
	Result.getOrElse(
		Result.try(() => spanMinutes(closedSpans(intervals)) / 60),
		() => 0
	);
const mondayOf = (date: string) => addDays(date, -((dateWeekday(date) + 6) % 7));

/**
 * A law's roster caps. The monthly overtime cap is hours, counted on every day, or `{ hours, day_types }`, counted on
 * the days of the types the statute names.
 */
export const limits = (
	lookup: Json
): {
	daily_hours: number | null;
	daily_overtime_hours: number | null;
	monthly_overtime_hours: number | null;
	monthly_overtime_day_types: readonly string[] | null;
	consecutive_days: number | null;
	weekly_rest_days: number | null;
} => {
	const value: JsonObject =
		isJsonObject(lookup) && isJsonObject(lookup.roster_warnings) ? lookup.roster_warnings : {};
	const number = (held: Json | undefined) =>
		typeof held === 'number' && Number.isFinite(held) ? held : null;
	const monthly = value.monthly_overtime_hours;
	const counted =
		isJsonObject(monthly) && Array.isArray(monthly.day_types) ? monthly.day_types : null;
	return {
		daily_hours: number(value.daily_hours),
		daily_overtime_hours: number(value.daily_overtime_hours),
		monthly_overtime_hours: number(isJsonObject(monthly) ? monthly.hours : monthly),
		monthly_overtime_day_types:
			counted === null ? null : counted.filter((type): type is string => typeof type === 'string'),
		consecutive_days: number(value.consecutive_days),
		weekly_rest_days: number(value.weekly_rest_days)
	};
};

type Finding = { code: string; message: string };

/**
 * Why a roster day may not be written, if it may not: its date falls outside its stint, its shift is another company's,
 * or its intervals are ones no run could price. The stint and the shift are rows already read.
 */
export const rosterDayProblem = (
	{ work_date: date, planned_overtime_intervals, actual_worked_intervals }: RosterDay,
	stint: {
		readonly entity_id: { readonly id: string } | null;
		readonly effective_range: { readonly from: string; readonly to: string | null };
	},
	shift: { readonly entity_id: string } | undefined
): string | undefined => {
	const { from, to } = stint.effective_range;
	if (date < from || (to !== null && date > to)) return `${date} is outside this employment.`;
	if (shift !== undefined && shift.entity_id !== stint.entity_id?.id)
		return `${date}: the shift belongs to another company.`;
	for (const intervals of [planned_overtime_intervals, actual_worked_intervals])
		try {
			// an interval still open is clocked in: it ends whenever it ends
			intervalSpans(intervals, Number.MAX_SAFE_INTEGER);
		} catch (error) {
			if (!(error instanceof Refusal)) throw error;
			return `${date}: ${error.message}`;
		}
	return undefined;
};

/** A day's findings against the caps, counted over every day the employment has in view, each with its shift's type. */
export const dayFindings = (caps: ReturnType<typeof limits>, all: readonly TypedDay[]) => {
	const totalOvertime = new Map<string, number>();
	const worked = new Set<string>();
	const workedByWeek = new Map<string, number>();
	for (const day of all) {
		const month = day.work_date.slice(0, 7);
		if (caps.monthly_overtime_day_types?.includes(day.day_type) !== false)
			totalOvertime.set(
				month,
				(totalOvertime.get(month) ?? 0) + hoursIn(day.planned_overtime_intervals)
			);
		if (hoursIn(day.actual_worked_intervals) > 0) {
			worked.add(day.work_date);
			const monday = mondayOf(day.work_date);
			workedByWeek.set(monday, (workedByWeek.get(monday) ?? 0) + 1);
		}
	}
	let [streak, consecutive] = [0, 0];
	for (const date of [...worked].toSorted()) {
		streak = worked.has(addDays(date, -1)) ? streak + 1 : 1;
		consecutive = Math.max(consecutive, streak);
	}
	return ({ work_date: date, ...day }: RosterDay): Finding[] => {
		const findings: Finding[] = [];
		const hours = hoursIn(day.actual_worked_intervals);
		const overtime = hoursIn(day.planned_overtime_intervals);
		if (caps.daily_hours !== null && hours > caps.daily_hours)
			findings.push({
				code: 'roster.daily_hours',
				message: `${date}: ${HOURS.format(hours)} worked hours exceed the ${caps.daily_hours}-hour daily limit.`
			});
		if (caps.daily_overtime_hours !== null && overtime > caps.daily_overtime_hours)
			findings.push({
				code: 'roster.daily_overtime',
				message: `${date}: ${HOURS.format(overtime)} overtime hours exceed the ${caps.daily_overtime_hours}-hour daily overtime limit.`
			});
		const month = date.slice(0, 7);
		const monthly = totalOvertime.get(month) ?? 0;
		if (caps.monthly_overtime_hours !== null && monthly > caps.monthly_overtime_hours)
			findings.push({
				code: 'roster.monthly_overtime',
				message: `${month}: ${HOURS.format(monthly)} overtime hours exceed the ${caps.monthly_overtime_hours}-hour monthly limit.`
			});
		if (caps.consecutive_days !== null && consecutive > caps.consecutive_days)
			findings.push({
				code: 'roster.consecutive_days',
				message: `${consecutive} consecutive worked days exceed the ${caps.consecutive_days}-day limit.`
			});
		const monday = mondayOf(date);
		const weekCount = workedByWeek.get(monday) ?? 0;
		if (caps.weekly_rest_days !== null && weekCount >= 7 - caps.weekly_rest_days + 1)
			findings.push({
				code: 'roster.weekly_rest',
				message: `${monday}: ${weekCount} worked days leave fewer than ${caps.weekly_rest_days} rest day(s).`
			});
		return findings;
	};
};

/**
 * Roster-time warnings. A day sheet is accepted, but every cap it crosses is recorded on the entry
 * so the month board and the importer can show it before payroll runs. Every employment in the batch is read together,
 * in at most three trips: the stints with the stored days of the months and weeks the batch touches and the shifts it
 * names; the law each stint answers to, none when the invocation has read it; and only when the longest consecutive run
 * its laws check reaches before those months and weeks, the days it reaches. The answer is each supplied row's
 * findings, in order.
 */
export const rosterFindings = Effect.fn('payroll.rosterFindings')(function* (
	read: Reader,
	supplied: readonly (RosterDay & {
		readonly employment_id: Id<'employment'>;
		readonly work_date: PlainDate;
		readonly shift_definition_id?: Id<'shift_definition'> | null;
	})[]
) {
	const dates = supplied.map((day) => day.work_date).toSorted();
	const [earliest, latest] = [dates[0], dates.at(-1)];
	if (earliest === undefined || latest === undefined) return [];
	// the whole months and weeks the batch touches: what its monthly and weekly counts read
	const [monday, month] = [mondayOf(earliest), PlainDate.unsafe(`${earliest.slice(0, 7)}-01`)];
	const [sunday, monthEnd] = [addDays(mondayOf(latest), 6), monthEndOf(latest.slice(0, 7))];
	const from = monday < month ? monday : month;
	const groups = Map.groupBy(supplied, (day) => day.employment_id);
	const stored = {
		name: 'schedule',
		omit: [
			'overtime_as_time_off',
			'employment_id.employee_id',
			'employment_id.entity_id',
			'employment_id.employee_number',
			'employment_id.effective_range',
			'shift_definition_id.code',
			'shift_definition_id.name',
			'shift_definition_id.entity_id',
			'shift_definition_id.effective_range'
		]
	} as const;
	const got = yield* Effect.all(
		{
			employment: read.employment({
				name: 'chain',
				where: { id: { in: [...groups.keys()] } },
				omit: ['employee_id', 'employee_number', 'service_started_on', 'ending', 'events']
			}),
			roster_entry: read.roster_entry({
				...stored,
				where: {
					employment_id: { in: [...groups.keys()] },
					work_date: { gte: from, lte: sunday > monthEnd ? sunday : monthEnd }
				}
			}),
			shift_definition: read.shift_definition({
				name: 'kiosk',
				where: {
					id: { in: [...new Set(supplied.flatMap((day) => day.shift_definition_id ?? []))] }
				}
			})
		},
		{ concurrency: 'unbounded' }
	);
	const stintOf = new Map(got.employment.rows.map((row) => [row.id, row]));
	const shiftOf = (day: (typeof supplied)[number]) =>
		got.shift_definition.rows.find((row) => row.id === day.shift_definition_id);
	const laws = yield* lawsAt(
		read,
		got.employment.rows.flatMap((stint) => stint.entity_id?.settings_code ?? [])
	);
	// the caps of the law in force on each sheet's first day: its roster rule's
	const capsOf = new Map(
		[...groups].flatMap(([employment, [first]]) => {
			const law = laws(stintOf.get(employment)?.entity_id?.settings_code, first?.work_date ?? '');
			const rule = law?.rows.registered_rule.find(
				({ target_collection, lookup }) =>
					(target_collection === 'roster' || target_collection === 'roster_entry') &&
					isJsonObject(lookup) &&
					isJsonObject(lookup.roster_warnings)
			);
			return law === undefined ? [] : [[employment, limits(rule?.lookup ?? {})] as const];
		})
	);
	// a streak can start before the months and weeks in view: reach back by the longest run any law in force checks
	const streak = Math.max(0, ...[...capsOf.values()].map((caps) => caps.consecutive_days ?? 0));
	const first = addDays(earliest, -streak);
	const before =
		first < from
			? (yield* read.roster_entry({
					...stored,
					where: {
						employment_id: { in: [...capsOf.keys()] },
						work_date: { gte: first, lt: from }
					}
				})).rows
			: [];
	for (const day of supplied) {
		const stint = stintOf.get(day.employment_id);
		const problem = stint && rosterDayProblem(day, stint, shiftOf(day));
		if (problem !== undefined) return yield* Effect.fail(new Refusal({ message: problem }));
	}
	const held = Map.groupBy([...got.roster_entry.rows, ...before], (row) => row.employment_id?.id);
	const judged = new Map(
		[...groups].flatMap(([employment, own]) => {
			const caps = capsOf.get(employment);
			if (caps === undefined) return [];
			// a supplied day replaces the stored one: an employment has one entry a day
			const days = new Map<string, TypedDay>();
			for (const { shift_definition_id: shift, employment_id: _, ...day } of held.get(employment) ??
				[])
				days.set(day.work_date, { ...day, day_type: dayTypeOf(shift?.variant.day_type) });
			for (const day of own)
				days.set(day.work_date, { ...day, day_type: dayTypeOf(shiftOf(day)?.variant.day_type) });
			return [[employment, dayFindings(caps, [...days.values()])] as const];
		})
	);
	return supplied.map((day) => judged.get(day.employment_id)?.(day) ?? []);
});
