import { BigDecimal, DateTime, Duration, Effect, Option } from 'effect';
import { automation, PlainDate, type Id, type Instant, type Point } from '@norbital-ai/fuselage';
import { toDecimal } from '../lib/geo.js';

const OFFLINE_THRESHOLD = Duration.minutes(30);
const EXPIRY_LEAD_DAYS = 30;
const SERVICE_LEAD_DAYS = 14;
const SERVICE_LEAD_KM = BigDecimal.fromBigInt(500n);
const ZERO = BigDecimal.fromBigInt(0n);

type VehicleOfflineUpdate = {
	readonly target: { readonly id: Id<'vehicles'>; readonly revision: number };
	readonly set: { readonly status: 'offline'; readonly current_speed_kmh: string };
};

type FleetAlertCreate = {
	readonly vehicle_id: Id<'vehicles'>;
	readonly driver_id?: Id<'drivers'>;
	readonly alert_type: 'offline' | 'compliance_expiry' | 'maintenance_due';
	readonly severity: 'warning' | 'critical';
	readonly recorded_at: Instant;
	readonly location?: Point;
	readonly summary: string;
};

type HeartbeatVehicle = {
	readonly id: Id<'vehicles'>;
	readonly revision: number;
	readonly registration_no: string;
	readonly transponder_id: string;
	readonly status: string;
	readonly driver_id: Id<'drivers'> | null;
	readonly last_location: Point | null;
	readonly last_ping_at: Instant | null;
};

type ComplianceVehicle = {
	readonly id: Id<'vehicles'>;
	readonly registration_no: string;
	readonly insurance_expiry: PlainDate | null;
	readonly road_tax_expiry: PlainDate | null;
	readonly inspection_expiry: PlainDate | null;
};

type MaintenanceVehicle = {
	readonly id: Id<'vehicles'>;
	readonly registration_no: string;
	readonly odometer_km: string;
	readonly next_service_km: string | null;
	readonly next_service_date: PlainDate | null;
};

type DriverComplianceRow = {
	readonly id: Id<'drivers'>;
	readonly employee_code: string;
	readonly full_name: string;
	readonly license_expiry: PlainDate | null;
};

function addDays(day: PlainDate, days: number): PlainDate {
	return PlainDate.unsafe(
		DateTime.formatIsoDateUtc(DateTime.add(DateTime.makeUnsafe(`${day}T00:00:00Z`), { days }))
	);
}

const evaluateHeartbeats = Effect.fnUntraced(function* (
	vehicles: readonly HeartbeatVehicle[],
	openOffline: ReadonlySet<Id<'vehicles'>>,
	nowDt: DateTime.Utc,
	now: Instant
) {
	const vehicleUpdates: VehicleOfflineUpdate[] = [];
	const offlineAlerts: FleetAlertCreate[] = [];

	for (const vehicle of vehicles) {
		if (
			(vehicle.status !== 'en_route' && vehicle.status !== 'idle') ||
			vehicle.last_ping_at === null
		) {
			continue;
		}
		const pingOpt = DateTime.make(vehicle.last_ping_at);
		if (Option.isNone(pingOpt)) {
			yield* Effect.logWarning('Skipping heartbeat check: invalid last_ping_at instant', {
				vehicle_id: vehicle.id,
				registration_no: vehicle.registration_no,
				last_ping_at: vehicle.last_ping_at
			});
			continue;
		}
		const expires = DateTime.addDuration(pingOpt.value, OFFLINE_THRESHOLD);
		if (DateTime.isGreaterThan(expires, nowDt)) continue;

		const age = DateTime.distance(pingOpt.value, nowDt);
		const staleMinutes = Math.round(Duration.toMillis(age) / 60_000);
		vehicleUpdates.push({
			target: { id: vehicle.id, revision: vehicle.revision },
			set: { status: 'offline', current_speed_kmh: '0.0' }
		});
		if (!openOffline.has(vehicle.id)) {
			offlineAlerts.push({
				vehicle_id: vehicle.id,
				...(vehicle.driver_id !== null ? { driver_id: vehicle.driver_id } : {}),
				alert_type: 'offline',
				severity: staleMinutes >= 90 ? 'critical' : 'warning',
				recorded_at: now,
				...(vehicle.last_location !== null ? { location: vehicle.last_location } : {}),
				summary: `${vehicle.registration_no} (${vehicle.transponder_id}) lost GPS signal for ${staleMinutes} min.`
			});
		}
	}

	return { vehicleUpdates, offlineAlerts };
});

function evaluateVehicleCompliance(
	vehicles: readonly ComplianceVehicle[],
	openComplianceVeh: ReadonlySet<Id<'vehicles'>>,
	today: PlainDate,
	expiryHorizon: PlainDate,
	now: Instant
): FleetAlertCreate[] {
	const alerts: FleetAlertCreate[] = [];
	for (const vehicle of vehicles) {
		if (openComplianceVeh.has(vehicle.id)) continue;
		const expiring: string[] = [];
		let anyExpired = false;
		const checkDoc = (label: string, date: PlainDate | null) => {
			if (date === null) return;
			if (date < today) {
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
			alerts.push({
				vehicle_id: vehicle.id,
				alert_type: 'compliance_expiry',
				severity: anyExpired ? 'critical' : 'warning',
				recorded_at: now,
				summary: `${vehicle.registration_no} compliance: ${expiring.join('; ')}.`
			});
		}
	}
	return alerts;
}

function evaluateVehicleMaintenance(
	vehicles: readonly MaintenanceVehicle[],
	openMaintenance: ReadonlySet<Id<'vehicles'>>,
	today: PlainDate,
	serviceHorizon: PlainDate,
	now: Instant
): FleetAlertCreate[] {
	const alerts: FleetAlertCreate[] = [];
	for (const vehicle of vehicles) {
		if (openMaintenance.has(vehicle.id)) continue;
		const kmDue =
			vehicle.next_service_km !== null &&
			BigDecimal.isGreaterThanOrEqualTo(
				BigDecimal.sum(toDecimal(vehicle.odometer_km, ZERO), SERVICE_LEAD_KM),
				toDecimal(vehicle.next_service_km, ZERO)
			);
		const dateDue =
			vehicle.next_service_date !== null && vehicle.next_service_date <= serviceHorizon;
		if (!kmDue && !dateDue) continue;

		const overdue =
			(vehicle.next_service_km !== null &&
				BigDecimal.isGreaterThanOrEqualTo(
					toDecimal(vehicle.odometer_km, ZERO),
					toDecimal(vehicle.next_service_km, ZERO)
				)) ||
			(vehicle.next_service_date !== null && vehicle.next_service_date < today);
		const reasons = [
			...(kmDue ? [`odo ${vehicle.odometer_km}/${vehicle.next_service_km} km`] : []),
			...(dateDue ? [`service date ${vehicle.next_service_date}`] : [])
		];
		alerts.push({
			vehicle_id: vehicle.id,
			alert_type: 'maintenance_due',
			severity: overdue ? 'critical' : 'warning',
			recorded_at: now,
			summary: `${vehicle.registration_no} preventive service due (${reasons.join(', ')}).`
		});
	}
	return alerts;
}

function evaluateDriverCompliance(
	drivers: readonly DriverComplianceRow[],
	vehicleByDriver: ReadonlyMap<Id<'drivers'>, Id<'vehicles'>>,
	fallbackVehicleId: Id<'vehicles'> | undefined,
	openComplianceDrv: ReadonlySet<Id<'drivers'>>,
	today: PlainDate,
	expiryHorizon: PlainDate,
	now: Instant
): FleetAlertCreate[] {
	const alerts: FleetAlertCreate[] = [];
	for (const drv of drivers) {
		if (drv.license_expiry === null || openComplianceDrv.has(drv.id)) continue;
		if (drv.license_expiry > expiryHorizon) continue;
		const vehicleId = vehicleByDriver.get(drv.id) ?? fallbackVehicleId;
		if (vehicleId === undefined) continue;
		const expired = drv.license_expiry < today;
		alerts.push({
			vehicle_id: vehicleId,
			driver_id: drv.id,
			alert_type: 'compliance_expiry',
			severity: expired ? 'critical' : 'warning',
			recorded_at: now,
			summary: `Driver ${drv.full_name} (${drv.employee_code}) license ${expired ? 'expired' : 'expiring'} ${drv.license_expiry}.`
		});
	}
	return alerts;
}

export default automation({
	description:
		'Monitors active vehicles for stale GPS heartbeats (>30 min), upcoming/expired vehicle & driver compliance documents, and overdue preventive maintenance, raising deduplicated alerts and notifying dispatchers.',
	on: [
		{
			model: 'vehicles',
			at: 'last_ping_at',
			offset: '30min',
			grain: '5min',
			where: { status: { in: ['en_route', 'idle'] } }
		},
		{
			model: 'vehicles',
			at: 'next_service_date',
			offset: ['-14d', '1d'],
			time: '07:00'
		},
		{
			model: 'vehicles',
			at: 'insurance_expiry',
			offset: ['-30d', '1d'],
			time: '07:00'
		},
		{
			model: 'vehicles',
			at: 'road_tax_expiry',
			offset: ['-30d', '1d'],
			time: '07:00'
		},
		{
			model: 'vehicles',
			at: 'inspection_expiry',
			offset: ['-30d', '1d'],
			time: '07:00'
		},
		{
			model: 'vehicles',
			verbs: ['create', 'update'],
			changed: ['odometer_km', 'next_service_km'],
			where: { next_service_km: { is_null: false } }
		},
		{
			model: 'drivers',
			at: 'license_expiry',
			offset: ['-30d', '1d'],
			time: '07:00',
			where: { status: { eq: 'active' } }
		}
	],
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
		const nowDt = DateTime.makeUnsafe(ctx.now);
		const expiryHorizon = addDays(ctx.today, EXPIRY_LEAD_DAYS);
		const serviceHorizon = addDays(ctx.today, SERVICE_LEAD_DAYS);

		let checkedVehicles = 0;
		let vehicleUpdates: VehicleOfflineUpdate[] = [];
		let offlineAlerts: FleetAlertCreate[] = [];
		let complianceAlerts: FleetAlertCreate[] = [];
		let maintenanceAlerts: FleetAlertCreate[] = [];

		const trigger = ctx.trigger;

		if (trigger.kind === 'system' && trigger.cause === 'time') {
			if (trigger.model === 'vehicles') {
				const ids = trigger.records;
				if (ids.length > 0) {
					switch (trigger.field) {
						case 'last_ping_at': {
							const loaded = yield* ctx.query({
								vehicles: {
									where: { id: { in: ids }, status: { in: ['en_route', 'idle'] } },
									fields: [
										'revision',
										'registration_no',
										'transponder_id',
										'status',
										'driver_id',
										'last_location',
										'last_ping_at'
									],
									limit: ids.length
								},
								fleet_alerts: {
									where: {
										vehicle_id: { in: ids },
										alert_type: { eq: 'offline' },
										status: { in: ['open', 'acknowledged'] }
									},
									fields: ['vehicle_id'],
									limit: ids.length * 4
								}
							});
							checkedVehicles = loaded.vehicles.rows.length;
							const openOffline = new Set(loaded.fleet_alerts.rows.map((a) => a.vehicle_id));
							const res = yield* evaluateHeartbeats(
								loaded.vehicles.rows,
								openOffline,
								nowDt,
								ctx.now
							);
							vehicleUpdates = res.vehicleUpdates;
							offlineAlerts = res.offlineAlerts;
							break;
						}
						case 'next_service_date': {
							const loaded = yield* ctx.query({
								vehicles: {
									where: { id: { in: ids } },
									fields: [
										'registration_no',
										'odometer_km',
										'next_service_km',
										'next_service_date'
									],
									limit: ids.length
								},
								fleet_alerts: {
									where: {
										vehicle_id: { in: ids },
										alert_type: { eq: 'maintenance_due' },
										status: { in: ['open', 'acknowledged'] }
									},
									fields: ['vehicle_id'],
									limit: ids.length * 4
								}
							});
							checkedVehicles = loaded.vehicles.rows.length;
							const openMaintenance = new Set(loaded.fleet_alerts.rows.map((a) => a.vehicle_id));
							maintenanceAlerts = evaluateVehicleMaintenance(
								loaded.vehicles.rows,
								openMaintenance,
								ctx.today,
								serviceHorizon,
								ctx.now
							);
							break;
						}
						case 'insurance_expiry':
						case 'road_tax_expiry':
						case 'inspection_expiry': {
							const loaded = yield* ctx.query({
								vehicles: {
									where: { id: { in: ids } },
									fields: [
										'registration_no',
										'insurance_expiry',
										'road_tax_expiry',
										'inspection_expiry'
									],
									limit: ids.length
								},
								fleet_alerts: {
									where: {
										vehicle_id: { in: ids },
										alert_type: { eq: 'compliance_expiry' },
										driver_id: { is_null: true },
										status: { in: ['open', 'acknowledged'] }
									},
									fields: ['vehicle_id'],
									limit: ids.length * 4
								}
							});
							checkedVehicles = loaded.vehicles.rows.length;
							const openComplianceVeh = new Set(loaded.fleet_alerts.rows.map((a) => a.vehicle_id));
							complianceAlerts = evaluateVehicleCompliance(
								loaded.vehicles.rows,
								openComplianceVeh,
								ctx.today,
								expiryHorizon,
								ctx.now
							);
							break;
						}
					}
				}
			} else {
				const ids = trigger.records;
				if (ids.length > 0) {
					switch (trigger.field) {
						case 'license_expiry': {
							const loaded = yield* ctx.query({
								drivers: {
									where: {
										id: { in: ids },
										status: { eq: 'active' },
										license_expiry: { is_null: false }
									},
									fields: ['employee_code', 'full_name', 'license_expiry'],
									limit: ids.length
								},
								vehicles: {
									where: { driver_id: { in: ids } },
									fields: ['driver_id'],
									order_by: { last_ping_at: 'asc' },
									limit: ids.length * 4
								},
								fleet_alerts: {
									where: {
										driver_id: { in: ids },
										alert_type: { eq: 'compliance_expiry' },
										status: { in: ['open', 'acknowledged'] }
									},
									fields: ['driver_id'],
									limit: ids.length * 4
								}
							});
							const vehicleByDriver = new Map<Id<'drivers'>, Id<'vehicles'>>();
							for (const v of loaded.vehicles.rows) {
								if (v.driver_id !== null && !vehicleByDriver.has(v.driver_id)) {
									vehicleByDriver.set(v.driver_id, v.id);
								}
							}
							const needsFallback = loaded.drivers.rows.some((d) => !vehicleByDriver.has(d.id));
							let fallbackVehicleId = loaded.vehicles.rows[0]?.id;
							if (needsFallback && fallbackVehicleId === undefined) {
								const anyVeh = yield* ctx.query({
									vehicles: {
										fields: ['driver_id'],
										order_by: { last_ping_at: 'asc' },
										limit: 1
									}
								});
								fallbackVehicleId = anyVeh.vehicles.rows[0]?.id;
							}
							const openComplianceDrv = new Set<Id<'drivers'>>();
							for (const a of loaded.fleet_alerts.rows) {
								if (a.driver_id !== null) openComplianceDrv.add(a.driver_id);
							}
							complianceAlerts = evaluateDriverCompliance(
								loaded.drivers.rows,
								vehicleByDriver,
								fallbackVehicleId,
								openComplianceDrv,
								ctx.today,
								expiryHorizon,
								ctx.now
							);
							break;
						}
					}
				}
			}
		} else if (trigger.kind === 'system' && trigger.cause === 'write') {
			const scopedIds = trigger.overflow ? undefined : trigger.records;
			if (scopedIds === undefined || scopedIds.length > 0) {
				const loaded = yield* ctx.query({
					vehicles: {
						where:
							scopedIds !== undefined
								? { id: { in: scopedIds }, next_service_km: { is_null: false } }
								: { next_service_km: { is_null: false } },
						fields: ['registration_no', 'odometer_km', 'next_service_km', 'next_service_date'],
						limit: scopedIds !== undefined ? scopedIds.length : 500
					},
					fleet_alerts: {
						where: {
							...(scopedIds !== undefined ? { vehicle_id: { in: scopedIds } } : {}),
							alert_type: { eq: 'maintenance_due' },
							status: { in: ['open', 'acknowledged'] }
						},
						fields: ['vehicle_id'],
						limit: scopedIds !== undefined ? scopedIds.length * 4 : 1000
					}
				});
				checkedVehicles = loaded.vehicles.rows.length;
				const openMaintenance = new Set(loaded.fleet_alerts.rows.map((a) => a.vehicle_id));
				maintenanceAlerts = evaluateVehicleMaintenance(
					loaded.vehicles.rows,
					openMaintenance,
					ctx.today,
					serviceHorizon,
					ctx.now
				);
			}
		} else {
			// Manual start (`person`) or seeded initial pass (`schedule`): full fleet sweep.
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
					fields: ['vehicle_id', 'driver_id', 'alert_type'],
					limit: 1000
				}
			});
			checkedVehicles = loaded.vehicles.rows.length;

			const openOffline = new Set<Id<'vehicles'>>();
			const openComplianceVeh = new Set<Id<'vehicles'>>();
			const openComplianceDrv = new Set<Id<'drivers'>>();
			const openMaintenance = new Set<Id<'vehicles'>>();
			for (const a of loaded.fleet_alerts.rows) {
				if (a.alert_type === 'offline') openOffline.add(a.vehicle_id);
				else if (a.alert_type === 'compliance_expiry' && a.driver_id === null) {
					openComplianceVeh.add(a.vehicle_id);
				} else if (a.alert_type === 'compliance_expiry' && a.driver_id !== null) {
					openComplianceDrv.add(a.driver_id);
				} else if (a.alert_type === 'maintenance_due') {
					openMaintenance.add(a.vehicle_id);
				}
			}

			const vehicleByDriver = new Map<Id<'drivers'>, Id<'vehicles'>>();
			for (const v of loaded.vehicles.rows) {
				if (v.driver_id !== null && !vehicleByDriver.has(v.driver_id)) {
					vehicleByDriver.set(v.driver_id, v.id);
				}
			}

			const hb = yield* evaluateHeartbeats(loaded.vehicles.rows, openOffline, nowDt, ctx.now);
			vehicleUpdates = hb.vehicleUpdates;
			offlineAlerts = hb.offlineAlerts;
			complianceAlerts = [
				...evaluateVehicleCompliance(
					loaded.vehicles.rows,
					openComplianceVeh,
					ctx.today,
					expiryHorizon,
					ctx.now
				),
				...evaluateDriverCompliance(
					loaded.drivers.rows,
					vehicleByDriver,
					loaded.vehicles.rows[0]?.id,
					openComplianceDrv,
					ctx.today,
					expiryHorizon,
					ctx.now
				)
			];
			maintenanceAlerts = evaluateVehicleMaintenance(
				loaded.vehicles.rows,
				openMaintenance,
				ctx.today,
				serviceHorizon,
				ctx.now
			);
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
			const itemKey = [...complianceAlerts, ...maintenanceAlerts]
				.map((a) => `${a.alert_type}:${a.vehicle_id}:${a.driver_id ?? ''}`)
				.sort()
				.join(',');
			yield* ctx.notify({
				title: `Fleet compliance & service: ${complianceAlerts.length + maintenanceAlerts.length} item(s) due`,
				description: [...complianceAlerts, ...maintenanceAlerts]
					.slice(0, 3)
					.map((a) => a.summary)
					.join(' · '),
				to: [{ policy: 'fleet_operations' }],
				once: `fleet-compliance:${ctx.today}:${itemKey}`
			});
		}

		return {
			checked_vehicles: checkedVehicles,
			marked_offline: vehicleUpdates.length,
			compliance_alerts: complianceAlerts.length,
			maintenance_alerts: maintenanceAlerts.length,
			alerts_created: allNewAlerts.length
		};
	}
});
