import { BigDecimal, DateTime, Option } from 'effect';
import { sync } from '@norbital-ai/fuselage';
import {
	haversineMeters,
	normalizeTransponderPayload,
	parseInstant,
	toDecimal,
	type NormalizedFix
} from '../../../lib/geo.js';

const ZERO = BigDecimal.fromBigInt(0n);
const MIN_MOVEMENT_M = 50;
const MIN_SPEED_DELTA_KMH = 3;
const MIN_ODO_DELTA_KM = 0.5;
const MIN_FUEL_DELTA_PCT = 1;
const HEARTBEAT_WRITE_MS = 15 * 60_000;

/**
 * Synchronizes live GPS transponder positions from Traccar (`/api/positions`) or generic
 * telematics gateways directly onto `vehicles` snapshots — zero raw ping table bloat.
 * Polls external gateway BEFORE querying the workspace DB so quiet sources leave DBs asleep.
 */
export default sync('vehicles', 'transponder', {
	with: 'gps_transponder',
	policies: ['fleet_automation'],
	every: '5min',
	read: function* ({ cursor }, ctx) {
		const pollPath = ctx.configuration.poll_path || '/api/positions';
		const payload = yield* ctx.request({
			method: 'GET',
			path: pollPath,
			query: cursor ? { since: String(cursor) } : {},
			output: { kind: 'json' }
		});

		const fixes = normalizeTransponderPayload(payload, ctx.now);
		if (fixes.length === 0) {
			return { rows: [], cursor: cursor ?? null };
		}

		// Fold multiple fixes per transponder chronologically, preserving non-null readings & monotonic odometer.
		const sorted = [...fixes].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
		const byTransponder = new Map<string, NormalizedFix>();
		let maxInstant: DateTime.Utc | null =
			typeof cursor === 'string' ? Option.getOrNull(DateTime.make(cursor)) : null;

		for (const fix of sorted) {
			const fixDt = parseInstant(fix.recorded_at);
			if (fixDt !== null && (maxInstant === null || DateTime.isGreaterThan(fixDt, maxInstant))) {
				maxInstant = fixDt;
			}
			const prev = byTransponder.get(fix.transponder_id);
			if (!prev) {
				byTransponder.set(fix.transponder_id, fix);
				continue;
			}
			const prevOdo = prev.odometer_km != null ? toDecimal(prev.odometer_km, ZERO) : null;
			const nextOdo = fix.odometer_km != null ? toDecimal(fix.odometer_km, ZERO) : null;
			const mergedOdo =
				prevOdo != null && nextOdo != null
					? BigDecimal.isGreaterThan(prevOdo, nextOdo)
						? prev.odometer_km
						: fix.odometer_km
					: (fix.odometer_km ?? prev.odometer_km);
			byTransponder.set(fix.transponder_id, {
				...fix,
				heading_deg: fix.heading_deg ?? prev.heading_deg,
				fuel_pct: fix.fuel_pct ?? prev.fuel_pct,
				odometer_km: mergedOdo
			});
		}

		const transponderIds = [...byTransponder.keys()];
		const { vehicles } = yield* ctx.query({
			vehicles: {
				where: { transponder_id: { in: transponderIds } },
				fields: [
					'registration_no',
					'vehicle_name',
					'transponder_id',
					'status',
					'last_location',
					'current_speed_kmh',
					'heading_deg',
					'ignition_on',
					'odometer_km',
					'fuel_pct',
					'last_ping_at',
					'idle_since',
					'active_geofences',
					'service_due'
				],
				limit: transponderIds.length + 10
			}
		});

		const rows = [];
		for (const veh of vehicles.rows) {
			const fix = byTransponder.get(veh.transponder_id);
			if (!fix) continue;
			const prevDt = parseInstant(veh.last_ping_at);
			const fixDt = parseInstant(fix.recorded_at);
			if (prevDt !== null && fixDt !== null && !DateTime.isGreaterThan(fixDt, prevDt)) {
				continue;
			}

			// Suppress stationary / unchanged writes to minimize WAL, dead tuples, and sys_history growth.
			if (veh.last_location !== null && prevDt !== null && fixDt !== null) {
				const movedM = haversineMeters(veh.last_location, fix.location);
				const speedDelta = Math.abs(
					BigDecimal.toNumberUnsafe(toDecimal(fix.speed_kmh, ZERO)) -
						BigDecimal.toNumberUnsafe(toDecimal(veh.current_speed_kmh, ZERO))
				);
				const odoDelta =
					fix.odometer_km !== null
						? Math.abs(
								BigDecimal.toNumberUnsafe(toDecimal(fix.odometer_km, ZERO)) -
									BigDecimal.toNumberUnsafe(toDecimal(veh.odometer_km, ZERO))
							)
						: 0;
				const fuelDelta =
					fix.fuel_pct !== null && veh.fuel_pct !== null
						? Math.abs(
								BigDecimal.toNumberUnsafe(toDecimal(fix.fuel_pct, ZERO)) -
									BigDecimal.toNumberUnsafe(toDecimal(veh.fuel_pct, ZERO))
							)
						: 0;
				const elapsedMs = DateTime.toEpochMillis(fixDt) - DateTime.toEpochMillis(prevDt);
				const meaningfulChange =
					movedM >= MIN_MOVEMENT_M ||
					speedDelta >= MIN_SPEED_DELTA_KMH ||
					fix.ignition_on !== veh.ignition_on ||
					odoDelta >= MIN_ODO_DELTA_KM ||
					fuelDelta >= MIN_FUEL_DELTA_PCT;
				const needsActiveHeartbeat = fix.ignition_on && elapsedMs >= HEARTBEAT_WRITE_MS;
				if (!meaningfulChange && !needsActiveHeartbeat) {
					continue;
				}
			}

			rows.push({
				$id: veh.transponder_id,
				$version: fix.recorded_at,
				transponder_id: veh.transponder_id,
				registration_no: veh.registration_no,
				vehicle_name: veh.vehicle_name,
				status: veh.status,
				last_location: fix.location,
				current_speed_kmh: fix.speed_kmh,
				heading_deg: fix.heading_deg ?? veh.heading_deg,
				ignition_on: fix.ignition_on,
				odometer_km: fix.odometer_km ?? veh.odometer_km,
				fuel_pct: fix.fuel_pct ?? veh.fuel_pct,
				last_ping_at: fix.recorded_at,
				idle_since: veh.idle_since,
				active_geofences: [...veh.active_geofences],
				// the write transform rederives it from the odometer; carried so that rewrite stays within the sync's fields
				service_due: veh.service_due
			});
		}

		const nextCursor = maxInstant !== null ? DateTime.formatIso(maxInstant) : (cursor ?? null);
		return { rows, cursor: nextCursor };
	},
	write: function* (changes) {
		// Telemetry sync is inbound only; returning null per change keeps vehicle records editable locally.
		return changes.map(() => null);
	}
});
