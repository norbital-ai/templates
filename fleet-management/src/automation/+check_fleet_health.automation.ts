import { BigDecimal, DateTime, Duration, Effect, Option } from 'effect';
import {
	automation,
	msg,
	new_id,
	PlainDate,
	type Id,
	type Instant,
	type NoticeLink,
	type Point
} from '@norbital-ai/fuselage';
import { serviceKmDue, toDecimal } from '../lib/geo.js';

const OFFLINE_THRESHOLD = Duration.minutes(30);
const EXPIRY_LEAD_DAYS = 30;
const SERVICE_LEAD_DAYS = 14;
const ZERO = BigDecimal.fromBigInt(0n);

type VehicleOfflineUpdate = {
	readonly target: { readonly id: Id<'vehicles'>; readonly revision: number };
	readonly set: { readonly status: 'offline'; readonly current_speed_kmh: string };
};

type FleetAlertCreate = {
	readonly vehicle_id?: Id<'vehicles'>;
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
		const kmDue = serviceKmDue(vehicle.odometer_km, vehicle.next_service_km);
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
	openComplianceDrv: ReadonlySet<Id<'drivers'>>,
	today: PlainDate,
	expiryHorizon: PlainDate,
	now: Instant
): FleetAlertCreate[] {
	const alerts: FleetAlertCreate[] = [];
	for (const drv of drivers) {
		if (drv.license_expiry === null || openComplianceDrv.has(drv.id)) continue;
		if (drv.license_expiry > expiryHorizon) continue;
		const expired = drv.license_expiry < today;
		alerts.push({
			driver_id: drv.id,
			alert_type: 'compliance_expiry',
			severity: expired ? 'critical' : 'warning',
			recorded_at: now,
			summary: `Driver ${drv.full_name} (${drv.employee_code}) license ${expired ? 'expired' : 'expiring'} ${drv.license_expiry}.`
		});
	}
	return alerts;
}

type Found = {
	readonly vehicleUpdates: readonly VehicleOfflineUpdate[];
	readonly offlineAlerts: readonly FleetAlertCreate[];
	readonly complianceAlerts: readonly FleetAlertCreate[];
	readonly maintenanceAlerts: readonly FleetAlertCreate[];
};

type Totals = {
	readonly checked_vehicles: number;
	readonly marked_offline: number;
	readonly compliance_alerts: number;
	readonly maintenance_alerts: number;
	readonly alerts_created: number;
};

const NONE: Found = {
	vehicleUpdates: [],
	offlineAlerts: [],
	complianceAlerts: [],
	maintenanceAlerts: []
};

const ZERO_TOTALS: Totals = {
	checked_vehicles: 0,
	marked_offline: 0,
	compliance_alerts: 0,
	maintenance_alerts: 0,
	alerts_created: 0
};

export default automation({
	description: 'automations.check_fleet_health.description',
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
		// the moment a vehicle comes due for service by distance (`service_due`, stored by its write transform), once:
		// not on every odometer change while it stays due
		{
			model: 'vehicles',
			verbs: ['create', 'update'],
			where: { service_due: { eq: true } },
			enters: true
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
		const expiryHorizon = PlainDate.addDays(ctx.today, EXPIRY_LEAD_DAYS);
		const serviceHorizon = PlainDate.addDays(ctx.today, SERVICE_LEAD_DAYS);

		const identified = (alert: FleetAlertCreate) => ({ id: new_id('fleet_alerts'), ...alert });
		/** What a notice opens: its one alert, or the board that lists them all. */
		const linkOf = (alerts: readonly ReturnType<typeof identified>[]): NoticeLink => {
			const [only, ...others] = alerts;
			return only !== undefined && others.length === 0
				? { model: 'fleet_alerts', id: only.id }
				: { path: '/app/operations/board' };
		};

		/** Writes one pass's offline marks and new alerts in one act, notifies dispatchers, and counts them. */
		const commit = Effect.fnUntraced(function* (checked: number, found: Found) {
			const { vehicleUpdates } = found;
			const offlineAlerts = found.offlineAlerts.map(identified);
			const complianceAlerts = found.complianceAlerts.map(identified);
			const maintenanceAlerts = found.maintenanceAlerts.map(identified);
			const newAlerts = [...offlineAlerts, ...complianceAlerts, ...maintenanceAlerts];
			if (vehicleUpdates.length > 0 || newAlerts.length > 0) {
				yield* ctx.act({
					...(vehicleUpdates.length > 0 ? { 'vehicles.update': vehicleUpdates } : {}),
					...(newAlerts.length > 0 ? { 'fleet_alerts.create': newAlerts } : {})
				});
			}

			if (offlineAlerts.length > 0) {
				const vehicleKey = offlineAlerts
					.map((a) => a.vehicle_id ?? '')
					.sort()
					.join(',');
				yield* ctx.notify({
					title: msg('notifications.fleet_offline.title', { count: offlineAlerts.length }),
					description: msg('notifications.fleet_offline.description', {
						summary: offlineAlerts
							.slice(0, 3)
							.map((a) => a.summary)
							.join(' · ')
					}),
					to: [{ policy: 'fleet_operations' }],
					link: linkOf(offlineAlerts),
					once: `fleet-offline:${ctx.today}:${vehicleKey}`
				});
			}

			const dueItems = [...complianceAlerts, ...maintenanceAlerts];
			if (dueItems.length > 0) {
				const itemKey = dueItems
					.map((a) => `${a.alert_type}:${a.vehicle_id ?? ''}:${a.driver_id ?? ''}`)
					.sort()
					.join(',');
				yield* ctx.notify({
					title: msg('notifications.fleet_compliance.title', { count: dueItems.length }),
					description: msg('notifications.fleet_compliance.description', {
						summary: dueItems
							.slice(0, 3)
							.map((a) => a.summary)
							.join(' · ')
					}),
					to: [{ policy: 'fleet_operations' }],
					link: linkOf(dueItems),
					once: `fleet-compliance:${ctx.today}:${itemKey}`
				});
			}

			const totals: Totals = {
				checked_vehicles: checked,
				marked_offline: vehicleUpdates.length,
				compliance_alerts: complianceAlerts.length,
				maintenance_alerts: maintenanceAlerts.length,
				alerts_created: newAlerts.length
			};
			return totals;
		});
		const add = (a: Totals, b: Totals): Totals => ({
			checked_vehicles: a.checked_vehicles + b.checked_vehicles,
			marked_offline: a.marked_offline + b.marked_offline,
			compliance_alerts: a.compliance_alerts + b.compliance_alerts,
			maintenance_alerts: a.maintenance_alerts + b.maintenance_alerts,
			alerts_created: a.alerts_created + b.alerts_created
		});

		const trigger = ctx.trigger;

		if (trigger.kind === 'system' && trigger.cause === 'time') {
			if (trigger.model === 'drivers') {
				const ids = trigger.records;
				if (ids.length === 0) return ZERO_TOTALS;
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
					fleet_alerts: {
						where: {
							driver_id: { in: ids },
							alert_type: { eq: 'compliance_expiry' },
							status: { in: ['open', 'acknowledged'] }
						},
						aggregate: { by: 'driver_id' },
						limit: ids.length
					}
				});
				const openComplianceDrv = new Set(
					loaded.fleet_alerts.rows.flatMap((a) =>
						a.key.driver_id === null ? [] : [a.key.driver_id]
					)
				);
				return yield* commit(0, {
					...NONE,
					complianceAlerts: evaluateDriverCompliance(
						loaded.drivers.rows,
						openComplianceDrv,
						ctx.today,
						expiryHorizon,
						ctx.now
					)
				});
			}
			const ids = trigger.records;
			if (ids.length === 0) return ZERO_TOTALS;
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
							aggregate: { by: 'vehicle_id' },
							limit: ids.length
						}
					});
					const openOffline = new Set(
						loaded.fleet_alerts.rows.flatMap((a) =>
							a.key.vehicle_id === null ? [] : [a.key.vehicle_id]
						)
					);
					const res = yield* evaluateHeartbeats(loaded.vehicles.rows, openOffline, nowDt, ctx.now);
					return yield* commit(loaded.vehicles.rows.length, { ...NONE, ...res });
				}
				case 'next_service_date': {
					const loaded = yield* ctx.query({
						vehicles: {
							where: { id: { in: ids } },
							fields: ['registration_no', 'odometer_km', 'next_service_km', 'next_service_date'],
							limit: ids.length
						},
						fleet_alerts: {
							where: {
								vehicle_id: { in: ids },
								alert_type: { eq: 'maintenance_due' },
								status: { in: ['open', 'acknowledged'] }
							},
							aggregate: { by: 'vehicle_id' },
							limit: ids.length
						}
					});
					const openMaintenance = new Set(
						loaded.fleet_alerts.rows.flatMap((a) =>
							a.key.vehicle_id === null ? [] : [a.key.vehicle_id]
						)
					);
					return yield* commit(loaded.vehicles.rows.length, {
						...NONE,
						maintenanceAlerts: evaluateVehicleMaintenance(
							loaded.vehicles.rows,
							openMaintenance,
							ctx.today,
							serviceHorizon,
							ctx.now
						)
					});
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
							aggregate: { by: 'vehicle_id' },
							limit: ids.length
						}
					});
					const openComplianceVeh = new Set(
						loaded.fleet_alerts.rows.flatMap((a) =>
							a.key.vehicle_id === null ? [] : [a.key.vehicle_id]
						)
					);
					return yield* commit(loaded.vehicles.rows.length, {
						...NONE,
						complianceAlerts: evaluateVehicleCompliance(
							loaded.vehicles.rows,
							openComplianceVeh,
							ctx.today,
							expiryHorizon,
							ctx.now
						)
					});
				}
			}
		}

		/** One sweep batch of vehicles: its open alerts read by id, so a large fleet never truncates the dedupe set. */
		const sweepVehicles = Effect.fnUntraced(function* (
			vehicles: readonly (HeartbeatVehicle & ComplianceVehicle & MaintenanceVehicle)[]
		) {
			const ids = vehicles.map((v) => v.id);
			const open = yield* ctx.query({
				fleet_alerts: {
					where: {
						vehicle_id: { in: ids },
						status: { in: ['open', 'acknowledged'] },
						or: [
							{ alert_type: { in: ['offline', 'maintenance_due'] } },
							{ alert_type: { eq: 'compliance_expiry' }, driver_id: { is_null: true } }
						]
					},
					aggregate: { by: ['vehicle_id', 'alert_type'] },
					// at most one bucket per vehicle and type
					limit: ids.length * 3
				}
			});
			const openOf = (type: 'offline' | 'compliance_expiry' | 'maintenance_due') =>
				new Set(
					open.fleet_alerts.rows.flatMap((a) =>
						a.key.alert_type === type && a.key.vehicle_id !== null ? [a.key.vehicle_id] : []
					)
				);
			const hb = yield* evaluateHeartbeats(vehicles, openOf('offline'), nowDt, ctx.now);
			return yield* commit(vehicles.length, {
				...hb,
				complianceAlerts: evaluateVehicleCompliance(
					vehicles,
					openOf('compliance_expiry'),
					ctx.today,
					expiryHorizon,
					ctx.now
				),
				maintenanceAlerts: evaluateVehicleMaintenance(
					vehicles,
					openOf('maintenance_due'),
					ctx.today,
					serviceHorizon,
					ctx.now
				)
			});
		});

		/** One sweep batch of drivers with their open licence alerts read by id. */
		const sweepDrivers = Effect.fnUntraced(function* (drivers: readonly DriverComplianceRow[]) {
			const ids = drivers.map((d) => d.id);
			const open = yield* ctx.query({
				fleet_alerts: {
					where: {
						driver_id: { in: ids },
						alert_type: { eq: 'compliance_expiry' },
						status: { in: ['open', 'acknowledged'] }
					},
					aggregate: { by: 'driver_id' },
					limit: ids.length
				}
			});
			const openComplianceDrv = new Set(
				open.fleet_alerts.rows.flatMap((a) => (a.key.driver_id === null ? [] : [a.key.driver_id]))
			);
			return yield* commit(0, {
				...NONE,
				complianceAlerts: evaluateDriverCompliance(
					drivers,
					openComplianceDrv,
					ctx.today,
					expiryHorizon,
					ctx.now
				)
			});
		});

		if (trigger.kind === 'system' && trigger.cause === 'write' && !trigger.overflow) {
			const ids = trigger.records;
			if (ids.length === 0) return ZERO_TOTALS;
			const loaded = yield* ctx.query({
				vehicles: {
					where: { id: { in: ids }, next_service_km: { is_null: false } },
					fields: ['registration_no', 'odometer_km', 'next_service_km', 'next_service_date'],
					limit: ids.length
				},
				fleet_alerts: {
					where: {
						vehicle_id: { in: ids },
						alert_type: { eq: 'maintenance_due' },
						status: { in: ['open', 'acknowledged'] }
					},
					aggregate: { by: 'vehicle_id' },
					limit: ids.length
				}
			});
			const openMaintenance = new Set(
				loaded.fleet_alerts.rows.flatMap((a) =>
					a.key.vehicle_id === null ? [] : [a.key.vehicle_id]
				)
			);
			return yield* commit(loaded.vehicles.rows.length, {
				...NONE,
				maintenanceAlerts: evaluateVehicleMaintenance(
					loaded.vehicles.rows,
					openMaintenance,
					ctx.today,
					serviceHorizon,
					ctx.now
				)
			});
		}

		// A manual start, a seeded initial pass or an overflowing write burst: the whole fleet, batch by batch.
		const vehicleTotals = yield* ctx.query(
			{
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
					limit: 250
				}
			},
			function* (rows, { acc }) {
				return add(acc, yield* sweepVehicles(rows));
			},
			{ initial: ZERO_TOTALS }
		);
		return yield* ctx.query(
			{
				drivers: {
					where: {
						status: { eq: 'active' },
						license_expiry: { is_null: false, lte: expiryHorizon }
					},
					fields: ['employee_code', 'full_name', 'license_expiry'],
					limit: 250
				}
			},
			function* (rows, { acc }) {
				return add(acc, yield* sweepDrivers(rows));
			},
			{ initial: vehicleTotals }
		);
	}
});
