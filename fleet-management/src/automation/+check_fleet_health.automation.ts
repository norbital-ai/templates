import { BigDecimal, DateTime, Duration, Effect, Option } from 'effect';
import { automation } from '@norbital-ai/fuselage';
import { toDecimal } from '../lib/geo.js';

const OFFLINE_THRESHOLD = Duration.minutes(30);
const EXPIRY_LEAD_DAYS = 30;
const SERVICE_LEAD_DAYS = 14;
const SERVICE_LEAD_KM = BigDecimal.fromBigInt(500n);
const ZERO = BigDecimal.fromBigInt(0n);

function addDaysIso(isoDate: string, days: number): string {
	return DateTime.formatIsoDateUtc(
		DateTime.add(DateTime.makeUnsafe(`${isoDate}T00:00:00Z`), { days })
	);
}

export default automation({
	description:
		'Monitors active vehicles for stale GPS heartbeats (>30 min), upcoming/expired vehicle & driver compliance documents, and overdue preventive maintenance, raising deduplicated alerts and notifying dispatchers.',
	on: [{ cron: '0 7 * * *', rest: '24h' }],
	input: {},
	output: {
		kind: 'object',
		fields: {
			checked_vehicles: { kind: 'int' },
			marked_offline: { kind: 'int' },
			compliance_alerts: { kind: 'int' },
			maintenance_alerts: { kind: 'int' },
			alerts_created: { kind: 'int' }
		}
	},
	policies: ['fleet_automation'],
	concurrency: { max: 1 },
	run: function* (_input, ctx) {
		const loaded = yield* ctx.query({
			vehicles: {
				fields: [
					'revision',
					'registration_no',
					'transponder_id',
					'status',
					'driver_id',
					'odometer_km',
					'next_service_km',
					'next_service_date',
					'insurance_expiry',
					'road_tax_expiry',
					'inspection_expiry',
					'last_location',
					'last_ping_at'
				],
				order_by: { last_ping_at: 'asc' },
				limit: 500
			},
			drivers: {
				where: { status: { eq: 'active' }, license_expiry: { is_null: false } },
				fields: ['employee_code', 'full_name', 'license_expiry'],
				limit: 500
			},
			fleet_alerts: {
				where: {
					alert_type: { in: ['offline', 'compliance_expiry', 'maintenance_due'] },
					status: { in: ['open', 'acknowledged'] }
				},
				fields: ['vehicle_id', 'driver_id', 'alert_type', 'summary'],
				limit: 1000
			}
		});

		const nowDt = DateTime.makeUnsafe(ctx.now);
		const expiryHorizon = addDaysIso(ctx.today, EXPIRY_LEAD_DAYS);
		const serviceHorizon = addDaysIso(ctx.today, SERVICE_LEAD_DAYS);

		const openOffline = new Set(
			loaded.fleet_alerts.rows.filter((a) => a.alert_type === 'offline').map((a) => a.vehicle_id)
		);
		const openComplianceVeh = new Set(
			loaded.fleet_alerts.rows
				.filter((a) => a.alert_type === 'compliance_expiry' && a.driver_id == null)
				.map((a) => a.vehicle_id)
		);
		const openComplianceDrv = new Set(
			loaded.fleet_alerts.rows
				.filter((a) => a.alert_type === 'compliance_expiry' && a.driver_id != null)
				.map((a) => a.driver_id)
		);
		const openMaintenance = new Set(
			loaded.fleet_alerts.rows
				.filter((a) => a.alert_type === 'maintenance_due')
				.map((a) => a.vehicle_id)
		);

		const vehicleUpdates = [];
		const offlineAlerts = [];
		const complianceAlerts = [];
		const maintenanceAlerts = [];
		let next = Infinity;

		const vehicleByDriver = new Map<string, (typeof loaded.vehicles.rows)[number]>();
		for (const v of loaded.vehicles.rows) {
			if (v.driver_id != null && !vehicleByDriver.has(v.driver_id)) {
				vehicleByDriver.set(v.driver_id, v);
			}
		}

		for (const vehicle of loaded.vehicles.rows) {
			// 1. Stale GPS heartbeat check on active en_route / idle vehicles
			if (
				(vehicle.status === 'en_route' || vehicle.status === 'idle') &&
				vehicle.last_ping_at !== null
			) {
				const pingOpt = DateTime.make(vehicle.last_ping_at);
				if (Option.isNone(pingOpt)) {
					yield* Effect.logWarning('Skipping heartbeat check: invalid last_ping_at instant', {
						vehicle_id: vehicle.id,
						registration_no: vehicle.registration_no,
						last_ping_at: vehicle.last_ping_at
					});
				} else {
					const expires = DateTime.addDuration(pingOpt.value, OFFLINE_THRESHOLD);
					if (DateTime.isGreaterThan(expires, nowDt)) {
						next = Math.min(next, DateTime.toEpochMillis(expires));
					} else {
						const age = DateTime.distance(pingOpt.value, nowDt);
						const staleMinutes = Math.round(Duration.toMillis(age) / 60_000);
						vehicleUpdates.push({
							target: { id: vehicle.id, revision: vehicle.revision },
							set: { status: 'offline' as const, current_speed_kmh: '0.0' }
						});
						if (!openOffline.has(vehicle.id)) {
							offlineAlerts.push({
								vehicle_id: vehicle.id,
								...(vehicle.driver_id != null ? { driver_id: vehicle.driver_id } : {}),
								alert_type: 'offline' as const,
								severity: staleMinutes >= 90 ? ('critical' as const) : ('warning' as const),
								recorded_at: ctx.now,
								...(vehicle.last_location !== null ? { location: vehicle.last_location } : {}),
								summary: `${vehicle.registration_no} (${vehicle.transponder_id}) lost GPS signal for ${staleMinutes} min.`
							});
						}
					}
				}
			}

			// 2. Vehicle compliance expiries (insurance, road tax, statutory inspection)
			if (!openComplianceVeh.has(vehicle.id)) {
				const expiring: string[] = [];
				let anyExpired = false;
				const checkDoc = (label: string, date: string | null) => {
					if (date == null) return;
					if (date < ctx.today) {
						anyExpired = true;
						expiring.push(`${label} expired ${date}`);
					} else if (date <= expiryHorizon) {
						expiring.push(`${label} due ${date}`);
					}
				};
				checkDoc('Insurance', vehicle.insurance_expiry);
				checkDoc('Road tax', vehicle.road_tax_expiry);
				checkDoc('Inspection', vehicle.inspection_expiry);

				if (expiring.length > 0) {
					complianceAlerts.push({
						vehicle_id: vehicle.id,
						alert_type: 'compliance_expiry' as const,
						severity: anyExpired ? ('critical' as const) : ('warning' as const),
						recorded_at: ctx.now,
						summary: `${vehicle.registration_no} compliance: ${expiring.join('; ')}.`
					});
				}
			}

			// 3. Preventive maintenance due (odometer within 500 km or service date within 14 days)
			if (!openMaintenance.has(vehicle.id)) {
				const kmDue =
					vehicle.odometer_km != null &&
					vehicle.next_service_km != null &&
					BigDecimal.isGreaterThanOrEqualTo(
						BigDecimal.sum(toDecimal(vehicle.odometer_km, ZERO), SERVICE_LEAD_KM),
						toDecimal(vehicle.next_service_km, ZERO)
					);
				const dateDue =
					vehicle.next_service_date != null && vehicle.next_service_date <= serviceHorizon;
				if (kmDue || dateDue) {
					const overdue =
						(vehicle.odometer_km != null &&
							vehicle.next_service_km != null &&
							BigDecimal.isGreaterThanOrEqualTo(
								toDecimal(vehicle.odometer_km, ZERO),
								toDecimal(vehicle.next_service_km, ZERO)
							)) ||
						(vehicle.next_service_date != null && vehicle.next_service_date < ctx.today);
					const reasons = [
						...(kmDue ? [`odo ${vehicle.odometer_km}/${vehicle.next_service_km} km`] : []),
						...(dateDue ? [`service date ${vehicle.next_service_date}`] : [])
					];
					maintenanceAlerts.push({
						vehicle_id: vehicle.id,
						alert_type: 'maintenance_due' as const,
						severity: overdue ? ('critical' as const) : ('warning' as const),
						recorded_at: ctx.now,
						summary: `${vehicle.registration_no} preventive service due (${reasons.join(', ')}).`
					});
				}
			}
		}

		// 4. Active driver license expiry check (linked to assigned vehicle, else first fleet vehicle)
		const fallbackVehicle = loaded.vehicles.rows[0];
		if (fallbackVehicle !== undefined) {
			for (const drv of loaded.drivers.rows) {
				if (drv.license_expiry == null || openComplianceDrv.has(drv.id)) continue;
				if (drv.license_expiry <= expiryHorizon) {
					const expired = drv.license_expiry < ctx.today;
					const assigned = vehicleByDriver.get(drv.id) ?? fallbackVehicle;
					complianceAlerts.push({
						vehicle_id: assigned.id,
						driver_id: drv.id,
						alert_type: 'compliance_expiry' as const,
						severity: expired ? ('critical' as const) : ('warning' as const),
						recorded_at: ctx.now,
						summary: `Driver ${drv.full_name} (${drv.employee_code}) license ${expired ? 'expired' : 'expiring'} ${drv.license_expiry}.`
					});
				}
			}
		}

		const allNewAlerts = [...offlineAlerts, ...complianceAlerts, ...maintenanceAlerts];
		if (vehicleUpdates.length > 0 || allNewAlerts.length > 0) {
			yield* ctx.act({
				...(vehicleUpdates.length > 0 ? { 'vehicles.update': vehicleUpdates } : {}),
				...(allNewAlerts.length > 0 ? { 'fleet_alerts.create': allNewAlerts } : {})
			});
		}

		if (offlineAlerts.length > 0) {
			const vehicleKey = offlineAlerts
				.map((a) => a.vehicle_id)
				.sort()
				.join(',');
			yield* ctx.notify({
				title: `Fleet health: ${offlineAlerts.length} vehicle transponder(s) offline`,
				description: offlineAlerts
					.slice(0, 3)
					.map((a) => a.summary)
					.join(' · '),
				to: [{ policy: 'fleet_operations' }],
				once: `fleet-offline:${ctx.today}:${vehicleKey}`
			});
		}

		if (complianceAlerts.length > 0 || maintenanceAlerts.length > 0) {
			yield* ctx.notify({
				title: `Fleet compliance & service: ${complianceAlerts.length + maintenanceAlerts.length} item(s) due`,
				description: [...complianceAlerts, ...maintenanceAlerts]
					.slice(0, 3)
					.map((a) => a.summary)
					.join(' · '),
				to: [{ policy: 'fleet_operations' }],
				once: `fleet-compliance:${ctx.today}:${complianceAlerts.length}:${maintenanceAlerts.length}`
			});
		}

		if (Number.isFinite(next)) {
			yield* ctx.schedule(
				'check_fleet_health',
				{},
				{
					at: DateTime.formatIso(
						DateTime.makeUnsafe(Math.max(next, DateTime.toEpochMillis(nowDt) + 5 * 60_000))
					),
					key: 'fleet-health:deadline'
				}
			);
		}

		return {
			checked_vehicles: loaded.vehicles.rows.length,
			marked_offline: vehicleUpdates.length,
			compliance_alerts: complianceAlerts.length,
			maintenance_alerts: maintenanceAlerts.length,
			alerts_created: allNewAlerts.length
		};
	}
});
