import { DateTime } from 'effect';
import type { Instant, PlainDate } from '@norbital-ai/fuselage';
import { model } from '@norbital-ai/fuselage';
import { epochMs } from '../../../service/pool/+service.ts';
import { toInstant } from '../../../service/pool/io.ts';
import { DAYS, normalizeSkill, type Point } from '../../../service/matching/+service.ts';

const dayAfter = (day: PlainDate, zone: string): Instant =>
	toInstant(
		DateTime.add(DateTime.makeZonedUnsafe(day, { timeZone: zone, adjustForTimeZone: true }), {
			days: 1
		})
	);

/** Five decimals (about a metre): finer GPS digits are jitter, not movement. */
const rounded = (p: Point): Point => ({
	lat: Math.round(p.lat * 1e5) / 1e5,
	lng: Math.round(p.lng * 1e5) / 1e5
});

/**
 * Store a reported GPS fix to five decimals and stamp `last_location_at` (a stationary provider's
 * liveness report refreshes the stamp alone); clearing the fix clears the stamp.
 */
const withLocationStamp = <S extends { readonly last_location?: Point | null }>(
	set: S,
	now: Instant
) =>
	set.last_location === undefined
		? set
		: set.last_location === null
			? { ...set, last_location_at: null }
			: { ...set, last_location: rounded(set.last_location), last_location_at: now };

const cleanSkills = (skills: readonly string[]): string[] => [
	...new Set(skills.map(normalizeSkill).filter((s) => s !== ''))
];

/**
 * A service provider who fulfills appointments: runtime skills, working days and hours, base
 * location for planned travel, and last GPS position for live ETA tracking.
 */
export default model('providers', {
	description: 'models.providers.description',
	icon: 'lucide:user-round-check',
	record_label: 'record.name',
	fields: {
		name: { kind: 'text', max: 160 },
		phone: { kind: 'text', format: 'phone' },
		email: { kind: 'text', format: 'email', optional: true },
		user: { kind: 'ref', to: 'sys_user', optional: true, on_delete: 'set_null' },
		skills: { kind: 'text', max: 80, many: true },
		home_location: { kind: 'point', optional: true },
		work_days: { kind: 'enum', values: DAYS, many: true },
		day_start: { kind: 'time' },
		day_end: { kind: 'time' },
		status: {
			kind: 'state',
			initial: 'active',
			states: { active: { to: ['inactive'] }, inactive: { to: ['active'] } }
		},
		inactive_since: { kind: 'date', optional: true },
		last_location: { kind: 'point', optional: true },
		last_location_at: { kind: 'instant', optional: true }
	},
	constraints: {
		one_user: { unique: ['user'] },
		hours: { check: { day_end: { gt: { field: 'day_start' } } } }
	},
	indexes: { find: { text: ['name', 'phone', 'email'] } },
	queries: {
		default: 'all',
		board: { fields: ['name', 'skills', 'status'] },
		/** What matching asks of a provider: a position ping moves none of it, so a plan stands while Google is asked. */
		matching: {
			fields: ['name', 'skills', 'home_location', 'work_days', 'day_start', 'day_end', 'status']
		},
		customer: { fields: ['name', 'skills'] },
		provider: { fields: { exclude: ['home_location', 'inactive_since'] } }
	},
	create: {
		fields: { exclude: ['last_location_at'] },
		transform: function* (changes, ctx) {
			return changes.map(({ set }) =>
				withLocationStamp({ ...set, skills: cleanSkills(set.skills) }, ctx.now)
			);
		}
	},
	update: {
		fields: { exclude: ['last_location_at'] },
		transform: function* (changes, ctx) {
			const deactivating = changes.flatMap(({ before, set, after }, row) =>
				before.status === 'active' && set.status === 'inactive'
					? [
							{
								row,
								id: before.id,
								name: after.name,
								after:
									after.inactive_since === null ? ctx.now : dayAfter(after.inactive_since, ctx.tz)
							}
						]
					: []
			);
			const [firstDeactivating] = deactivating;
			if (firstDeactivating !== undefined) {
				const minAfter = deactivating.reduce(
					(acc, d) => (epochMs(d.after) < epochMs(acc) ? d.after : acc),
					firstDeactivating.after
				);
				const { rows: remaining } = yield* ctx.query.appointments({
					name: 'dispatch',
					as_of: 'write',
					where: {
						provider: { in: deactivating.map((d) => d.id) },
						status: { eq: 'scheduled' },
						slot: { overlaps: { start: minAfter, end: null } }
					},
					limit: 2000
				});
				for (const d of deactivating) {
					const cutoffMs = epochMs(d.after);
					const conflict = remaining.some(
						(a) => a.provider === d.id && (a.slot.end === null || epochMs(a.slot.end) > cutoffMs)
					);
					if (conflict)
						return yield* ctx.refuse('errors.provider_has_appointments', {
							row: d.row,
							field: 'status',
							values: { name: d.name }
						});
				}
			}
			return changes.map(({ before, set }) => {
				const reactivating = before.status === 'inactive' && set.status === 'active';
				return withLocationStamp(
					{
						...set,
						...(set.skills === undefined ? {} : { skills: cleanSkills(set.skills) }),
						...(reactivating && set.inactive_since === undefined ? { inactive_since: null } : {})
					},
					ctx.now
				);
			});
		}
	}
});
