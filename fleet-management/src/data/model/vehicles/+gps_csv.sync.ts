import { msg, sync, type Finding } from '@norbital-ai/fuselage';
import { caseVariants } from '../../../service/intake/+service.ts';
import { formatDecimal, roundCoord, type NormalizedFix } from '../../../service/geo/+service.ts';
import { foldTransponderFixes } from '../../../service/telemetry/+service.ts';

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
		const transponders = caseVariants(records.map((r) => r.transponder_id));
		const plates = caseVariants(records.map((r) => r.registration_no));
		const vehicles =
			transponders.length + plates.length === 0
				? { rows: [] }
				: yield* ctx.query.vehicles({
						name: 'row',
						where: {
							or: [{ transponder_id: { in: transponders } }, { registration_no: { in: plates } }]
						},
						limit: transponders.length + plates.length
					});
		const byTransponder = new Map(vehicles.rows.map((v) => [v.transponder_id.toUpperCase(), v]));
		const byReg = new Map(vehicles.rows.map((v) => [v.registration_no.toUpperCase(), v]));
		const vehByExactTransponder = new Map(vehicles.rows.map((v) => [v.transponder_id, v]));

		const findings: Finding[] = [];
		const fixes: NormalizedFix[] = [];

		for (const rec of records) {
			const vehicle =
				(rec.transponder_id
					? byTransponder.get(rec.transponder_id.trim().toUpperCase())
					: undefined) ??
				(rec.registration_no ? byReg.get(rec.registration_no.trim().toUpperCase()) : undefined);
			if (!vehicle) {
				const named = rec.transponder_id ?? rec.registration_no;
				findings.push({
					at: rec.$at,
					field: 'transponder_id',
					message:
						named == null
							? 'errors.gps_vehicle_blank'
							: msg('errors.gps_vehicle_unknown', { vehicle: named }),
					severity: 'warn'
				});
				continue;
			}
			if (rec.lat < -90 || rec.lat > 90 || rec.lng < -180 || rec.lng > 180) {
				findings.push({
					at: rec.$at,
					field: rec.lat < -90 || rec.lat > 90 ? 'lat' : 'lng',
					message: 'errors.gps_coordinates_range',
					severity: 'refuse'
				});
				continue;
			}
			if (rec.speed_kmh != null && rec.speed_kmh < 0) {
				findings.push({
					at: rec.$at,
					field: 'speed_kmh',
					message: 'errors.gps_speed_negative',
					severity: 'refuse'
				});
				continue;
			}
			if (rec.odometer_km != null && rec.odometer_km < 0) {
				findings.push({
					at: rec.$at,
					field: 'odometer_km',
					message: 'errors.gps_odometer_negative',
					severity: 'refuse'
				});
				continue;
			}
			if (rec.fuel_pct != null && (rec.fuel_pct < 0 || rec.fuel_pct > 100)) {
				findings.push({
					at: rec.$at,
					field: 'fuel_pct',
					message: 'errors.gps_fuel_range',
					severity: 'refuse'
				});
				continue;
			}
			const speed = rec.speed_kmh ?? 0;
			const heading = rec.heading_deg != null ? ((rec.heading_deg % 360) + 360) % 360 : null;
			fixes.push({
				transponder_id: vehicle.transponder_id,
				recorded_at: rec.recorded_at,
				location: { lat: roundCoord(rec.lat), lng: roundCoord(rec.lng) },
				speed_kmh: formatDecimal(speed, 1),
				heading_deg: heading !== null ? formatDecimal(heading, 1) : null,
				ignition_on: rec.ignition_on ?? speed > 1,
				odometer_km: rec.odometer_km != null ? formatDecimal(rec.odometer_km, 1) : null,
				fuel_pct: rec.fuel_pct != null ? formatDecimal(rec.fuel_pct, 1) : null
			});
		}

		const { byTransponder: folded } = foldTransponderFixes(fixes);
		const rows = [...folded.values()].flatMap((fix) => {
			const veh = vehByExactTransponder.get(fix.transponder_id);
			if (!veh) return [];
			return [
				{
					transponder_id: veh.transponder_id,
					registration_no: veh.registration_no,
					vehicle_name: veh.vehicle_name,
					last_location: fix.location,
					current_speed_kmh: fix.speed_kmh,
					...(fix.heading_deg !== null ? { heading_deg: fix.heading_deg } : {}),
					ignition_on: fix.ignition_on,
					...(fix.odometer_km !== null ? { odometer_km: fix.odometer_km } : {}),
					...(fix.fuel_pct !== null ? { fuel_pct: fix.fuel_pct } : {}),
					last_ping_at: fix.recorded_at
				}
			];
		});

		return { rows, findings };
	}
});
