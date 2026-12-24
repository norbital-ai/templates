import { automation, PlainDate } from '@norbital-ai/fuselage';
import { DateTime } from 'effect';
import { leaveDaysOf } from '../data/model/employee_profile/service/person.js';
import { leaveOffDay } from '../data/model/roster_entry/service/attendance.js';
import { patternShiftId } from '../data/model/roster_entry/service/time_evidence.js';
import { addDays, jsonObject } from '../lib/foundation.js';
import { idOf } from '../lib/reads.js';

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
		// an id, not a ref: a ref is admitted through the kiosk's own read of the person, which ends with their last day,
		// and the morning after it their night shift is still to be closed. The stint found below says who may be punched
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
	run: function* ({ employee, entity }, ctx) {
		// the station's company with what plans its days, and the person's stints there with what was agreed
		const found = yield* ctx.query({
			entity: {
				where: { id: { eq: entity } },
				fields: ['settings_code', 'time_zone'],
				limit: 1
			},
			jurisdiction: { fields: ['code', 'timezone'], limit: 1000 },
			employment: {
				where: {
					employee_id: { eq: idOf('employee_profile', employee) },
					entity_id: { eq: entity }
				},
				fields: ['employee_id', 'employee_number', 'effective_range'],
				terms: {
					fields: [
						'effective_from',
						'clears',
						'shift_pattern_id',
						'pay_group_id',
						'normal_days_per_week'
					]
				},
				limit: 1000
			},
			pay_group: {
				where: { entity_id: { eq: entity } },
				fields: ['payment_schedule'],
				limit: 1000
			},
			shift_pattern: {
				where: { entity_id: { eq: entity } },
				fields: ['pattern', 'effective_range'],
				limit: 1000
			},
			shift_definition: {
				where: { entity_id: { eq: entity } },
				fields: ['code', 'name', 'variant'],
				limit: 1000
			}
		});
		const company = found.entity.rows[0];
		const zone =
			company?.time_zone ??
			found.jurisdiction.rows.find((law) => law.code === company?.settings_code)?.timezone;
		if (zone === undefined) return yield* ctx.refuse('kiosk.station_unavailable');
		const nowMs = DateTime.toEpochMillis(DateTime.makeUnsafe(ctx.now));
		const today = PlainDate.unsafe(
			DateTime.formatIsoDate(DateTime.makeZonedUnsafe(nowMs, { timeZone: zone }))
		);
		const yesterday = addDays(today, -1);
		const stints = found.employment.rows.map((row) => row.id);
		const days = yield* ctx.query({
			// ponytail: the roster a month back; a holiday replacing a day further off reads that day's pattern
			roster_entry: {
				where: {
					employment_id: { in: stints },
					work_date: { gte: addDays(today, -31), lte: today }
				},
				fields: [
					'employment_id',
					'work_date',
					'shift_definition_id',
					'planned_overtime_intervals',
					'actual_worked_intervals',
					'revision'
				],
				limit: 1000
			},
			holiday: {
				where: {
					entity_id: { eq: entity },
					date: { eq: today },
					published_at: { is_null: false },
					kind: { ne: 'MAKEUP_WORKDAY' }
				},
				fields: ['date', 'name', 'published_at', 'employee_id', 'replaces', 'given_to'],
				limit: 100
			},
			leave_catalog_entry: {
				where: {
					employment_id: { in: stints },
					encashment: { eq: false },
					leave_catalog_entry_day: { some: { incurred_on: { eq: today } } }
				},
				fields: ['employment_id'],
				leave_catalog_entry_day: { where: { incurred_on: { eq: today } }, fields: ['part'] },
				limit: 100
			}
		});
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
					entry.leave_catalog_entry_day.map(({ part }) => part)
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
										(held) => held.employee_id === null || held.employee_id === employee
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
			yield* ctx.act({
				'roster_entry.create': [
					{
						employment_id: stint.id,
						work_date: day,
						...(shift === undefined ? {} : { shift_definition_id: shift.id }),
						actual_worked_intervals
					}
				]
			});
		else
			yield* ctx.act({
				'roster_entry.update': [
					{ target: { id: row.id, revision: row.revision }, set: { actual_worked_intervals } }
				]
			});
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
