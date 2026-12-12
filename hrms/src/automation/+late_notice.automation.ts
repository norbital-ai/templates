import { automation, Instant, msg, PlainDate, type Notice } from '@norbital-ai/fuselage';
import { DateTime, Effect } from 'effect';
import { LATE_NOTICE_POLICIES } from '../data/model/entity/service/company.js';
import { expectedShiftSpans, scheduled } from '../data/model/roster_entry/service/attendance.js';
import { isJsonObject, type Json, type JsonObject } from '../lib/foundation.js';
import { idOf, idsOf, queryRows, valueText } from '../lib/reads.js';

const notifiable = (value: Json): value is (typeof LATE_NOTICE_POLICIES)[number] =>
	LATE_NOTICE_POLICIES.some((policy) => policy === value);

const EMPTY: JsonObject = {};
const stintOf = (row: JsonObject): JsonObject =>
	isJsonObject(row.employment_id) ? row.employment_id : EMPTY;

const hasClockIn = (row: JsonObject): boolean =>
	Array.isArray(row.actual_worked_intervals) && row.actual_worked_intervals.length > 0;

const localToday = (nowMs: number, zone: string): string =>
	DateTime.formatIsoDate(DateTime.makeZonedUnsafe(nowMs, { timeZone: zone }));

/**
 * Late clock-in and missing-attendance alerts for rostered work shifts (zero polling).
 *
 * 1. Late clock-in: when a `roster_entry` write records a first clock-in `late_notice_minutes` or more past the
 *    expected shift start (today or yesterday), notifies `late_notice_policies` once per day.
 * 2. Missing attendance (reactive deadline horizon): batches writes (`batch: '0s'`) to rosters, company late settings,
 *    shifts, leave and holidays into one evaluation. Any unclocked shift for today (in the company's timezone, excluding
 *    leave and published holidays) already at/past `shiftStart + late_notice_minutes` sends a reminder to the employee
 *    and flags `late_notice_policies` once. The earliest future deadline across upcoming unclocked shifts is armed
 *    atomically via `ctx.schedule('late_notice', {}, { at, key: 'next' })` — or cleared via `ctx.unschedule` when none remain so the tenant sleeps idle.
 */
export default automation({
	description: 'automations.late_notice.description',
	on: [
		{ model: 'roster_entry', verbs: ['create', 'update', 'delete'] },
		{ model: 'entity', verbs: ['update'] },
		{ model: 'shift_definition', verbs: ['update'] },
		{ model: 'leave_catalog_entry', verbs: ['create', 'update', 'delete'] },
		{ model: 'holiday', verbs: ['create', 'update', 'delete'] }
	],
	batch: '0s',
	policies: ['payroll_execution'],
	run: function* (_, ctx) {
		const trigger = ctx.trigger;
		const nowMs = DateTime.toEpochMillis(DateTime.makeUnsafe(ctx.now));
		const yesterday = DateTime.formatIsoDate(
			DateTime.subtract(DateTime.makeUnsafe(ctx.today), { days: 1 })
		);
		const tomorrow = DateTime.formatIsoDate(
			DateTime.add(DateTime.makeUnsafe(ctx.today), { days: 1 })
		);

		// 1. Companies with late notices enabled
		const { entity: allEnabled, jurisdiction: allZones } = yield* queryRows(ctx.query, {
			entity: {
				where: { late_notice_minutes: { is_null: false } },
				fields: [
					'id',
					'confidential',
					'settings_code',
					'time_zone',
					'late_notice_minutes',
					'late_notice_policies'
				],
				limit: 10000
			},
			jurisdiction: { fields: ['code', 'timezone'], limit: 1000 }
		});
		const enabledEntities = allEnabled.filter(
			(company) =>
				typeof company.late_notice_minutes === 'number' &&
				company.late_notice_minutes > 0 &&
				Array.isArray(company.late_notice_policies) &&
				company.late_notice_policies.some(notifiable)
		);
		if (enabledEntities.length === 0) {
			yield* ctx.unschedule('late_notice', 'next');
			return;
		}

		const companies = new Map(enabledEntities.map((row) => [valueText(row, 'id'), row]));
		const enabledEntityIds = idsOf(
			'entity',
			enabledEntities.map((company) => company.id)
		);
		const zones = new Map(
			allZones.map((row) => [valueText(row, 'code'), valueText(row, 'timezone')])
		);
		// a company keeps its own zone, else its law's
		const zoneOf = (company: JsonObject): string | undefined =>
			typeof company.time_zone === 'string' && company.time_zone !== ''
				? company.time_zone
				: zones.get(valueText(company, 'settings_code'));

		// 2. Collect today-window unclocked rosters (yesterday..tomorrow covers every timezone)
		//    and, on roster_entry write events, the written rows for immediate late clock-in checks.
		const isRosterEvent =
			trigger.kind === 'system' && trigger.cause === 'write' && trigger.model === 'roster_entry';

		const yesterdayDate = PlainDate.unsafe(yesterday);
		const tomorrowDate = PlainDate.unsafe(tomorrow);
		const windowGot = yield* queryRows(ctx.query, {
			roster_entry: {
				where: {
					work_date: { gte: yesterdayDate, lte: tomorrowDate },
					shift_definition_id: { is_null: false },
					employment_id: { is: { entity_id: { in: enabledEntityIds } } }
				},
				fields: ['id', 'work_date', 'actual_worked_intervals'],
				limit: 10000,
				shift_definition_id: { fields: ['variant'] },
				employment_id: { fields: ['id', 'employee_number', 'employee_id', 'entity_id'] }
			}
		});

		const eventClockedIds = new Set<string>();
		let eventDays: readonly JsonObject[] = [];
		if (isRosterEvent && !trigger.overflow && trigger.records.length > 0) {
			const ids = idsOf('roster_entry', trigger.records);
			eventDays = (yield* Effect.forEach(
				Array.from({ length: Math.ceil(ids.length / 1000) }, (_, n) =>
					ids.slice(n * 1000, n * 1000 + 1000)
				),
				(batch) =>
					queryRows(ctx.query, {
						roster_entry: {
							where: { id: { in: batch }, work_date: { gte: yesterdayDate } },
							fields: ['id', 'work_date', 'actual_worked_intervals'],
							limit: 1000,
							shift_definition_id: { fields: ['variant'] },
							employment_id: { fields: ['id', 'employee_number', 'employee_id', 'entity_id'] }
						}
					}),
				{ concurrency: 'unbounded' }
			)).flatMap((got) => got.roster_entry);
			for (const row of eventDays) {
				if (hasClockIn(row)) eventClockedIds.add(valueText(row, 'id'));
			}
		} else if (isRosterEvent && trigger.overflow) {
			for (const row of windowGot.roster_entry) {
				if (hasClockIn(row)) eventClockedIds.add(valueText(row, 'id'));
			}
		}

		// Merge unclocked window rows + event clocked-in rows
		const rowById = new Map<string, JsonObject>();
		for (const row of windowGot.roster_entry) {
			if (
				isJsonObject(row.shift_definition_id) &&
				(!hasClockIn(row) || eventClockedIds.has(valueText(row, 'id')))
			) {
				rowById.set(valueText(row, 'id'), row);
			}
		}
		for (const row of eventDays) {
			if (isJsonObject(row.shift_definition_id) && hasClockIn(row)) {
				rowById.set(valueText(row, 'id'), row);
			}
		}
		const withShift = [...rowById.values()];

		// A policy broadcast would reach supervisors in every company. Resolve only
		// active supervisors with a current employment in the company of this shift.
		const supervisors = new Map<string, Set<string>>();
		if (
			enabledEntities.some(
				(company) =>
					Array.isArray(company.late_notice_policies) &&
					company.late_notice_policies.includes('supervisor')
			)
		) {
			const { sys_team, sys_user, employment } = yield* ctx.query({
				sys_team: { fields: ['policies'], limit: 10000 },
				sys_user: { where: { active: { eq: true } }, fields: ['team'], limit: 10000 },
				employment: {
					where: { entity_id: { in: enabledEntityIds }, effective_range: { contains: ctx.today } },
					fields: ['entity_id'],
					employee_id: { fields: ['user_id'] },
					limit: 10000
				}
			});
			const teams = new Set(
				sys_team.rows.filter((row) => row.policies.includes('supervisor')).map((row) => row.id)
			);
			const members = new Set(
				sys_user.rows.filter((row) => row.team != null && teams.has(row.team)).map((row) => row.id)
			);
			for (const row of employment.rows) {
				const user = row.employee_id?.user_id;
				if (user == null || !members.has(user)) continue;
				const users = supervisors.get(row.entity_id) ?? new Set<string>();
				users.add(user);
				supervisors.set(row.entity_id, users);
			}
		}
		const notices: Notice[] = [];
		let nextWakeMs: number | undefined = undefined;
		const trackWake = (deadline: number): void => {
			if (deadline > nowMs && (nextWakeMs === undefined || deadline < nextWakeMs)) {
				nextWakeMs = deadline;
			}
		};

		if (withShift.length > 0) {
			const employmentIds = idsOf(
				'employment',
				withShift.map((row) => stintOf(row).id)
			);
			const profileIds = idsOf(
				'employee_profile',
				withShift.map((row) => stintOf(row).employee_id)
			);
			const workDates = [...new Set(withShift.map((row) => valueText(row, 'work_date')))].map((d) =>
				PlainDate.unsafe(d)
			);

			const got = yield* queryRows(ctx.query, {
				employee_profile: {
					where: { id: { in: profileIds } },
					fields: ['id', 'name', 'user_id'],
					limit: 10000
				},
				leave_catalog_entry: {
					where: {
						employment_id: { in: employmentIds },
						encashment: { eq: false },
						leave_catalog_entry_day: { some: { incurred_on: { in: workDates } } }
					},
					fields: ['employment_id'],
					leave_catalog_entry_day: {
						where: { incurred_on: { in: workDates } },
						fields: ['incurred_on', 'part']
					},
					limit: 10000
				},
				holiday: {
					where: {
						entity_id: { in: enabledEntityIds },
						date: { in: workDates },
						published_at: { is_null: false },
						kind: { ne: 'MAKEUP_WORKDAY' }
					},
					fields: ['entity_id', 'employee_id', 'date'],
					limit: 10000
				}
			});

			const profiles = new Map(got.employee_profile.map((row) => [valueText(row, 'id'), row]));
			const leaveParts = new Map<string, Set<string>>();
			for (const entry of got.leave_catalog_entry) {
				const employmentId =
					typeof entry.employment_id === 'string' ? entry.employment_id : undefined;
				const slots = Array.isArray(entry.leave_catalog_entry_day)
					? entry.leave_catalog_entry_day.filter(isJsonObject)
					: [];
				if (!employmentId) continue;
				for (const slot of slots) {
					const date = typeof slot.incurred_on === 'string' ? slot.incurred_on : undefined;
					const part = typeof slot.part === 'string' ? slot.part : undefined;
					if (!date || !part) continue;
					const key = `${employmentId}:${date}`;
					const held = leaveParts.get(key) ?? new Set<string>();
					held.add(part);
					leaveParts.set(key, held);
				}
			}
			const isHoliday = (entityId: string, profileId: string, date: string): boolean =>
				got.holiday.some(
					(row) =>
						row.entity_id === entityId &&
						row.date === date &&
						(row.employee_id == null || row.employee_id === profileId)
				);

			for (const row of withShift) {
				const stint = stintOf(row);
				const entityId = valueText(stint, 'entity_id');
				const profileId = valueText(stint, 'employee_id');
				const employmentId = valueText(stint, 'id');
				const workDate = valueText(row, 'work_date');
				const rowId = valueText(row, 'id');
				const company: JsonObject = companies.get(entityId) ?? EMPTY;
				const minutes =
					typeof company.late_notice_minutes === 'number' ? company.late_notice_minutes : 0;
				const rawPolicies = Array.isArray(company.late_notice_policies)
					? company.late_notice_policies.filter(notifiable)
					: [];
				const policies =
					company.confidential === true
						? rawPolicies.filter((p) => p === 'hr_manager')
						: rawPolicies.filter((p) => p !== 'senior_management');
				const to = [
					...policies.filter((p) => p !== 'supervisor').map((policy) => ({ policy })),
					...(policies.includes('supervisor')
						? [...(supervisors.get(entityId) ?? [])].map((user) => ({
								user: idOf('sys_user', user)
							}))
						: [])
				];
				const shift = isJsonObject(row.shift_definition_id) ? row.shift_definition_id : undefined;
				const zone = zoneOf(company);
				if (minutes <= 0 || policies.length === 0 || shift === undefined || !zone) continue;

				const plan = scheduled(row, { zone, shift });
				if (plan.day_type !== 'WORK' || plan.spans.length === 0) continue;

				const parts = leaveParts.get(`${employmentId}:${workDate}`);
				const expected = expectedShiftSpans(
					plan.spans,
					parts?.has('AM') === true,
					parts?.has('PM') === true
				);
				const start = expected[0]?.start;
				if (start === undefined) continue;

				const profile = profiles.get(profileId) ?? EMPTY;
				const number = valueText(stint, 'employee_number');
				const person = (typeof profile.name === 'string' && profile.name) || number;
				const link = { model: 'roster_entry' as const, id: idOf('roster_entry', row.id) };

				if (hasClockIn(row)) {
					if (!eventClockedIds.has(rowId)) continue;
					const clockIn = (
						Array.isArray(row.actual_worked_intervals) ? row.actual_worked_intervals : []
					)
						.flatMap((span) =>
							isJsonObject(span) && typeof span.start === 'string'
								? [DateTime.toEpochMillis(DateTime.makeUnsafe(span.start))]
								: []
						)
						.toSorted((left, right) => left - right)[0];
					if (clockIn === undefined) continue;
					const late = Math.floor((clockIn - start) / 60_000);
					if (late < minutes) continue;
					if (to.length > 0)
						notices.push({
							title: msg('notifications.late_clock_in.title', { person, minutes: late }),
							description: msg('notifications.late_clock_in.description', {
								number,
								date: workDate
							}),
							to,
							link,
							once: `late:${rowId}`
						});
					continue;
				}

				if (isHoliday(entityId, profileId, workDate)) continue;

				const deadline = start + minutes * 60_000;
				if (nowMs < deadline) {
					trackWake(deadline);
					continue;
				}

				// Only notify for today in the company's timezone (never emit retroactive notices for yesterday)
				if (workDate !== localToday(nowMs, zone)) continue;

				const late = Math.floor((nowMs - start) / 60_000);
				if (typeof profile.user_id === 'string' && profile.user_id !== '') {
					notices.push({
						title: msg('notifications.late_reminder.title', { minutes: late }),
						description: msg('notifications.late_reminder.description', { date: workDate }),
						to: [{ user: idOf('sys_user', profile.user_id) }],
						once: `late-reminder:${rowId}`
					});
				}
				if (to.length > 0)
					notices.push({
						title: msg('notifications.late_absent.title', { person, minutes: late }),
						description: msg('notifications.late_absent.description', { number, date: workDate }),
						to,
						link,
						once: `late-absent:${rowId}`
					});
			}
		}

		// 3. If no future deadline exists within [yesterday..tomorrow], jump straight to the next unclocked WORK shift
		if (nextWakeMs === undefined) {
			const { shift_definition: allShifts } = yield* queryRows(ctx.query, {
				shift_definition: {
					where: { entity_id: { in: enabledEntityIds } },
					fields: ['id', 'variant'],
					limit: 10000
				}
			});
			const workShiftIds = idsOf(
				'shift_definition',
				allShifts
					.filter(
						(s) =>
							isJsonObject(s.variant) &&
							s.variant.day_type === 'WORK' &&
							typeof s.variant.start_time === 'string'
					)
					.map((s) => s.id)
			);
			if (workShiftIds.length > 0) {
				const { roster_entry: nextDay } = yield* ctx.query({
					roster_entry: {
						where: {
							work_date: { gt: tomorrowDate },
							shift_definition_id: { in: workShiftIds },
							actual_worked_intervals: { is_null: true },
							employment_id: { is: { entity_id: { in: enabledEntityIds } } }
						},
						fields: ['work_date'],
						order_by: { work_date: 'asc' },
						limit: 1
					}
				});
				const nextDate = nextDay.rows[0]?.work_date;
				if (nextDate !== undefined) {
					const { roster_entry: futureRows } = yield* queryRows(ctx.query, {
						roster_entry: {
							where: {
								work_date: { eq: nextDate },
								shift_definition_id: { in: workShiftIds },
								actual_worked_intervals: { is_null: true },
								employment_id: { is: { entity_id: { in: enabledEntityIds } } }
							},
							fields: ['id', 'work_date', 'actual_worked_intervals'],
							limit: 10000,
							shift_definition_id: { fields: ['variant'] },
							employment_id: { fields: ['entity_id'] }
						}
					});
					for (const row of futureRows) {
						if (hasClockIn(row)) continue;
						const company = companies.get(valueText(stintOf(row), 'entity_id')) ?? EMPTY;
						const minutes =
							typeof company.late_notice_minutes === 'number' ? company.late_notice_minutes : 0;
						const shift = isJsonObject(row.shift_definition_id)
							? row.shift_definition_id
							: undefined;
						const zone = zoneOf(company);
						if (minutes <= 0 || shift === undefined || !zone) continue;
						const plan = scheduled(row, { zone, shift });
						if (plan.day_type !== 'WORK' || plan.spans.length === 0) continue;
						const start = plan.spans[0]?.start;
						if (start !== undefined) trackWake(start + minutes * 60_000);
					}
				}
			}
		}

		if (notices.length > 0) yield* ctx.notify(notices);
		if (nextWakeMs === undefined) {
			yield* ctx.unschedule('late_notice', 'next');
		} else {
			yield* ctx.schedule(
				'late_notice',
				{},
				{
					at: Instant.fromEpochMillis(nextWakeMs),
					key: 'next'
				}
			);
		}
	}
});
