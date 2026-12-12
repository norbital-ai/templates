import { Instant, PlainDate, type ActInput, type Id, type Row } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { Clock, DateTime, Effect, Schema } from 'effect';
import { addDays } from '../../lib/foundation.js';
import {
	resolveKioskSchedule,
	type KioskContractTerm,
	type KioskHolidayRow,
	type KioskLeaveEntryRow,
	type KioskShiftDefinition,
	type KioskShiftPattern,
	type NotScheduledReason
} from './schedule.js';

/** Typed failure when a punch cannot run because the person has no stint at the station's legal employer. */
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

export type StationEmployment = Readonly<{
	id: Id<'employment'>;
	employee_id: Id<'employee_profile'>;
	employee_number: string;
	effective_range: Readonly<{ from: string; to: string | null }>;
}>;

export type StationRosterRow = Readonly<{
	id: Id<'roster_entry'>;
	revision: number;
	employment_id: string;
	work_date: string;
	shift_definition_id: string | null;
	planned_overtime_intervals: readonly Interval[] | null;
	actual_worked_intervals: readonly Interval[] | null;
}>;

/**
 * What a punch is planned from: the station's zone and shift catalogue, loaded with the kiosk, and the identified
 * person's stints at its legal employer with their terms, yesterday's and today's roster, holidays and leave, read
 * when they are identified. The punch itself is one write.
 */
export type Station = Readonly<{
	timeZone: string;
	employments: readonly StationEmployment[];
	terms: readonly (KioskContractTerm & { readonly employment_id: string })[];
	patterns: ReadonlyMap<string, KioskShiftPattern>;
	shifts: ReadonlyMap<string, KioskShiftDefinition & { readonly id: Id<'shift_definition'> }>;
	roster: readonly StationRosterRow[];
	holidays: readonly KioskHolidayRow[];
	leaves: readonly (KioskLeaveEntryRow & { readonly employment_id: string })[];
}>;

/** The station's work date at `nowMs`, in its zone. */
export const stationDay = (timeZone: string, nowMs: number): string =>
	DateTime.formatIsoDate(DateTime.makeZonedUnsafe(nowMs, { timeZone }));

/** The faces a station matches against: the approved enrollments of people who work at its legal employer. */
export const stationFacesRead = (entity: Id<'entity'>) =>
	({
		employee_profile: {
			output: 'faces',
			where: {
				employment: { some: { entity_id: { eq: entity } } }
			},
			fields: ['name', 'face_embedding', 'face_templates'],
			limit: 10000
		}
	}) as const;

/** The people a station's manual search lists: only people with an employment at its legal employer. */
export const stationPeopleSearchRead = (entity: Id<'entity'>, search: string) =>
	({
		employee_profile: {
			output: 'kiosk',
			where: { employment: { some: { entity_id: { eq: entity } } } },
			search,
			fields: ['name'],
			employment: { where: { entity_id: { eq: entity } }, fields: ['employee_number'] },
			limit: 20
		}
	}) as const;

/** The station's catalogue read: the employer's zone and shift catalogue, what changes rarely. */
export const stationCatalogueRead = (entity: Id<'entity'>) =>
	({
		entity: {
			output: 'kiosk',
			where: { id: { eq: entity } },
			fields: ['settings_code', 'time_zone'],
			limit: 1
		},
		jurisdiction: { output: 'kiosk', fields: ['code', 'timezone'], limit: 200 },
		shift_pattern: {
			output: 'kiosk',
			where: { entity_id: { eq: entity } },
			fields: ['code', 'name', 'effective_range', 'pattern'],
			limit: 500
		},
		shift_definition: {
			output: 'kiosk',
			where: { entity_id: { eq: entity } },
			fields: ['code', 'name', 'effective_range', 'variant'],
			limit: 500
		}
	}) as const;
/** The station's catalogue, read once and kept live. */
export const stationCatalogue = (ctx: Pick<PageContext, 'query'>, entity: Id<'entity'>) =>
	ctx.query(stationCatalogueRead(entity));

type CatalogueAnswer = NonNullable<ReturnType<typeof stationCatalogue>['current']>;

/** One person's stints at the station's legal employer. */
export const personStintsRead = (entity: Id<'entity'>, employee: Id<'employee_profile'>) =>
	({
		employment: {
			output: 'kiosk',
			where: { entity_id: { eq: entity }, employee_id: { eq: employee } },
			fields: ['employee_id', 'employee_number', 'effective_range'],
			limit: 100
		}
	}) as const;
/** Those stints' roster rows on `days`. */
const rosterRead = (stints: readonly Id<'employment'>[], days: readonly PlainDate[]) =>
	({
		output: 'kiosk',
		where: { employment_id: { in: stints }, work_date: { in: days } },
		fields: [
			'employment_id',
			'work_date',
			'shift_definition_id',
			'planned_overtime_intervals',
			'actual_worked_intervals',
			'revision'
		],
		limit: 1000
	}) as const;
/** Those stints' day: their terms, yesterday's and today's roster, the employer's holidays and their leave. */
export const stintsDayRead = (
	entity: Id<'entity'>,
	stints: readonly Id<'employment'>[],
	day: string
) => {
	const days = [addDays(day, -1), PlainDate.unsafe(day)];
	return {
		contract_terms: {
			output: 'kiosk',
			where: { employment_id: { in: stints } },
			fields: ['employment_id', 'effective_from', 'shift_pattern_id', 'clears'],
			limit: 1000
		},
		roster_entry: rosterRead(stints, days),
		holiday: {
			output: 'kiosk',
			where: { entity_id: { eq: entity }, date: { in: days } },
			fields: ['date', 'name', 'kind', 'published_at', 'replaces', 'given_to', 'employee_id'],
			limit: 200
		},
		leave_catalog_entry: {
			output: 'kiosk',
			where: {
				employment_id: { in: stints },
				leave_catalog_entry_day: { some: { incurred_on: { in: days } } }
			},
			fields: ['employment_id', 'encashment'],
			leave_catalog_entry_day: { fields: ['incurred_on', 'part'] },
			limit: 1000
		}
	} as const;
};
const personStints = (
	ctx: Pick<PageContext, 'query'>,
	entity: Id<'entity'>,
	employee: Id<'employee_profile'>
) => ctx.query(personStintsRead(entity, employee));
const stintsDay = (
	ctx: Pick<PageContext, 'query'>,
	entity: Id<'entity'>,
	stints: readonly Id<'employment'>[],
	day: string
) => ctx.query(stintsDayRead(entity, stints, day));

type StintsAnswer = NonNullable<ReturnType<typeof personStints>['current']>;
type DayAnswer = NonNullable<ReturnType<typeof stintsDay>['current']>;
type RosterAnswerRow = DayAnswer['roster_entry']['rows'][number];

/** The station's zone: the employer's own, else its law's. Null while either is missing. */
export const stationZone = (catalogue: CatalogueAnswer): string | null => {
	const company = catalogue.entity.rows[0];
	if (company === undefined) return null;
	return (
		company.time_zone ??
		catalogue.jurisdiction.rows.find((law) => law.code === company.settings_code)?.timezone ??
		null
	);
};

const stationOf = (
	timeZone: string,
	catalogue: CatalogueAnswer,
	stints: StintsAnswer,
	attendance: DayAnswer,
	roster: readonly RosterAnswerRow[]
): Station => ({
	timeZone,
	employments: stints.employment.rows.map((row) => ({
		id: row.id,
		employee_id: row.employee_id,
		employee_number: row.employee_number,
		effective_range: {
			from: String(row.effective_range.from),
			to: row.effective_range.to == null ? null : String(row.effective_range.to)
		}
	})),
	terms: attendance.contract_terms.rows.map((row) => ({
		employment_id: row.employment_id,
		effective_from: String(row.effective_from),
		shift_pattern_id: row.shift_pattern_id ?? null,
		clears: row.clears ?? null
	})),
	patterns: new Map(
		catalogue.shift_pattern.rows.map((p) => [
			p.id,
			{
				id: p.id,
				code: p.code,
				name: p.name ?? null,
				effective_range: p.effective_range ?? null,
				pattern: { days: p.pattern.days ?? null, cycle: p.pattern.cycle ?? null }
			}
		])
	),
	shifts: new Map(
		catalogue.shift_definition.rows.map((s) => [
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
	),
	roster: roster.map((row) => ({
		id: row.id,
		revision: row.revision,
		employment_id: row.employment_id,
		work_date: String(row.work_date),
		shift_definition_id: row.shift_definition_id ?? null,
		planned_overtime_intervals: row.planned_overtime_intervals ?? null,
		actual_worked_intervals: row.actual_worked_intervals ?? null
	})),
	holidays: attendance.holiday.rows.map((h) => ({
		date: String(h.date),
		name: h.name,
		kind: h.kind,
		published_at: h.published_at == null ? null : String(h.published_at),
		replaces: h.replaces == null ? null : String(h.replaces),
		given_to: h.given_to ?? null,
		employee_id: h.employee_id ?? null
	})),
	leaves: attendance.leave_catalog_entry.rows.map((l) => ({
		employment_id: l.employment_id,
		encashment: l.encashment,
		leave_catalog_entry_day: (l.leave_catalog_entry_day ?? []).map((d) => ({
			incurred_on: String(d.incurred_on),
			part: d.part
		}))
	}))
});

/** The station as a punch for `employee` plans it now: the loaded catalogue and their day, read at that moment. */
export const stationFor = Effect.fnUntraced(function* (
	ctx: Pick<PageContext, 'query'>,
	entity: Id<'entity'>,
	timeZone: string,
	catalogue: CatalogueAnswer,
	employee: Id<'employee_profile'>
) {
	const nowMs = yield* Clock.currentTimeMillis;
	const stints = yield* personStints(ctx, entity, employee);
	const ids = stints.employment.rows.map((row) => row.id);
	const today = stationDay(timeZone, nowMs);
	const day = yield* stintsDay(ctx, entity, ids, today);
	// a holiday given only to those off on the date it replaces needs that date's roster, when not already read
	const replaced = [
		...new Set(
			day.holiday.rows.flatMap((row) =>
				row.given_to === 'ONLY_IF_OFF_ON_REPLACED_DATE' &&
				row.replaces != null &&
				String(row.replaces) !== today &&
				String(row.replaces) !== String(addDays(today, -1))
					? [row.replaces]
					: []
			)
		)
	];
	const replacedRoster =
		replaced.length === 0
			? []
			: (yield* ctx.query({ roster_entry: rosterRead(ids, replaced) })).roster_entry.rows;
	return stationOf(timeZone, catalogue, stints, day, [...day.roster_entry.rows, ...replacedRoster]);
});

/** The one write a punch makes, or why it makes none. */
export type PunchPlan =
	| Readonly<{ _tag: 'blocked'; punch: BlockedPunch }>
	| Readonly<{
			_tag: 'create';
			input: ActInput<'roster_entry.create'>[number];
			punch: CommittedPunch;
	  }>
	| Readonly<{
			_tag: 'update';
			input: ActInput<'roster_entry.update'>[number];
			punch: CommittedPunch;
	  }>;

/**
 * Schedule-matched punch from the station's loaded day: today's roster entry or active contract shift pattern (plus
 * an overnight open shift's clock-out, holidays and full-day leave) decide whether `roster_entry` is written. If the
 * person is not scheduled today, nothing is written and the plan says why.
 */
export const planPunch = (
	station: Station,
	employment: StationEmployment,
	kind: 'FACE' | 'MANUAL',
	nowMs: number
): PunchPlan => {
	const workDate = stationDay(station.timeZone, nowMs);
	const yesterday = String(addDays(workDate, -1));
	const own = station.roster.filter((row) => row.employment_id === employment.id);
	const today = own.find((row) => row.work_date === workDate);
	const before = own.find((row) => row.work_date === yesterday);
	const resolution = resolveKioskSchedule({
		workDate,
		nowMs,
		employeeId: employment.employee_id,
		todayRoster: today ?? null,
		yesterdayRoster: before ?? null,
		replacedRoster: own.filter((row) => station.holidays.some((h) => h.replaces === row.work_date)),
		contractTerms: station.terms.filter((t) => t.employment_id === employment.id),
		patternsById: station.patterns,
		shiftsById: station.shifts,
		holidays: station.holidays,
		leaves: station.leaves.filter((l) => l.employment_id === employment.id)
	});

	if (resolution._tag === 'not_scheduled')
		return {
			_tag: 'blocked',
			punch: {
				status: 'blocked',
				kind,
				reason: 'notScheduled',
				scheduleReason: resolution.reason,
				detail: resolution.detail
			}
		};

	const target = resolution._tag === 'close_overnight' ? before : today;
	const intervals = target?.actual_worked_intervals ?? [];
	const last = intervals.at(-1);
	const lastPunch = last == null ? undefined : Date.parse(last.end ?? last.start);
	if (lastPunch != null && Number.isFinite(lastPunch)) {
		const elapsed = nowMs - lastPunch;
		if (elapsed >= 0 && elapsed < PUNCH_COOLDOWN_MS)
			return {
				_tag: 'blocked',
				punch: {
					status: 'blocked',
					kind,
					reason: 'cooldown',
					retryAfterMs: PUNCH_COOLDOWN_MS - elapsed
				}
			};
	}

	const time = Instant.fromEpochMillis(nowMs);
	const closeLast = (): Interval[] =>
		intervals.map((interval, index) =>
			index === intervals.length - 1 ? { ...interval, end: time } : interval
		);

	if (resolution._tag === 'close_overnight' && before !== undefined)
		return {
			_tag: 'update',
			input: {
				target: { id: before.id, revision: before.revision },
				set: { actual_worked_intervals: closeLast() }
			},
			punch: { status: 'out', kind, time, shiftLabel: resolution.shiftLabel, source: 'roster' }
		};
	if (resolution._tag !== 'scheduled')
		return { _tag: 'blocked', punch: { status: 'blocked', kind, reason: 'refused' } };

	if (today === undefined) {
		const shift = station.shifts.get(resolution.shift.id);
		return {
			_tag: 'create',
			input: {
				employment_id: employment.id,
				work_date: PlainDate.unsafe(workDate),
				...(shift === undefined ? {} : { shift_definition_id: shift.id }),
				actual_worked_intervals: [{ start: time, end: null }]
			},
			punch: {
				status: 'in',
				kind,
				time,
				shiftLabel: resolution.shiftLabel,
				source: resolution.source
			}
		};
	}

	const arriving = intervals.length === 0 || last?.end != null;
	return {
		_tag: 'update',
		input: {
			target: { id: today.id, revision: today.revision },
			set: {
				actual_worked_intervals: arriving ? [...intervals, { start: time, end: null }] : closeLast()
			}
		},
		punch: {
			status: arriving ? 'in' : 'out',
			kind,
			time,
			shiftLabel: resolution.shiftLabel,
			source: resolution.source
		}
	};
};

/**
 * Record a punch for a stint of the station's employer: plan it from the loaded day, then write it once. Success is
 * the write's acceptance; nothing is read back.
 */
export const punchWork = Effect.fnUntraced(function* (
	ctx: Pick<PageContext, 'act'>,
	station: Station,
	employmentId: Id<'employment'>,
	kind: 'FACE' | 'MANUAL'
) {
	const employment = station.employments.find((row) => row.id === employmentId);
	if (employment === undefined)
		return yield* Effect.fail(
			new PunchUnavailable({
				message: 'Assign the person to this legal employer before recording attendance.'
			})
		);
	const plan = planPunch(station, employment, kind, yield* Clock.currentTimeMillis);
	if (plan._tag === 'blocked') return plan.punch;
	const outcome =
		plan._tag === 'create'
			? yield* ctx.act({ 'roster_entry.create': [plan.input] })
			: yield* ctx.act({ 'roster_entry.update': [plan.input] });
	if (outcome.kind === 'committed') return plan.punch;
	return {
		status: 'blocked',
		kind,
		reason: pending(outcome) ? 'pendingApproval' : 'refused'
	} satisfies PunchResult;
});
