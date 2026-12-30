import {
	automation,
	Instant,
	msg,
	type Id,
	type Notice,
	type PlainDate
} from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expectedShiftSpans, scheduled } from '../data/model/roster_entry/service/attendance.js';
import { holidaysForDay } from '../data/model/roster_entry/service/time_evidence.js';
import { addDays, jsonObject } from '../service/foundation/+service.js';
import { dayIn } from '../service/dated/io.js';

const clocked = (day: { readonly actual_worked_intervals: readonly unknown[] | null }) =>
	(day.actual_worked_intervals ?? []).length > 0;

/**
 * Late clock-in and missing-attendance alerts for rostered work shifts (zero polling).
 *
 * 1. Late clock-in: when a `roster_entry` write records a first clock-in `late_notice_minutes` or more past the
 *    expected shift start (today or yesterday), notifies `late_notice_policies` once per day.
 * 2. Missing attendance (reactive deadline horizon): batches writes (`batch: '0s'`) of a day's date, shift or clock, a
 *    company's late settings, a shift's hours, leave and holidays into one evaluation. Any unclocked shift for today (in
 *    the company's timezone, excluding leave and published holidays) already at/past `shiftStart + late_notice_minutes`
 *    sends a reminder to the employee and flags `late_notice_policies` once. The earliest future deadline across upcoming
 *    unclocked shifts is armed atomically via `ctx.schedule('late_notice', {}, { at, key: 'next' })` — or cleared via
 *    `ctx.unschedule` when none remain so the tenant sleeps idle.
 */
export default automation({
	description: 'automations.late_notice.description',
	on: [
		{
			model: 'roster_entry',
			changed: ['work_date', 'shift_definition_id', 'actual_worked_intervals']
		},
		{
			model: 'entity',
			verbs: ['update'],
			changed: ['late_notice_minutes', 'late_notice_policies', 'confidential', 'time_zone']
		},
		{ model: 'shift_definition', verbs: ['update'], changed: ['variant'] },
		{ model: 'leave_catalog_entry_day' },
		{
			model: 'holiday',
			changed: ['entity_id', 'employee_id', 'date', 'replaces', 'kind', 'published_at']
		}
	],
	batch: '0s',
	policies: ['payroll_execution'],
	starters: ['hr_manager'],
	run: function* (_, ctx) {
		const { trigger } = ctx;
		const now = Date.parse(ctx.now);

		// 1. The companies that notify someone, and whom: a confidential one HR Manager alone
		const entity = yield* ctx.query.entity({
			name: 'row',
			where: { late_notice_minutes: { is_null: false } }
		});
		const companies = new Map(
			entity.rows.flatMap(
				({ id, confidential, time_zone, late_notice_minutes: minutes, late_notice_policies }) => {
					const policies = (late_notice_policies ?? []).flatMap((policy) =>
						confidential
							? policy === 'hr_manager'
								? [policy]
								: []
							: policy === 'senior_management'
								? []
								: [policy]
					);
					return minutes == null || policies.length === 0
						? []
						: [[id, { minutes, zone: time_zone, policies }] as const];
				}
			)
		);
		if (companies.size === 0) {
			yield* ctx.unschedule('late_notice', 'next');
			return;
		}
		const ids = [...companies.keys()];
		const ofCompanies = { employment_id: { is: { entity_id: { in: ids } } } } as const;

		/** The work shifts rostered from one day to another, each with its planned spans. */
		const shiftsOn = Effect.fnUntraced(function* (from: PlainDate, to: PlainDate) {
			const roster_entry = yield* ctx.query.roster_entry({
				name: 'schedule',
				where: {
					...ofCompanies,
					work_date: { gte: from, lte: to },
					shift_definition_id: { is_null: false }
				},
				omit: [
					'planned_overtime_intervals',
					'overtime_as_time_off',
					'employment_id.effective_range',
					'employment_id.employee_id.name',
					'shift_definition_id.code',
					'shift_definition_id.name',
					'shift_definition_id.entity_id',
					'shift_definition_id.effective_range'
				]
			});
			return roster_entry.rows.flatMap((day) => {
				const { employment_id: stint, shift_definition_id: shift } = day;
				const company = stint === null ? undefined : companies.get(stint.entity_id);
				const employee = stint?.employee_id?.id;
				if (stint === null || employee === undefined || shift === null || company === undefined)
					return [];
				const { spans } = scheduled(
					{ work_date: day.work_date },
					{ zone: company.zone, shift: jsonObject(shift) }
				);
				return [{ day, stint, employee, company, spans }];
			});
		});

		// 2. Yesterday to tomorrow covers today in every timezone. A clock-in is checked once, by the write that made it
		const write = trigger.kind === 'system' && trigger.cause === 'write' ? trigger : undefined;
		const written = new Set<string>(write?.changes.map(({ id }) => id));
		const tomorrow = addDays(ctx.today, 1);
		const shifts = (yield* shiftsOn(addDays(ctx.today, -1), tomorrow)).filter(
			({ day }) => !clocked(day) || write?.overflow === true || written.has(day.id)
		);

		// A policy broadcast would reach supervisors in every company. Resolve only
		// active supervisors with a current employment in the company of this shift.
		const supervisors = new Map<Id<'entity'>, Set<Id<'sys_user'>>>();
		if ([...companies.values()].some(({ policies }) => policies.includes('supervisor'))) {
			const { sys_team, sys_user, employment } = yield* Effect.all(
				{
					sys_team: ctx.query.sys_team({ name: 'default' }),
					sys_user: ctx.query.sys_user({
						name: 'default',
						where: { active: { eq: true } },
						omit: ['preferences']
					}),
					employment: ctx.query.employment({
						name: 'member',
						where: { entity_id: { in: ids }, effective_range: { contains: ctx.today } },
						omit: ['employee_number', 'effective_range', 'entity_id.confidential']
					})
				},
				{ concurrency: 'unbounded' }
			);
			const teams = new Set(
				sys_team.rows.filter((row) => row.policies.includes('supervisor')).map((row) => row.id)
			);
			const members = new Set(
				sys_user.rows.filter((row) => row.team != null && teams.has(row.team)).map((row) => row.id)
			);
			for (const { entity_id, employee_id } of employment.rows) {
				const user = employee_id?.user_id;
				if (entity_id !== null && user != null && members.has(user))
					supervisors.set(entity_id.id, (supervisors.get(entity_id.id) ?? new Set()).add(user));
			}
		}

		const dates = [...new Set(shifts.map(({ day }) => day.work_date))];
		const { employee_profile, leave_catalog_entry, holiday } = yield* Effect.all(
			{
				employee_profile: ctx.query.employee_profile({
					name: 'named',
					where: {
						id: { in: [...new Set(shifts.map(({ employee }) => employee))] }
					}
				}),
				leave_catalog_entry: ctx.query.leave_catalog_entry({
					name: 'kiosk',
					where: {
						employment_id: { in: [...new Set(shifts.map(({ stint }) => stint.id))] },
						encashment: { eq: false },
						leave_catalog_entry_day: { some: { incurred_on: { in: dates } } }
					}
				}),
				holiday: ctx.query.holiday({
					name: 'kiosk',
					where: {
						entity_id: { in: ids },
						or: [{ date: { in: dates } }, { replaces: { in: dates } }],
						published_at: { is_null: false },
						kind: { ne: 'MAKEUP_WORKDAY' }
					}
				})
			},
			{ concurrency: 'unbounded' }
		);
		const profiles = new Map(employee_profile.rows.map((row) => [row.id, row]));
		const leave = new Set(
			leave_catalog_entry.rows.flatMap((entry) =>
				entry.leave_catalog_entry_day.map(
					(slot) => `${entry.employment_id?.id}:${slot.incurred_on}:${slot.part}`
				)
			)
		);

		const notices: Notice<'manager' | 'hr_controller' | 'hr_manager'>[] = [];
		const deadlines: number[] = [];
		for (const { day, stint, employee, company, spans } of shifts) {
			const onLeave = (part: 'AM' | 'PM') => leave.has(`${stint.id}:${day.work_date}:${part}`);
			const start = expectedShiftSpans(spans, onLeave('AM'), onLeave('PM'))[0]?.start;
			if (start === undefined) continue;
			const to = [
				...company.policies
					.filter((policy) => policy !== 'supervisor')
					.map((policy) => ({ policy })),
				...(company.policies.includes('supervisor')
					? [...(supervisors.get(stint.entity_id) ?? [])].map((user) => ({ user }))
					: [])
			];
			const profile = profiles.get(employee);
			const number = stint.employee_number;
			const person = profile?.name || number;
			const link = { model: 'roster_entry' as const, id: day.id };

			if (clocked(day)) {
				const first = Math.min(
					...(day.actual_worked_intervals ?? []).map((span) => Date.parse(span.start))
				);
				const minutes = Math.floor((first - start) / 60_000);
				if (minutes >= company.minutes && to.length > 0)
					notices.push({
						title: msg('notifications.late_clock_in.title', { person, minutes }),
						description: msg('notifications.late_clock_in.description', {
							number,
							date: day.work_date
						}),
						to,
						link,
						once: `late:${day.id}`
					});
				continue;
			}

			if (
				holidaysForDay(day.work_date, {
					holidays: holiday.rows.filter((row) => row.entity_id === stint.entity_id),
					employee
				}).length > 0
			)
				continue;
			const deadline = start + company.minutes * 60_000;
			if (now < deadline) {
				deadlines.push(deadline);
				continue;
			}
			// only on the day its deadline falls on in the company's zone, after midnight for a late shift: never for a day past
			if (dayIn(deadline, company.zone) !== dayIn(now, company.zone)) continue;
			const minutes = Math.floor((now - start) / 60_000);
			if (profile?.user_id != null)
				notices.push({
					title: msg('notifications.late_reminder.title', { minutes }),
					description: msg('notifications.late_reminder.description', { date: day.work_date }),
					to: [{ user: profile.user_id }],
					once: `late-reminder:${day.id}`
				});
			if (to.length > 0)
				notices.push({
					title: msg('notifications.late_absent.title', { person, minutes }),
					description: msg('notifications.late_absent.description', {
						number,
						date: day.work_date
					}),
					to,
					link,
					once: `late-absent:${day.id}`
				});
		}

		// 3. If no future deadline exists within [yesterday..tomorrow], jump straight to the next unclocked WORK shift
		if (deadlines.length === 0) {
			const shift_definition = yield* ctx.query.shift_definition({
				name: 'kiosk',
				where: { entity_id: { in: ids } }
			});
			const roster_entry = yield* ctx.query.roster_entry({
				name: 'schedule',
				where: {
					...ofCompanies,
					work_date: { gt: tomorrow },
					shift_definition_id: {
						in: shift_definition.rows
							.filter(({ variant }) => variant.day_type === 'WORK' && variant.start_time != null)
							.map(({ id }) => id)
					},
					actual_worked_intervals: { is_null: true }
				},
				omit: [
					'planned_overtime_intervals',
					'overtime_as_time_off',
					'actual_worked_intervals',
					'employment_id',
					'shift_definition_id'
				],
				order_by: { work_date: 'asc' },
				limit: 1
			});
			const next = roster_entry.rows[0]?.work_date;
			if (next !== undefined)
				for (const { day, company, spans } of yield* shiftsOn(next, next))
					if (!clocked(day) && spans[0] !== undefined)
						deadlines.push(spans[0].start + company.minutes * 60_000);
		}

		if (notices.length > 0) yield* ctx.notify(notices);
		if (deadlines.length === 0) yield* ctx.unschedule('late_notice', 'next');
		else
			yield* ctx.schedule(
				'late_notice',
				{},
				{ at: Instant.fromEpochMillis(Math.min(...deadlines)), key: 'next' }
			);
	}
});
