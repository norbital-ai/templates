import { DateTime, Duration, Effect } from 'effect';
import { automation, Instant, msg, new_id, PlainDate, type Id } from '@norbital-ai/fuselage';
import {
	evaluateDriverCompliance,
	evaluateHeartbeats,
	evaluateVehicleCompliance,
	evaluateVehicleMaintenance,
	EXPIRY_LEAD_DAYS,
	OFFLINE_THRESHOLD_MINUTES,
	SERVICE_LEAD_DAYS,
	type ComplianceVehicle,
	type DriverComplianceRow,
	type FleetAlertCreate,
	type HeartbeatVehicle,
	type MaintenanceVehicle,
	type VehicleOfflineUpdate
} from '../service/health/+service.ts';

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

type Odometers = { readonly [vehicle: string]: string };
const NO_ODOMETERS: Odometers = {};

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
			// the second looks again at vehicles whose first check met another one coming back
			offset: ['30min', '35min'],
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
	starters: ['fleet_operations', 'fleet_configuration'],
	concurrency: { max: 1 },
	run: function* (_input, ctx) {
		const nowDt = DateTime.makeUnsafe(ctx.now);
		const nowMs = DateTime.toEpochMillis(nowDt);
		const expiryHorizon = PlainDate.addDays(ctx.today, EXPIRY_LEAD_DAYS);
		const serviceHorizon = PlainDate.addDays(ctx.today, SERVICE_LEAD_DAYS);
		const silent = {
			status: { in: ['en_route', 'idle'] },
			last_ping_at: {
				lte: Instant.unsafe(
					DateTime.formatIso(
						DateTime.subtractDuration(nowDt, Duration.minutes(OFFLINE_THRESHOLD_MINUTES))
					)
				)
			}
		} as const;

		const identified = (alert: FleetAlertCreate) => ({ id: new_id('fleet_alerts'), ...alert });
		const linkOf = (alerts: readonly ReturnType<typeof identified>[]) => {
			const [only, ...others] = alerts;
			return only !== undefined && others.length === 0
				? { model: 'fleet_alerts' as const, id: only.id }
				: { path: '/app/operations/board' as const };
		};

		const commit = Effect.fnUntraced(function* (checked: number, found: Found) {
			const { vehicleUpdates } = found;
			const offlineAlerts = found.offlineAlerts.map(identified);
			const complianceAlerts = found.complianceAlerts.map(identified);
			const maintenanceAlerts = found.maintenanceAlerts.map(identified);
			const newAlerts = [...offlineAlerts, ...complianceAlerts, ...maintenanceAlerts];
			if (vehicleUpdates.length > 0 || newAlerts.length > 0) {
				yield* ctx.transaction([
					...(vehicleUpdates.length > 0 ? [ctx.update.vehicles(vehicleUpdates)] : []),
					...(newAlerts.length > 0 ? [ctx.create.fleet_alerts(newAlerts)] : [])
				]);
			}

			const dueItems = [...complianceAlerts, ...maintenanceAlerts];
			if (dueItems.length > 0) {
				const itemKey = dueItems
					.map((a) => `${a.alert_type}:${a.vehicle_id ?? ''}:${a.driver_id ?? ''}`)
					.sort()
					.join(',');
				yield* ctx.notify({
					title: msg(
						dueItems.length === 1
							? 'notifications.fleet_compliance.title_one'
							: 'notifications.fleet_compliance.title',
						{ count: dueItems.length }
					),
					description: msg('notifications.fleet_compliance.description', {
						summary: dueItems
							.slice(0, 3)
							.map((a) => a.summary)
							.join(' · ')
					}),
					to: [{ policy: 'fleet_operations' }, { policy: 'fleet_configuration' }],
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

		const commitSilent = Effect.fnUntraced(function* (
			checked: number,
			vehicles: readonly HeartbeatVehicle[],
			openOffline: ReadonlySet<HeartbeatVehicle['id']>
		) {
			const { invalidPings, ...found } = evaluateHeartbeats(vehicles, openOffline, nowMs, ctx.now);
			for (const bad of invalidPings) {
				yield* Effect.logWarning('Skipping heartbeat check: invalid last_ping_at instant', {
					vehicle_id: bad.id,
					registration_no: bad.registration_no,
					last_ping_at: bad.last_ping_at
				});
			}
			return yield* commit(checked, { ...NONE, ...found }).pipe(
				Effect.catchTag('ActConflict', () =>
					Effect.logWarning(
						'A vehicle came back while its silence was being recorded: none was marked offline by this check',
						{ vehicle_ids: vehicles.map((v) => v.id) }
					).pipe(Effect.as(ZERO_TOTALS))
				)
			);
		});

		/**
		 * The odometers of vehicles near a service by distance. A batched read holds its guard only for its own batch, so
		 * the pings that move an odometer afterwards do not stop the alert that quotes it.
		 */
		const readOdometers = (where: { readonly id?: { readonly in: readonly Id<'vehicles'>[] } }) =>
			ctx.query.vehicles(
				{ name: 'odometer', where: { ...where, service_due: { eq: true } } },
				function* (rows, { acc }) {
					return { ...acc, ...Object.fromEntries(rows.map((v) => [v.id, v.odometer_km])) };
				},
				{ initial: NO_ODOMETERS }
			);
		const withOdometer = (
			vehicles: readonly Omit<MaintenanceVehicle, 'odometer_km'>[],
			odometers: Odometers
		) => vehicles.map((v) => ({ ...v, odometer_km: odometers[v.id] ?? null }));

		const add = (a: Totals, b: Totals): Totals => ({
			checked_vehicles: a.checked_vehicles + b.checked_vehicles,
			marked_offline: a.marked_offline + b.marked_offline,
			compliance_alerts: a.compliance_alerts + b.compliance_alerts,
			maintenance_alerts: a.maintenance_alerts + b.maintenance_alerts,
			alerts_created: a.alerts_created + b.alerts_created
		});

		const openVehicleAlerts = (
			ids: readonly Id<'vehicles'>[],
			alert_type: 'offline' | 'compliance_expiry' | 'maintenance_due'
		) =>
			ctx.query
				.fleet_alerts({
					name: 'default',
					where: {
						vehicle_id: { in: ids },
						alert_type: { eq: alert_type },
						status: { in: ['open', 'acknowledged'] },
						...(alert_type === 'compliance_expiry' ? { driver_id: { is_null: true } } : {})
					},
					aggregate: { by: 'vehicle_id' },
					limit: ids.length
				})
				.pipe(
					Effect.map(
						(open) =>
							new Set(
								open.rows.flatMap((a) => (a.key.vehicle_id === null ? [] : [a.key.vehicle_id]))
							)
					)
				);

		const trigger = ctx.trigger;

		if (trigger.kind === 'system' && trigger.cause === 'time') {
			if (trigger.records.length === 0) return ZERO_TOTALS;
			if (trigger.model === 'drivers') {
				const driverIds = trigger.records;
				const loaded = yield* Effect.all(
					{
						drivers: ctx.query.drivers({
							name: 'roster',
							where: {
								id: { in: driverIds },
								status: { eq: 'active' },
								license_expiry: { is_null: false }
							},
							limit: driverIds.length
						}),
						fleet_alerts: ctx.query.fleet_alerts({
							name: 'default',
							where: {
								driver_id: { in: driverIds },
								alert_type: { eq: 'compliance_expiry' },
								status: { in: ['open', 'acknowledged'] }
							},
							aggregate: { by: 'driver_id' },
							limit: driverIds.length
						})
					},
					{ concurrency: 'unbounded' }
				);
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

			const vehicleIds = trigger.records;
			switch (trigger.field) {
				case 'last_ping_at': {
					const loaded = yield* Effect.all(
						{
							vehicles: ctx.query.vehicles({
								name: 'signal',
								where: { id: { in: vehicleIds }, ...silent },
								limit: vehicleIds.length
							}),
							open: openVehicleAlerts(vehicleIds, 'offline')
						},
						{ concurrency: 'unbounded' }
					);
					return yield* commitSilent(
						loaded.vehicles.rows.length,
						loaded.vehicles.rows,
						loaded.open
					);
				}
				case 'next_service_date': {
					const odometers = yield* readOdometers({ id: { in: vehicleIds } });
					const loaded = yield* Effect.all(
						{
							vehicles: ctx.query.vehicles({
								name: 'service',
								where: { id: { in: vehicleIds } },
								limit: vehicleIds.length
							}),
							open: openVehicleAlerts(vehicleIds, 'maintenance_due')
						},
						{ concurrency: 'unbounded' }
					);
					return yield* commit(loaded.vehicles.rows.length, {
						...NONE,
						maintenanceAlerts: evaluateVehicleMaintenance(
							withOdometer(loaded.vehicles.rows, odometers),
							loaded.open,
							ctx.today,
							serviceHorizon,
							ctx.now
						)
					});
				}
				case 'insurance_expiry':
				case 'road_tax_expiry':
				case 'inspection_expiry': {
					const loaded = yield* Effect.all(
						{
							vehicles: ctx.query.vehicles({
								name: 'documents',
								where: { id: { in: vehicleIds } },
								limit: vehicleIds.length
							}),
							open: openVehicleAlerts(vehicleIds, 'compliance_expiry')
						},
						{ concurrency: 'unbounded' }
					);
					return yield* commit(loaded.vehicles.rows.length, {
						...NONE,
						complianceAlerts: evaluateVehicleCompliance(
							loaded.vehicles.rows,
							loaded.open,
							ctx.today,
							expiryHorizon,
							ctx.now
						)
					});
				}
			}
		}

		if (trigger.kind === 'system' && trigger.cause === 'write' && !trigger.overflow) {
			const ids = trigger.changes.map(({ id }) => id);
			if (ids.length === 0) return ZERO_TOTALS;
			const odometers = yield* readOdometers({ id: { in: ids } });
			const loaded = yield* Effect.all(
				{
					vehicles: ctx.query.vehicles({
						name: 'service',
						where: { id: { in: ids }, next_service_km: { is_null: false } },
						limit: ids.length
					}),
					open: openVehicleAlerts(ids, 'maintenance_due')
				},
				{ concurrency: 'unbounded' }
			);
			return yield* commit(loaded.vehicles.rows.length, {
				...NONE,
				maintenanceAlerts: evaluateVehicleMaintenance(
					withOdometer(loaded.vehicles.rows, odometers),
					loaded.open,
					ctx.today,
					serviceHorizon,
					ctx.now
				)
			});
		}

		const sweepSilent = Effect.fnUntraced(function* (vehicles: readonly HeartbeatVehicle[]) {
			const open = yield* openVehicleAlerts(
				vehicles.map((v) => v.id),
				'offline'
			);
			return yield* commitSilent(0, vehicles, open);
		});

		const sweepDocuments = Effect.fnUntraced(function* (vehicles: readonly ComplianceVehicle[]) {
			const open = yield* openVehicleAlerts(
				vehicles.map((v) => v.id),
				'compliance_expiry'
			);
			return yield* commit(vehicles.length, {
				...NONE,
				complianceAlerts: evaluateVehicleCompliance(
					vehicles,
					open,
					ctx.today,
					expiryHorizon,
					ctx.now
				)
			});
		});

		const sweepServices = Effect.fnUntraced(function* (vehicles: readonly MaintenanceVehicle[]) {
			const open = yield* openVehicleAlerts(
				vehicles.map((v) => v.id),
				'maintenance_due'
			);
			return yield* commit(0, {
				...NONE,
				maintenanceAlerts: evaluateVehicleMaintenance(
					vehicles,
					open,
					ctx.today,
					serviceHorizon,
					ctx.now
				)
			});
		});

		const sweepDrivers = Effect.fnUntraced(function* (drivers: readonly DriverComplianceRow[]) {
			const ids = drivers.map((d) => d.id);
			const open = yield* ctx.query.fleet_alerts({
				name: 'default',
				where: {
					driver_id: { in: ids },
					alert_type: { eq: 'compliance_expiry' },
					status: { in: ['open', 'acknowledged'] }
				},
				aggregate: { by: 'driver_id' },
				limit: ids.length
			});
			const openComplianceDrv = new Set(
				open.rows.flatMap((a) => (a.key.driver_id === null ? [] : [a.key.driver_id]))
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

		const silentTotals = yield* ctx.query.vehicles(
			{ name: 'signal', where: silent, limit: 250 },
			function* (rows, { acc }) {
				return add(acc, yield* sweepSilent(rows));
			},
			{ initial: ZERO_TOTALS }
		);
		const documentTotals = yield* ctx.query.vehicles(
			{ name: 'documents', limit: 250 },
			function* (rows, { acc }) {
				return add(acc, yield* sweepDocuments(rows));
			},
			{ initial: silentTotals }
		);
		const odometers = yield* readOdometers({});
		const vehicleTotals = yield* ctx.query.vehicles(
			{
				name: 'service',
				where: {
					or: [
						{ next_service_km: { is_null: false } },
						{ next_service_date: { lte: serviceHorizon } }
					]
				},
				limit: 250
			},
			function* (rows, { acc }) {
				return add(acc, yield* sweepServices(withOdometer(rows, odometers)));
			},
			{ initial: documentTotals }
		);
		return yield* ctx.query.drivers(
			{
				name: 'roster',
				where: {
					status: { eq: 'active' },
					license_expiry: { is_null: false, lte: expiryHorizon }
				},
				limit: 250
			},
			function* (rows, { acc }) {
				return add(acc, yield* sweepDrivers(rows));
			},
			{ initial: vehicleTotals }
		);
	}
});
