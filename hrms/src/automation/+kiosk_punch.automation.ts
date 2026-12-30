import { Effect } from 'effect';
import { automation, type PlainDate } from '@norbital-ai/fuselage';
import { leaveDaysOf } from '../data/model/employee_profile/service/person.js';
import { leaveOffDay } from '../data/model/roster_entry/service/attendance.js';
import { patternShiftId } from '../data/model/roster_entry/service/time_evidence.js';
import { addDays, jsonObject } from '../service/foundation/+service.js';
import { dayIn } from '../service/dated/io.js';
import { idOf } from '../service/reads/io.js';

/** A punch this soon after the last is the same punch made twice. */
const COOLDOWN_MS = 60_000;
/** How long after its clock-in a punch still closes yesterday's shift. */
const OVERNIGHT_MS = 18 * 60 * 60 * 1000;

const PUNCHED = {
	employee_number: { kind: 'text' },
	at: { kind: 'instant' },
	/** The shift the day is planned on, and whether its roster day or the person's pattern names it. */
	shift: {
		kind: 'object',
		optional: true,
		fields: {
			label: { kind: 'text' },
			source: { kind: 'enum', values: ['roster', 'shift_pattern'] }
		}
	}
} as const;

/**
 * One punch at an attendance kiosk. The station says who punched and at which company, and nothing about time: the
 * server reads the clock in the company's zone (its own, else its law's), reads the day as leave and payroll do
 * (`leaveOffDay`: the roster's shift, else the pattern's or the ordinary week's, and the person's holidays), and opens
 * or closes one clock interval through `roster_entry`'s own write. A clock still open on yesterday's night shift is
 * closed, on the morning after the person's last day too.
 */
export default automation({
	description: 'automations.kiosk_punch.description',
	mode: 'call',
	agent: 'never',
	input: {
		// an id, not a ref: a ref is admitted by the kiosk's own lists, which go by the workspace's date. Who may be
		// punched is decided below, by the stint and the shift on the company's own day, and answered (`not_employed`)
		employee: { kind: 'text' },
		entity: { kind: 'ref', to: 'entity' }
	},
	output: {
		kind: 'union',
		by: 'outcome',
		arms: {
			clocked_in: PUNCHED,
			clocked_out: PUNCHED,
			too_soon: { employee_number: { kind: 'text' }, seconds: { kind: 'int' } },
			not_rostered: {
				employee_number: { kind: 'text' },
				reason: { kind: 'enum', values: ['REST', 'HOLIDAY', 'LEAVE'] },
				/** The rest shift's or the holiday's name. */
				detail: { kind: 'text', optional: true }
			},
			not_employed: {}
		}
	},
	policies: ['payroll_execution'],
	starters: ['kiosk'],
	run: function* ({ employee, entity }, ctx) {
		// the station's company with what plans its days, and the person's stints there with what was agreed
		const found = yield* Effect.all(
			{
				entity: ctx.query.entity({ name: 'self_service', where: { id: { eq: entity } }, limit: 1 }),
				employment: ctx.query.employment({
					name: 'punch',
					where: {
						employee_id: { eq: idOf('employee_profile', employee) },
						entity_id: { eq: entity }
					},
					limit: 1000
				}),
				pay_group: ctx.query.pay_group({
					name: 'row',
					where: { entity_id: { eq: entity } },
					limit: 1000
				}),
				shift_pattern: ctx.query.shift_pattern({
					name: 'kiosk',
					where: { entity_id: { eq: entity } },
					limit: 1000
				}),
				shift_definition: ctx.query.shift_definition({
					name: 'kiosk',
					where: { entity_id: { eq: entity } },
					limit: 1000
				})
			},
			{ concurrency: 'unbounded' }
		);
		const zone = found.entity.rows[0]?.time_zone;
		if (zone === undefined) return yield* ctx.refuse('kiosk.station_unavailable');
		const nowMs = Date.parse(ctx.now);
		const today = dayIn(nowMs, zone);
		const yesterday = addDays(today, -1);
		const stints = found.employment.rows.map((row) => row.id);
		const days = yield* Effect.all(
			{
				// ponytail: the roster a month back; a holiday replacing a day further off reads that day's pattern
				roster_entry: ctx.query.roster_entry({
					name: 'kiosk',
					where: {
						employment_id: { in: stints },
						work_date: { gte: addDays(today, -31), lte: today }
					},
					limit: 1000
				}),
				holiday: ctx.query.holiday({
					name: 'kiosk',
					where: {
						entity_id: { eq: entity },
						// a person's own holiday takes the company's off them on the date it replaces
						or: [{ date: { eq: today } }, { replaces: { eq: today } }],
						published_at: { is_null: false },
						kind: { ne: 'MAKEUP_WORKDAY' }
					},
					omit: ['entity_id', 'kind'],
					limit: 100
				}),
				leave_catalog_entry: ctx.query.leave_catalog_entry({
					name: 'kiosk',
					where: {
						employment_id: { in: stints },
						encashment: { eq: false },
						leave_catalog_entry_day: { some: { incurred_on: { eq: today } } }
					},
					limit: 100
				})
			},
			{ concurrency: 'unbounded' }
		);
		const rowOn = (day: PlainDate) => days.roster_entry.rows.find((row) => row.work_date === day);
		const shiftOf = (id: string | null) => found.shift_definition.rows.find((row) => row.id === id);
		const ago = (at: string) => nowMs - Date.parse(at);

		// a clock still open on yesterday's night shift, or on a day with no shift, is closed by this punch: any other
		// punch is today's
		const before = rowOn(yesterday);
		const begun = before?.actual_worked_intervals?.at(-1);
		const closing =
			begun !== undefined &&
			begun.end == null &&
			0 <= ago(begun.start) &&
			ago(begun.start) <= OVERNIGHT_MS &&
			(shiftOf(before?.shift_definition_id ?? null)?.variant.ends_next_day ?? true);
		const day = closing ? yesterday : today;
		const row = closing ? before : rowOn(today);
		const stint = found.employment.rows.find(
			({ effective_range: { from, to } }) => from <= day && (to === null || day <= to)
		);
		if (stint === undefined) return { outcome: 'not_employed' as const };
		const { employee_number } = stint;

		const rostered = row?.shift_definition_id ?? null;
		const own = leaveDaysOf(
			{
				stint: { id: stint.id, employee_id: stint.employee_id },
				terms: stint.terms.map(jsonObject)
			},
			{
				pay_group: found.pay_group.rows.map(jsonObject),
				shift_pattern: found.shift_pattern.rows.map(jsonObject),
				shift_definition: found.shift_definition.rows.map(jsonObject),
				roster_entry: days.roster_entry.rows.map(jsonObject),
				// a day rostered on a shift is worked whatever holiday falls on it
				holiday: rostered === null ? days.holiday.rows.map(jsonObject) : []
			}
		);
		const pattern = found.shift_pattern.rows.find(
			(held) => held.id === own.terms(day).shift_pattern_id
		);
		const shift = shiftOf(
			rostered ?? (pattern === undefined ? null : patternShiftId(pattern, day))
		);
		const named = shift === undefined ? null : shift.name?.trim() || shift.code;
		const hours =
			shift?.variant.start_time && shift.variant.end_time
				? ` (${shift.variant.start_time}–${shift.variant.end_time})`
				: '';

		if (!closing) {
			const off =
				(row?.planned_overtime_intervals?.length ?? 0) > 0 ? undefined : leaveOffDay(day, own);
			const leave = new Set(
				days.leave_catalog_entry.rows.flatMap((entry) =>
					entry.leave_catalog_entry_day.flatMap(({ incurred_on, part }) =>
						incurred_on === today ? [part] : []
					)
				)
			);
			const reason = off ?? (leave.size === 2 ? ('LEAVE' as const) : undefined);
			if (reason !== undefined)
				return {
					outcome: 'not_rostered' as const,
					employee_number,
					reason,
					detail:
						reason === 'REST'
							? named
							: reason === 'HOLIDAY'
								? (days.holiday.rows.find(
										(held) =>
											held.date === day &&
											(held.employee_id === null || held.employee_id === employee)
									)?.name ?? null)
								: null
				};
		}

		const clock = row?.actual_worked_intervals ?? [];
		const last = clock.at(-1);
		const since = last === undefined ? undefined : ago(last.end ?? last.start);
		if (since !== undefined && 0 <= since && since < COOLDOWN_MS)
			return {
				outcome: 'too_soon' as const,
				employee_number,
				seconds: Math.ceil((COOLDOWN_MS - since) / 1000)
			};
		// the first punch of a day arrives, and each one after it leaves or comes back
		const leaving = last !== undefined && last.end == null ? last : undefined;
		const actual_worked_intervals =
			leaving === undefined
				? [...clock, { start: ctx.now, end: null }]
				: [...clock.slice(0, -1), { ...leaving, end: ctx.now }];
		if (row === undefined)
			yield* ctx.create.roster_entry([
				{
					employment_id: stint.id,
					work_date: day,
					...(shift === undefined ? {} : { shift_definition_id: shift.id }),
					actual_worked_intervals
				}
			]);
		else
			yield* ctx.update.roster_entry([
				{ target: { id: row.id, revision: row.revision }, set: { actual_worked_intervals } }
			]);
		return {
			outcome: leaving === undefined ? ('clocked_in' as const) : ('clocked_out' as const),
			employee_number,
			at: ctx.now,
			shift:
				named === null
					? null
					: {
							label: `${named}${hours}`,
							source: rostered === null ? ('shift_pattern' as const) : ('roster' as const)
						}
		};
	}
});
