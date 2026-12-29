import { DateTime, Effect } from 'effect';
import { model, type Id, type Instant, type WriteCtx } from '@norbital-ai/fuselage';
import {
	dayAlreadyConfirmed,
	deriveAppointmentCreate,
	deriveAppointmentTransition,
	type AppointmentStatus,
	type ShiftCheck
} from '../../../../service/appointment_state/+service.ts';
import { alertProviders } from '../../../../service/dispatch/io.ts';
import { epochMs } from '../../../../service/pool/+service.ts';
import { toInstant, toPlainDate, zoneClock } from '../../../../service/pool/io.ts';
import {
	closedSlot,
	DEFAULTS,
	legOf,
	normalizeSkill,
	refusal,
	type Point,
	type Refusal
} from '../../../../service/matching/+service.ts';

const WHY = {
	inactive: 'errors.provider.inactive',
	skill: 'errors.provider.skill',
	day: 'errors.provider.day',
	hours: 'errors.provider.hours',
	time_off: 'errors.provider.time_off',
	booked: 'errors.provider.booked'
} as const satisfies { readonly [R in Refusal]: string };

type CandidateRow = {
	readonly row: number;
	readonly id: Id<'appointments'>;
	readonly provider: Id<'providers'> | null;
	readonly slot: { readonly start: Instant; readonly end: Instant | null };
	readonly location: Point | null;
	readonly skill: string;
	readonly status: AppointmentStatus;
	readonly shift_check: ShiftCheck;
	readonly check: boolean;
};

const verifyAssignments = Effect.fnUntraced(function* (
	rows: readonly CandidateRow[],
	ctx: WriteCtx<'appointments'>
) {
	const touched = rows.flatMap((r) =>
		r.check && r.provider !== null && r.status !== 'cancelled' ? [r.provider] : []
	);
	if (touched.length === 0) return { sameDayConfirmed: new Set<number>() };
	const ids = [...new Set(touched)];
	const starts = rows.map((r) => epochMs(r.slot.start));
	const first = DateTime.subtract(DateTime.makeUnsafe(Math.min(...starts)), { days: 2 });
	const last = DateTime.add(DateTime.makeUnsafe(Math.max(...starts)), { days: 2 });
	const from = toInstant(first);
	const to = toInstant(last);
	const {
		scheduling_settings,
		providers,
		appointments: stored,
		provider_time_off: off
	} = yield* Effect.all(
		{
			scheduling_settings: ctx.query.scheduling_settings({
				name: 'default',
				as_of: 'write',
				limit: 1
			}),
			providers: ctx.query.providers({
				name: 'default',
				as_of: 'write',
				where: { id: { in: ids } },
				limit: ids.length + 1
			}),
			appointments: ctx.query.appointments({
				name: 'dispatch',
				as_of: 'write',
				where: {
					provider: { in: ids },
					status: { ne: 'cancelled' },
					slot: { overlaps: { start: from, end: to } }
				},
				limit: 2000
			}),
			provider_time_off: ctx.query.provider_time_off({
				name: 'row',
				as_of: 'write',
				where: {
					provider: { in: ids },
					period: {
						overlaps: {
							from: toPlainDate(DateTime.makeZonedUnsafe(first, { timeZone: ctx.tz })),
							to: toPlainDate(DateTime.makeZonedUnsafe(last, { timeZone: ctx.tz }))
						}
					}
				},
				limit: 1000
			})
		},
		{ concurrency: 'unbounded' }
	);
	if (stored.next !== null || off.next !== null)
		return yield* ctx.refuse('errors.schedule_too_large');
	const held = new Map<string, Omit<CandidateRow, 'row' | 'check' | 'skill'>>(
		stored.rows.map((a) => [a.id, a])
	);
	for (const r of rows)
		held.set(String(r.id), {
			id: r.id,
			provider: r.provider,
			slot: r.slot,
			location: r.location,
			status: r.status,
			shift_check: r.shift_check
		});
	const holds = {
		providers: providers.rows,
		busy: [...held.values()].flatMap((a) => {
			const slot = closedSlot(a.slot);
			return a.provider === null || a.status === 'cancelled' || slot === null
				? []
				: [
						{
							kind: 'assigned' as const,
							id: a.id,
							provider: a.provider,
							slot,
							location: a.location
						}
					];
		}),
		off: off.rows,
		bufferMinutes: scheduling_settings.rows[0]?.buffer_minutes ?? DEFAULTS.buffer_minutes
	};
	const day = (instant: string) =>
		DateTime.formatIsoDate(DateTime.makeZonedUnsafe(instant, { timeZone: ctx.tz }));
	const legs = [
		...new Set(
			rows.flatMap((r) =>
				!r.check || r.provider === null || r.status === 'cancelled'
					? []
					: holds.busy.flatMap((b) =>
							b.provider !== r.provider || b.id === r.id || day(b.slot.start) !== day(r.slot.start)
								? []
								: [legOf(b.location, r.location), legOf(r.location, b.location)].flatMap(
										(leg) => leg ?? []
									)
						)
			)
		)
	];
	const drive =
		legs.length === 0
			? []
			: (yield* ctx.query.drive_times({
					name: 'default',
					as_of: 'write',
					where: { leg: { in: legs } },
					limit: legs.length
				})).rows;
	const pool = { ...holds, drive: new Map(drive.map((d) => [d.leg, d.minutes])) };
	const confirmedRows = new Set<number>();
	for (const r of rows) {
		if (!r.check || r.provider === null || r.status === 'cancelled') continue;
		const p = pool.providers.find((x) => x.id === r.provider);
		if (p === undefined)
			return yield* ctx.refuse(WHY.inactive, {
				field: 'provider',
				row: r.row,
				values: { name: String(r.provider) }
			});
		const slot = closedSlot(r.slot);
		if (slot === null)
			return yield* ctx.refuse('errors.appointment_open_ended', { field: 'slot', row: r.row });
		const no = refusal(
			p,
			{ skill: r.skill, slot, location: r.location, appointment: r.id },
			pool,
			zoneClock(ctx.tz)
		);
		if (no !== null)
			return yield* ctx.refuse(WHY[no], {
				field: 'provider',
				row: r.row,
				values: { name: p.name }
			});
		const targetDay = day(r.slot.start);
		const siblings = [...held.values()].filter(
			(a) => a.id !== r.id && a.provider === r.provider && day(a.slot.start) === targetDay
		);
		if (dayAlreadyConfirmed(siblings)) confirmedRows.add(r.row);
	}
	return { sameDayConfirmed: confirmedRows };
});

/**
 * One scheduled service occurrence held by at most one provider. Every write naming a provider or
 * moving a slot enforces hard eligibility (skill, working hours, time off, and travel buffer) and
 * resets shift/ETA state when the assigned provider changes.
 */
export default model('appointments', {
	description: 'models.appointments.description',
	icon: 'lucide:calendar-clock',
	record_label: 'record.number',
	fields: {
		number: { kind: 'seq', pattern: 'AP-{yyyy}-{00000}' },
		booking: { kind: 'ref', to: 'bookings', inverse: 'appointments', owned: true },
		provider: {
			kind: 'ref',
			to: 'providers',
			inverse: 'appointments',
			optional: true,
			on_delete: 'set_null'
		},
		unavailable_provider: {
			kind: 'ref',
			to: 'providers',
			optional: true,
			on_delete: 'set_null'
		},
		proposed_provider: {
			kind: 'ref',
			to: 'providers',
			optional: true,
			on_delete: 'set_null'
		},
		slot: { kind: 'period', of: 'instant' },
		address: { kind: 'text', max: 500 },
		location: { kind: 'point', optional: true },
		skill: { kind: 'text', max: 80 },
		status: {
			kind: 'state',
			initial: 'scheduled',
			states: {
				scheduled: { to: ['in_progress', 'cancelled'] },
				in_progress: { to: ['completed'], stamp: 'started_at' },
				completed: { stamp: 'completed_at' },
				cancelled: {}
			}
		},
		shift_check: {
			kind: 'enum',
			values: ['not_due', 'asked', 'confirmed', 'no_response', 'declined'],
			default: 'not_due'
		},
		shift_asked_at: { kind: 'instant', optional: true },
		eta_minutes: { kind: 'int', optional: true },
		eta_checked_at: { kind: 'instant', optional: true },
		attention: {
			kind: 'enum',
			values: ['none', 'unassigned', 'eta_risk', 'provider_inactive', 'awaiting_approval'],
			default: 'none'
		},
		proposed_slot: { kind: 'period', of: 'instant', optional: true },
		started_at: { kind: 'instant', optional: true },
		completed_at: { kind: 'instant', optional: true },
		rating: { kind: 'int', min: 1, max: 5, optional: true },
		completion_notes: { kind: 'text', max: 2000, optional: true },
		late_cancellation: { kind: 'bool', default: false }
	},
	constraints: {
		under_way: {
			locked: { status: { eq: 'in_progress' } },
			except: ['status', 'completion_notes', 'completed_at', 'attention']
		},
		finished: { locked: { status: { in: ['completed', 'cancelled'] } }, except: ['rating'] },
		one_appointment_at_a_time: {
			no_overlap: 'slot',
			per: ['provider'],
			where: { status: { ne: 'cancelled' }, provider: { is_null: false } }
		}
	},
	indexes: {
		attention: { on: ['attention', 'shift_check'] },
		find: { text: ['number', 'address', 'provider', 'booking'] }
	},
	queries: {
		default: {
			fields: 'all',
			provider: 'all',
			unavailable_provider: 'all',
			booking: { fields: 'all', customer: 'all', service: 'all' },
			proposed_provider: { fields: ['name'] }
		},
		row: { fields: 'all' },
		dispatch: {
			fields: [
				'number',
				'booking',
				'provider',
				'slot',
				'location',
				'skill',
				'status',
				'shift_check',
				'attention',
				'proposed_provider',
				'proposed_slot'
			],
			booking: { fields: ['preference', 'customer'] }
		},
		/** What a shift check reads of a provider's day: a position ping moves none of it. */
		shift: {
			fields: ['number', 'provider', 'slot', 'status', 'shift_check', 'shift_asked_at'],
			provider: { fields: ['name', 'phone', 'user'] }
		},
		/** What an arrival check reads of an appointment and its provider's last position. */
		eta: {
			fields: ['number', 'booking', 'provider', 'slot', 'location', 'status', 'attention'],
			provider: { fields: ['name', 'last_location', 'last_location_at'] }
		},
		live: {
			fields: [
				'number',
				'booking',
				'provider',
				'slot',
				'address',
				'location',
				'status',
				'attention'
			],
			provider: { fields: ['last_location'] },
			booking: { fields: [], customer: { fields: ['name'] } }
		},
		customer: {
			fields: [
				'number',
				'booking',
				'provider',
				'slot',
				'address',
				'status',
				'eta_minutes',
				'rating',
				'completed_at'
			],
			provider: { fields: ['name'] },
			booking: {
				fields: ['number', 'customer', 'service', 'repeat', 'status', 'appointment_count'],
				customer: { fields: ['name'] },
				service: { fields: ['name', 'duration_minutes', 'description'] }
			}
		},
		provider: {
			fields: [
				'number',
				'booking',
				'provider',
				'slot',
				'address',
				'location',
				'skill',
				'status',
				'shift_check',
				'started_at',
				'completed_at',
				'completion_notes'
			],
			provider: { fields: ['name', 'phone', 'user'] },
			unavailable_provider: { fields: ['name'] },
			booking: {
				fields: ['number', 'service', 'customer', 'notes'],
				customer: { fields: ['name', 'email', 'phone', 'address'] },
				service: { fields: ['name', 'duration_minutes', 'description'] }
			}
		}
	},
	create: {
		fields: ['slot', 'address', 'location', 'skill', 'provider', 'attention'],
		transform: function* (changes, ctx) {
			const { sameDayConfirmed } = yield* verifyAssignments(
				changes.map(({ after }, row) => ({
					row,
					id: after.id,
					provider: after.provider ?? null,
					slot: after.slot,
					location: after.location ?? null,
					skill: normalizeSkill(after.skill),
					status: after.status ?? 'scheduled',
					shift_check: after.shift_check ?? 'not_due',
					check: after.provider != null
				})),
				ctx
			);
			return changes.map(({ set, after }, row) => {
				const derived = deriveAppointmentCreate(
					{
						provider: after.provider ?? null,
						attention: after.attention ?? 'none'
					},
					sameDayConfirmed.has(row)
				);
				return {
					...set,
					skill: normalizeSkill(after.skill),
					attention: derived.attention,
					...(derived.shift_check === 'confirmed' ? { shift_check: 'confirmed' as const } : {})
				};
			});
		},
		effect: function* (changes, ctx) {
			yield* alertProviders(
				changes.flatMap(({ after }) => (after.provider === null ? [] : [after.id])),
				ctx
			);
		}
	},
	update: {
		fields: { exclude: ['address', 'location', 'skill', 'started_at', 'completed_at'] },
		transform: function* (changes, ctx) {
			const rating = changes.findIndex(({ set }) => set.rating !== undefined);
			if (rating >= 0) {
				const rules = (yield* ctx.query.scheduling_settings({ name: 'default', limit: 1 })).rows[0];
				for (const [row, { before, set }] of changes.entries()) {
					if (set.rating === undefined) continue;
					if (
						!rules ||
						rules.rating_prompt === 'off' ||
						before.status !== 'completed' ||
						before.rating !== null ||
						set.rating === null ||
						before.completed_at === null ||
						epochMs(ctx.now) < epochMs(before.completed_at) + rules.rating_delay_hours * 3600000
					)
						return yield* ctx.refuse('errors.rating_unavailable', { row, field: 'rating' });
				}
			}
			const { sameDayConfirmed } = yield* verifyAssignments(
				changes.map(({ set, after }, row) => ({
					row,
					id: after.id,
					provider: after.provider ?? null,
					slot: after.slot,
					location: after.location ?? null,
					skill: after.skill,
					status: after.status,
					shift_check: after.shift_check,
					check: set.provider !== undefined || set.slot !== undefined
				})),
				ctx
			);
			const localDay = (instant: Instant) =>
				DateTime.formatIsoDate(DateTime.makeZonedUnsafe(instant, { timeZone: ctx.tz }));
			return changes.map(({ before, set, after }, row) =>
				deriveAppointmentTransition(before, set, {
					dayChanged:
						set.slot !== undefined && localDay(before.slot.start) !== localDay(after.slot.start),
					sameDayConfirmed: sameDayConfirmed.has(row)
				})
			);
		},
		effect: function* (changes, ctx) {
			yield* alertProviders(
				changes.flatMap((c) =>
					c.changed('provider', 'slot') && c.after.provider !== null ? [c.after.id] : []
				),
				ctx
			);
		}
	},
	erase: { fields: ['address', 'location', 'completion_notes'] }
});
