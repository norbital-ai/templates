import { Instant, PlainDate, type Id, type Row } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { Clock, DateTime, Effect, Schema } from 'effect';
import { addDays } from '../../lib/foundation.js';
import {
	resolveKioskSchedule,
	type KioskRosterRow,
	type KioskShiftDefinition,
	type KioskShiftPattern,
	type NotScheduledReason
} from './schedule.js';

/** Typed failure when a punch cannot run because employer or jurisdiction configuration is missing. */
export class PunchUnavailable extends Schema.TaggedError<PunchUnavailable>()('PunchUnavailable', {
	message: Schema.String
}) {}

/** A punch that wrote a roster interval, with its matched shift and source. */
export type CommittedPunch = {
	readonly status: 'in' | 'out';
	readonly kind: 'FACE' | 'MANUAL';
	readonly time: string;
	readonly shiftLabel: string | null;
	readonly source: 'roster' | 'shift_pattern';
};

/** A punch that did not write a roster interval. */
export type BlockedPunch =
	| {
			readonly status: 'blocked';
			readonly kind: 'FACE' | 'MANUAL';
			readonly reason: 'cooldown';
			readonly retryAfterMs: number;
	  }
	| {
			readonly status: 'blocked';
			readonly kind: 'FACE' | 'MANUAL';
			readonly reason: 'notScheduled';
			readonly scheduleReason: NotScheduledReason;
			readonly detail?: string | undefined;
	  }
	| {
			readonly status: 'blocked';
			readonly kind: 'FACE' | 'MANUAL';
			readonly reason: 'pendingApproval' | 'refused';
	  };

export type PunchResult = CommittedPunch | BlockedPunch;

export const punchTime = (locale: string, time: string): string =>
	new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(
		DateTime.toDateUtc(DateTime.makeUnsafe(time))
	);

export const rangeCovers = (
	range: { readonly from: string; readonly to: string | null },
	day: string
): boolean => range.from <= day && (range.to == null || range.to >= day);

type Interval = NonNullable<Row<'roster_entry'>['actual_worked_intervals']>[number];

const PUNCH_COOLDOWN_MS = 60000;

const pending = (outcome: { readonly kind: string; readonly code?: string }) =>
	outcome.kind === 'pending_approval' || (outcome.kind === 'refused' && outcome.code === 'locked');

/**
 * Schedule-matched kiosk punch: verifies today's roster entry or active contract shift pattern
 * (plus overnight open-shift clock-out, holidays, and full-day leave) before writing `roster_entry`.
 * If the person is not scheduled to work today, writes nothing and reports `notScheduled`.
 */
export const punchWork = Effect.fnUntraced(function* (
	ctx: Pick<PageContext, 'query' | 'act'>,
	employment_id: Id<'employment'>,
	kind: 'FACE' | 'MANUAL'
) {
	const capturedAt = yield* Clock.currentTimeMillis;
	const assignment = yield* ctx.query({
		employment: {
			output: 'kiosk',
			where: { id: { eq: employment_id } },
			fields: ['employee_id', 'entity_id'],
			limit: 1
		},
		entity: {
			output: 'kiosk',
			where: { employment: { some: { id: { eq: employment_id } } } },
			fields: ['settings_code', 'time_zone'],
			limit: 1
		}
	});
	const company = assignment.entity.rows[0];
	const employment = assignment.employment.rows[0];
	if (company === undefined || employment === undefined)
		return yield* Effect.fail(
			new PunchUnavailable({
				message: 'Assign the person to a legal employer before recording attendance.'
			})
		);

	const policies = yield* ctx.query({
		jurisdiction: {
			output: 'kiosk',
			where: { code: { eq: company.settings_code } },
			limit: 1
		}
	});
	const law = policies.jurisdiction.rows[0];
	if (law === undefined)
		return yield* Effect.fail(
			new PunchUnavailable({ message: 'Attendance requires the jurisdiction time zone.' })
		);

	const workDateStr = DateTime.formatIsoDate(
		DateTime.makeZonedUnsafe(capturedAt, { timeZone: company.time_zone ?? law.timezone })
	);
	const day = PlainDate.unsafe(workDateStr);
	const yesterday = PlainDate.unsafe(addDays(workDateStr, -1));

	const scheduleData = yield* ctx.query({
		roster_entry: {
			output: 'kiosk',
			where: {
				employment_id: { eq: employment_id },
				work_date: { in: [yesterday, day] }
			},
			fields: [
				'work_date',
				'shift_definition_id',
				'planned_overtime_intervals',
				'actual_worked_intervals',
				'revision'
			],
			limit: 5
		},
		contract_terms: {
			output: 'kiosk',
			where: { employment_id: { eq: employment_id } },
			fields: ['effective_from', 'shift_pattern_id', 'clears'],
			limit: 200
		},
		shift_pattern: {
			output: 'kiosk',
			where: { entity_id: { eq: employment.entity_id } },
			fields: ['code', 'name', 'effective_range', 'pattern'],
			limit: 200
		},
		shift_definition: {
			output: 'kiosk',
			where: { entity_id: { eq: employment.entity_id } },
			fields: ['code', 'name', 'effective_range', 'variant'],
			limit: 500
		},
		holiday: {
			output: 'kiosk',
			where: { entity_id: { eq: employment.entity_id }, date: { eq: day } },
			fields: ['date', 'name', 'kind', 'published_at', 'replaces', 'given_to', 'employee_id'],
			limit: 20
		},
		leave_catalog_entry: {
			output: 'kiosk',
			where: { employment_id: { eq: employment_id } },
			fields: ['encashment'],
			leave_catalog_entry_day: { fields: ['incurred_on', 'part'] },
			limit: 500
		}
	});

	const toRosterRow = (row: (typeof scheduleData.roster_entry.rows)[number]): KioskRosterRow => ({
		id: row.id,
		revision: row.revision,
		work_date: String(row.work_date),
		shift_definition_id: row.shift_definition_id ?? null,
		planned_overtime_intervals: row.planned_overtime_intervals ?? null,
		actual_worked_intervals: row.actual_worked_intervals ?? null
	});

	const todayRosterRaw = scheduleData.roster_entry.rows.find(
		(r) => String(r.work_date) === workDateStr
	);
	const yesterdayRosterRaw = scheduleData.roster_entry.rows.find(
		(r) => String(r.work_date) === String(yesterday)
	);

	const patternsById = new Map<string, KioskShiftPattern>(
		scheduleData.shift_pattern.rows.map((p) => [
			p.id,
			{
				id: p.id,
				code: p.code,
				name: p.name ?? null,
				effective_range: p.effective_range ?? null,
				pattern: {
					days: p.pattern.days ?? null,
					cycle: p.pattern.cycle ?? null
				}
			}
		])
	);
	const shiftsById = new Map<string, KioskShiftDefinition>(
		scheduleData.shift_definition.rows.map((s) => [
			s.id,
			{
				id: s.id,
				code: s.code,
				name: s.name ?? null,
				variant: {
					day_type: s.variant.day_type,
					start_time: s.variant.start_time ?? null,
					end_time: s.variant.end_time ?? null,
					ends_next_day: s.variant.ends_next_day
				}
			}
		])
	);

	const nowMs = yield* Clock.currentTimeMillis;
	const resolution = resolveKioskSchedule({
		workDate: workDateStr,
		nowMs,
		employeeId: employment.employee_id,
		todayRoster: todayRosterRaw ? toRosterRow(todayRosterRaw) : null,
		yesterdayRoster: yesterdayRosterRaw ? toRosterRow(yesterdayRosterRaw) : null,
		contractTerms: scheduleData.contract_terms.rows.map((t) => ({
			effective_from: String(t.effective_from),
			shift_pattern_id: t.shift_pattern_id ?? null,
			clears: t.clears ?? null
		})),
		patternsById,
		shiftsById,
		holidays: scheduleData.holiday.rows.map((h) => ({
			date: String(h.date),
			name: h.name,
			kind: h.kind,
			published_at: h.published_at == null ? null : String(h.published_at),
			replaces: h.replaces == null ? null : String(h.replaces),
			given_to: h.given_to ?? null,
			employee_id: h.employee_id ?? null
		})),
		leaves: scheduleData.leave_catalog_entry.rows.map((l) => ({
			encashment: l.encashment,
			leave_catalog_entry_day: (l.leave_catalog_entry_day ?? []).map((d) => ({
				incurred_on: String(d.incurred_on),
				part: d.part
			}))
		}))
	});

	if (resolution._tag === 'not_scheduled') {
		return {
			status: 'blocked',
			kind,
			reason: 'notScheduled',
			scheduleReason: resolution.reason,
			detail: resolution.detail
		} satisfies PunchResult;
	}

	const targetRaw = resolution._tag === 'close_overnight' ? yesterdayRosterRaw : todayRosterRaw;
	const intervals = targetRaw?.actual_worked_intervals ?? [];
	const last = intervals.at(-1);
	const lastPunch = last == null ? undefined : Date.parse(last.end ?? last.start);
	if (lastPunch != null && Number.isFinite(lastPunch)) {
		const elapsed = nowMs - lastPunch;
		if (elapsed >= 0 && elapsed < PUNCH_COOLDOWN_MS)
			return {
				status: 'blocked',
				kind,
				reason: 'cooldown',
				retryAfterMs: PUNCH_COOLDOWN_MS - elapsed
			} satisfies PunchResult;
	}

	const time = Instant.fromEpochMillis(nowMs);
	if (resolution._tag === 'close_overnight') {
		if (yesterdayRosterRaw === undefined)
			return yield* Effect.fail(new PunchUnavailable({ message: 'Overnight roster row missing.' }));
		const next: Interval[] = intervals.map((interval, index) =>
			index === intervals.length - 1 ? { ...interval, end: time } : interval
		);
		const updated = yield* ctx.act({
			'roster_entry.update': [
				{
					target: { id: yesterdayRosterRaw.id, revision: yesterdayRosterRaw.revision },
					set: { actual_worked_intervals: next }
				}
			]
		});
		if (updated.kind !== 'committed')
			return {
				status: 'blocked',
				kind,
				reason: pending(updated) ? 'pendingApproval' : 'refused'
			} satisfies PunchResult;
		return {
			status: 'out',
			kind,
			time,
			shiftLabel: resolution.shiftLabel,
			source: 'roster'
		} satisfies PunchResult;
	}

	if (todayRosterRaw === undefined) {
		const matchedShiftId = scheduleData.shift_definition.rows.find(
			(s) => s.id === resolution.shift.id
		)?.id;
		const created = yield* ctx.act({
			'roster_entry.create': [
				{
					employment_id,
					work_date: day,
					...(matchedShiftId !== undefined ? { shift_definition_id: matchedShiftId } : {}),
					actual_worked_intervals: [{ start: time, end: null }]
				}
			]
		});
		if (created.kind !== 'committed')
			return {
				status: 'blocked',
				kind,
				reason: pending(created) ? 'pendingApproval' : 'refused'
			} satisfies PunchResult;
		return {
			status: 'in',
			kind,
			time,
			shiftLabel: resolution.shiftLabel,
			source: resolution.source
		} satisfies PunchResult;
	}

	const next: Interval[] =
		intervals.length === 0 || last?.end != null
			? [...intervals, { start: time, end: null }]
			: intervals.map((interval, index) =>
					index === intervals.length - 1 ? { ...interval, end: time } : interval
				);
	const updated = yield* ctx.act({
		'roster_entry.update': [
			{
				target: { id: todayRosterRaw.id, revision: todayRosterRaw.revision },
				set: { actual_worked_intervals: next }
			}
		]
	});
	if (updated.kind !== 'committed')
		return {
			status: 'blocked',
			kind,
			reason: pending(updated) ? 'pendingApproval' : 'refused'
		} satisfies PunchResult;
	return {
		status: intervals.length === 0 || last?.end != null ? 'in' : 'out',
		kind,
		time,
		shiftLabel: resolution.shiftLabel,
		source: resolution.source
	} satisfies PunchResult;
});
