import { BigDecimal } from 'effect';
import { sync, type Instant } from '@norbital-ai/fuselage';
import { formatDecimal, roundCoord, toDecimal } from '../../../lib/geo.js';

const ZERO = BigDecimal.fromBigInt(0n);

/**
 * Bulk GPS telemetry log import (CSV / XLSX) folding chronological fixes directly onto
 * existing `vehicles` snapshots without storing raw ping tables.
 */
export default sync('vehicles', 'gps_csv', {
	with: 'file',
	parser: ['csv', 'xlsx'],
	schema: {
		transponder_id: { kind: 'text', optional: true },
		registration_no: { kind: 'text', optional: true },
		recorded_at: { kind: 'instant' },
		lat: { kind: 'number' },
		lng: { kind: 'number' },
		speed_kmh: { kind: 'number', optional: true },
		heading_deg: { kind: 'number', optional: true },
		ignition_on: { kind: 'bool', optional: true },
		odometer_km: { kind: 'number', optional: true },
		fuel_pct: { kind: 'number', optional: true }
	},
	read: function* ({ records }, ctx) {
		// only the vehicles the file names, matched as written or in either case
		const spellings = (keys: readonly (string | null | undefined)[]) => [
			...new Set(
				keys.flatMap((k) => {
					const key = k?.trim() ?? '';
					return key === '' ? [] : [key, key.toUpperCase(), key.toLowerCase()];
				})
			)
		];
		const transponders = spellings(records.map((r) => r.transponder_id));
		const plates = spellings(records.map((r) => r.registration_no));
		const { vehicles } =
			transponders.length + plates.length === 0
				? { vehicles: { rows: [] } }
				: yield* ctx.query({
						vehicles: {
							where: {
								or: [{ transponder_id: { in: transponders } }, { registration_no: { in: plates } }]
							},
							fields: ['registration_no', 'vehicle_name', 'transponder_id'],
							limit: transponders.length + plates.length
						}
					});
		const byTransponder = new Map(vehicles.rows.map((v) => [v.transponder_id.toUpperCase(), v]));
		const byReg = new Map(vehicles.rows.map((v) => [v.registration_no.toUpperCase(), v]));

		const findings: Array<{
			readonly at: number;
			readonly field?: string;
			readonly message: string;
			readonly severity: 'warn' | 'refuse';
		}> = [];

		type ValidEntry = {
			readonly vehicle: (typeof vehicles.rows)[number];
			readonly recorded_at: Instant;
			readonly lat: number;
			readonly lng: number;
			readonly speed_kmh: string;
			readonly heading_deg: string | null;
			readonly ignition_on: boolean;
			readonly odometer_km: string | null;
			readonly fuel_pct: string | null;
		};

		const valid: ValidEntry[] = [];
		for (const rec of records) {
			const vehicle =
				(rec.transponder_id
					? byTransponder.get(rec.transponder_id.trim().toUpperCase())
					: undefined) ??
				(rec.registration_no ? byReg.get(rec.registration_no.trim().toUpperCase()) : undefined);
			if (!vehicle) {
				findings.push({
					at: rec.$at,
					field: 'transponder_id',
					message: `Unknown vehicle or transponder (${rec.transponder_id ?? rec.registration_no ?? 'blank'}).`,
					severity: 'warn'
				});
				continue;
			}
			if (rec.lat < -90 || rec.lat > 90 || rec.lng < -180 || rec.lng > 180) {
				findings.push({
					at: rec.$at,
					field: rec.lat < -90 || rec.lat > 90 ? 'lat' : 'lng',
					message: 'Coordinates out of WGS84 range.',
					severity: 'refuse'
				});
				continue;
			}
			if (rec.speed_kmh != null && rec.speed_kmh < 0) {
				findings.push({
					at: rec.$at,
					field: 'speed_kmh',
					message: 'Speed cannot be negative.',
					severity: 'refuse'
				});
				continue;
			}
			if (rec.odometer_km != null && rec.odometer_km < 0) {
				findings.push({
					at: rec.$at,
					field: 'odometer_km',
					message: 'Odometer reading cannot be negative.',
					severity: 'refuse'
				});
				continue;
			}
			if (rec.fuel_pct != null && (rec.fuel_pct < 0 || rec.fuel_pct > 100)) {
				findings.push({
					at: rec.$at,
					field: 'fuel_pct',
					message: 'Fuel percentage must be between 0 and 100.',
					severity: 'refuse'
				});
				continue;
			}
			const speed = rec.speed_kmh ?? 0;
			const heading = rec.heading_deg != null ? ((rec.heading_deg % 360) + 360) % 360 : null;
			valid.push({
				vehicle,
				recorded_at: rec.recorded_at,
				lat: rec.lat,
				lng: rec.lng,
				speed_kmh: formatDecimal(speed, 1),
				heading_deg: heading !== null ? formatDecimal(heading, 1) : null,
				ignition_on: rec.ignition_on ?? speed > 1,
				odometer_km: rec.odometer_km != null ? formatDecimal(rec.odometer_km, 1) : null,
				fuel_pct: rec.fuel_pct != null ? formatDecimal(rec.fuel_pct, 1) : null
			});
		}

		// Collapse chronologically per vehicle so each vehicle receives one merged snapshot update.
		valid.sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
		const latestByVehicle = new Map<string, ValidEntry>();
		for (const item of valid) {
			const prev = latestByVehicle.get(item.vehicle.transponder_id);
			if (!prev) {
				latestByVehicle.set(item.vehicle.transponder_id, item);
				continue;
			}
			const prevOdo = prev.odometer_km != null ? toDecimal(prev.odometer_km, ZERO) : null;
			const nextOdo = item.odometer_km != null ? toDecimal(item.odometer_km, ZERO) : null;
			const mergedOdo =
				prevOdo != null && nextOdo != null
					? BigDecimal.isGreaterThan(prevOdo, nextOdo)
						? prev.odometer_km
						: item.odometer_km
					: (item.odometer_km ?? prev.odometer_km);
			latestByVehicle.set(item.vehicle.transponder_id, {
				...item,
				heading_deg: item.heading_deg ?? prev.heading_deg,
				fuel_pct: item.fuel_pct ?? prev.fuel_pct,
				odometer_km: mergedOdo
			});
		}

		const rows = [...latestByVehicle.values()].map((item) => ({
			transponder_id: item.vehicle.transponder_id,
			registration_no: item.vehicle.registration_no,
			vehicle_name: item.vehicle.vehicle_name,
			last_location: { lat: roundCoord(item.lat), lng: roundCoord(item.lng) },
			current_speed_kmh: item.speed_kmh,
			...(item.heading_deg !== null ? { heading_deg: item.heading_deg } : {}),
			ignition_on: item.ignition_on,
			...(item.odometer_km !== null ? { odometer_km: item.odometer_km } : {}),
			...(item.fuel_pct !== null ? { fuel_pct: item.fuel_pct } : {}),
			last_ping_at: item.recorded_at
		}));

		return { rows, findings };
	}
});
