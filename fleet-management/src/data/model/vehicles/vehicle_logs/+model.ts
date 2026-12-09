import { BigDecimal, DateTime } from 'effect';
import { model, type Instant, type PlainDate } from '@norbital-ai/fuselage';
import { formatBigDecimal, haversineMeters, parseInstant, toDecimal } from '../../../../lib/geo.js';

const ZERO = BigDecimal.fromBigInt(0n);
const FUEL_STATION_MAX_DIST_M = 1000;
const TANK_OVERFILL_FACTOR = 1.05;

/**
 * Unified polymorphic operational log under `vehicles`:
 * - `inspection` (Pre-trip DVIR): critical defect grounds vehicle & raises `safety_defect` alert.
 * - `maintenance`: active work order grounds vehicle; completion advances next service schedule.
 * - `fuel`: computes exact `km_per_liter` and flags tank overfill or station GPS mismatch.
 * - `incident` (Traffic summons / accident): auto-attributes driver from active route at `occurred_at`.
 */
export default model('vehicle_logs', {
	description:
		'Unified vehicle event log covering pre-trip DVIR inspections, maintenance work orders, fuel/toll receipts, and traffic summons or incidents.',
	icon: 'lucide:clipboard-list',
	record_label:
		"record.log_number != null ? record.log_number + ' · ' + record.summary : record.summary",
	fields: {
		log_number: { kind: 'seq', pattern: 'LOG-{yyyy}-{000}' },
		kind: {
			kind: 'enum',
			values: ['inspection', 'maintenance', 'fuel', 'incident']
		},
		vehicle_id: {
			kind: 'ref',
			to: 'vehicles',
			inverse: 'vehicle_logs',
			on_delete: 'cascade'
		},
		driver_id: {
			kind: 'ref',
			to: 'drivers',
			inverse: 'vehicle_logs',
			optional: true,
			on_delete: 'set_null'
		},
		route_id: {
			kind: 'ref',
			to: 'routes',
			inverse: 'vehicle_logs',
			optional: true,
			on_delete: 'set_null'
		},
		occurred_at: { kind: 'instant' },
		odometer_km: { kind: 'decimal', scale: 1, optional: true },
		status: {
			kind: 'state',
			initial: 'open',
			states: {
				open: { to: ['in_progress', 'completed', 'waived'] },
				in_progress: { to: ['completed', 'waived'] },
				completed: { to: [] },
				waived: { to: [] }
			}
		},
		summary: { kind: 'text' },
		cost: { kind: 'money', optional: true },
		location: { kind: 'point', optional: true },
		details: { kind: 'custom', of: 'vehicle_log_details', optional: true },
		attachments: { kind: 'file', accept: ['*/*'], max: '5MiB', many: true, optional: true },
		source_message_id: {
			kind: 'ref',
			to: 'sys_message',
			optional: true,
			on_delete: 'set_null'
		},
		notes: { kind: 'text', format: 'markdown', optional: true }
	},
	constraints: {
		valid_odometer: {
			check: {
				or: [{ odometer_km: { is_null: true } }, { odometer_km: { gte: 0 } }]
			}
		},
		completed_log_locked: {
			locked: { status: { eq: 'completed' } },
			except: ['notes', 'attachments']
		}
	},
	indexes: {
		by_vehicle_kind: { on: ['vehicle_id', 'kind', 'occurred_at'] },
		by_driver_kind: { on: ['driver_id', 'kind'] },
		by_status: { on: ['status'] },
		find: { text: ['log_number', 'summary', 'notes'] }
	},
	outputs: {
		default: {
			fields: 'all',
			vehicle_id: { fields: ['registration_no', 'vehicle_name'] },
			driver_id: { fields: ['employee_code', 'full_name'] },
			route_id: { fields: ['route_number', 'title'] }
		}
	},
	create: {
		fields: { exclude: ['status'] },
		transform: function* (changes, ctx) {
			for (const { after } of changes) {
				if (after.details != null && after.details.kind !== after.kind) {
					return yield* ctx.refuse('errors.vehicle_log_details_kind_mismatch', {
						field: 'details'
					});
				}
			}

			const vehicleIds = [...new Set(changes.map((c) => c.after.vehicle_id))];
			const unattributed = changes.filter(
				(c) => c.after.kind === 'incident' && c.after.driver_id == null
			);
			const needPriorFuel = changes.some(
				(c) =>
					c.after.kind === 'fuel' &&
					c.after.odometer_km != null &&
					c.after.details?.kind === 'fuel' &&
					c.after.details.fuel_liters != null &&
					c.after.details.fuel_liters > 0
			);

			const { vehicles } = yield* ctx.query({
				vehicles: {
					where: { id: { in: vehicleIds } },
					fields: ['driver_id', 'odometer_km'],
					limit: vehicleIds.length + 5,
					as_of: 'act'
				}
			});
			const vehicleById = new Map(vehicles.rows.map((v) => [v.id, v]));

			// the routes that covered each unattributed incident's moment (actual times over planned ones)
			const routesList =
				unattributed.length > 0
					? (yield* ctx.query({
							routes: {
								where: {
									driver_id: { is_null: false },
									or: unattributed.map(
										({ after }) =>
											({
												vehicle_id: { eq: after.vehicle_id },
												and: [
													{
														or: [
															{ actual_departure: { lte: after.occurred_at } },
															{
																actual_departure: { is_null: true },
																planned_departure: { lte: after.occurred_at }
															}
														]
													},
													{
														or: [
															{ actual_arrival: { gte: after.occurred_at } },
															{
																actual_arrival: { is_null: true },
																planned_arrival: { gte: after.occurred_at }
															}
														]
													}
												]
											}) as const
									)
								},
								fields: [
									'vehicle_id',
									'driver_id',
									'planned_departure',
									'planned_arrival',
									'actual_departure',
									'actual_arrival'
								],
								order_by: { planned_departure: 'desc' },
								limit: unattributed.length * 10,
								as_of: 'act'
							}
						})).routes.rows
					: [];

			const priorFuels = needPriorFuel
				? (yield* ctx.query({
						vehicle_logs: {
							where: {
								vehicle_id: { in: vehicleIds },
								kind: { eq: 'fuel' },
								odometer_km: { is_null: false }
							},
							fields: ['vehicle_id', 'occurred_at', 'odometer_km'],
							order_by: { occurred_at: 'desc' },
							limit: vehicleIds.length * 10,
							as_of: 'act'
						}
					})).vehicle_logs.rows
				: [];

			return changes.map(({ set, after }) => {
				const vehicle = vehicleById.get(after.vehicle_id);
				let driverId = after.driver_id;
				let routeId = after.route_id;

				if (after.kind === 'incident' && driverId == null) {
					const occDt = parseInstant(after.occurred_at);
					if (occDt) {
						const match = routesList.find((r) => {
							if (r.vehicle_id !== after.vehicle_id || r.driver_id == null) return false;
							const startDt = parseInstant(r.actual_departure ?? r.planned_departure);
							const endDt = parseInstant(r.actual_arrival ?? r.planned_arrival);
							if (!startDt || !endDt) return false;
							return (
								DateTime.isGreaterThanOrEqualTo(occDt, startDt) &&
								DateTime.isLessThanOrEqualTo(occDt, endDt)
							);
						});
						if (match) {
							driverId = match.driver_id;
							if (routeId == null) routeId = match.id;
						}
					}
					if (driverId == null && vehicle?.driver_id != null) {
						driverId = vehicle.driver_id;
					}
				}

				let nextDetails = after.details;
				if (
					after.kind === 'fuel' &&
					after.odometer_km != null &&
					after.details?.kind === 'fuel' &&
					after.details.fuel_liters != null &&
					after.details.fuel_liters > 0 &&
					after.details.km_per_liter == null
				) {
					const currOdo = toDecimal(after.odometer_km, ZERO);
					const prevFill = priorFuels.find(
						(p) =>
							p.vehicle_id === after.vehicle_id &&
							p.odometer_km != null &&
							BigDecimal.isLessThan(toDecimal(p.odometer_km, ZERO), currOdo)
					);
					if (prevFill?.odometer_km != null) {
						const deltaKm = BigDecimal.subtract(currOdo, toDecimal(prevFill.odometer_km, ZERO));
						const litersDec = toDecimal(after.details.fuel_liters, ZERO);
						if (BigDecimal.isGreaterThan(litersDec, ZERO)) {
							const kml = Number(formatBigDecimal(BigDecimal.divideUnsafe(deltaKm, litersDec), 2));
							nextDetails = { ...after.details, km_per_liter: kml };
						}
					}
				}

				return {
					...set,
					...(driverId !== after.driver_id ? { driver_id: driverId } : {}),
					...(routeId !== after.route_id ? { route_id: routeId } : {}),
					...(nextDetails !== after.details && nextDetails != null ? { details: nextDetails } : {})
				};
			});
		},
		effect: function* (changes, ctx) {
			const vehicleIds = [...new Set(changes.map((c) => c.after.vehicle_id))];
			const { vehicles } = yield* ctx.query({
				vehicles: {
					where: { id: { in: vehicleIds } },
					fields: [
						'revision',
						'registration_no',
						'status',
						'odometer_km',
						'tank_capacity_l',
						'service_interval_km',
						'last_location',
						'last_ping_at'
					],
					limit: vehicleIds.length + 5
				}
			});
			const vehicleById = new Map(vehicles.rows.map((v) => [v.id, v]));

			const vehicleUpdates = new Map<
				(typeof vehicleIds)[number],
				{
					readonly target: { readonly id: (typeof vehicleIds)[number]; readonly revision: number };
					readonly set: {
						readonly status?: 'available' | 'maintenance';
						readonly odometer_km?: string;
						readonly next_service_km?: string | null;
						readonly next_service_date?: PlainDate | null;
					};
				}
			>();
			const alerts: Array<{
				readonly vehicle_id: (typeof vehicleIds)[number];
				readonly driver_id?: (typeof changes)[number]['after']['driver_id'];
				readonly alert_type: 'safety_defect' | 'fuel_anomaly';
				readonly severity: 'warning' | 'critical';
				readonly recorded_at: Instant;
				readonly location?: { readonly lat: number; readonly lng: number } | null;
				readonly summary: string;
			}> = [];

			for (const { after } of changes) {
				const veh = vehicleById.get(after.vehicle_id);
				if (!veh) continue;

				const patch: {
					status?: 'available' | 'maintenance';
					odometer_km?: string;
					next_service_km?: string | null;
					next_service_date?: PlainDate | null;
				} = {};

				if (after.odometer_km != null) {
					const curr = toDecimal(veh.odometer_km, ZERO);
					const next = toDecimal(after.odometer_km, ZERO);
					if (BigDecimal.isGreaterThan(next, curr)) {
						patch.odometer_km = after.odometer_km;
					}
				}

				if (
					after.kind === 'inspection' &&
					after.details?.kind === 'inspection' &&
					after.details.inspection_result === 'critical_defect'
				) {
					patch.status = 'maintenance';
					alerts.push({
						vehicle_id: veh.id,
						...(after.driver_id != null ? { driver_id: after.driver_id } : {}),
						alert_type: 'safety_defect',
						severity: 'critical',
						recorded_at: after.occurred_at,
						...(after.location != null ? { location: after.location } : {}),
						summary: `${veh.registration_no} grounded by DVIR (${after.log_number}): ${after.details.defect_notes || after.summary}`
					});
				}

				if (after.kind === 'maintenance') {
					const maintDetails = after.details?.kind === 'maintenance' ? after.details : null;
					if (after.status === 'in_progress') {
						patch.status = 'maintenance';
					} else if (after.status === 'completed') {
						const interval = veh.service_interval_km ?? 15000;
						const baseOdo = after.odometer_km ?? veh.odometer_km;
						if (maintDetails?.next_service_km != null) {
							patch.next_service_km = formatBigDecimal(
								toDecimal(maintDetails.next_service_km, ZERO),
								1
							);
						} else {
							patch.next_service_km = formatBigDecimal(
								BigDecimal.sum(toDecimal(baseOdo, ZERO), BigDecimal.fromBigInt(BigInt(interval))),
								1
							);
						}
						if (maintDetails?.next_service_date != null) {
							patch.next_service_date = maintDetails.next_service_date;
						}
					}
				}

				if (
					after.kind === 'fuel' &&
					after.details?.kind === 'fuel' &&
					after.details.fuel_liters != null
				) {
					if (veh.tank_capacity_l != null) {
						const cap = BigDecimal.toNumberUnsafe(toDecimal(veh.tank_capacity_l, ZERO));
						if (cap > 0 && after.details.fuel_liters > cap * TANK_OVERFILL_FACTOR) {
							alerts.push({
								vehicle_id: veh.id,
								...(after.driver_id != null ? { driver_id: after.driver_id } : {}),
								alert_type: 'fuel_anomaly',
								severity: 'critical',
								recorded_at: after.occurred_at,
								...(after.location != null ? { location: after.location } : {}),
								summary: `${veh.registration_no} fueled ${after.details.fuel_liters} L exceeding ${veh.tank_capacity_l} L tank capacity (${after.log_number}).`
							});
						}
					}
					if (after.location != null && veh.last_location != null && veh.last_ping_at != null) {
						const occDt = parseInstant(after.occurred_at);
						const pingDt = parseInstant(veh.last_ping_at);
						const within30m =
							occDt != null &&
							pingDt != null &&
							Math.abs(DateTime.toEpochMillis(occDt) - DateTime.toEpochMillis(pingDt)) <=
								30 * 60_000;
						const distM = Math.round(haversineMeters(after.location, veh.last_location));
						if (within30m && distM > FUEL_STATION_MAX_DIST_M) {
							alerts.push({
								vehicle_id: veh.id,
								...(after.driver_id != null ? { driver_id: after.driver_id } : {}),
								alert_type: 'fuel_anomaly',
								severity: 'warning',
								recorded_at: after.occurred_at,
								location: after.location,
								summary: `${veh.registration_no} fuel receipt (${after.log_number}) is ${distM} m away from vehicle GPS.`
							});
						}
					}
				}

				if (Object.keys(patch).length > 0) {
					vehicleUpdates.set(veh.id, {
						target: { id: veh.id, revision: veh.revision },
						set: patch
					});
				}
			}

			const vehList = [...vehicleUpdates.values()];
			if (vehList.length > 0 || alerts.length > 0) {
				yield* ctx.act({
					...(vehList.length > 0 ? { 'vehicles.update': vehList } : {}),
					...(alerts.length > 0 ? { 'fleet_alerts.create': alerts } : {})
				});
			}
		}
	},
	update: {
		fields: { exclude: ['kind', 'vehicle_id', 'source_message_id'] },
		transform: function* (changes, ctx) {
			for (const { after } of changes) {
				if (after.details != null && after.details.kind !== after.kind) {
					return yield* ctx.refuse('errors.vehicle_log_details_kind_mismatch', {
						field: 'details'
					});
				}
			}
			return changes.map((c) => c.set);
		},
		effect: function* (changes, ctx) {
			const maintChanges = changes.filter(
				(c) => c.after.kind === 'maintenance' && c.changed('status')
			);
			const defectEscalations = changes.filter(
				(c) =>
					c.after.kind === 'inspection' &&
					c.after.details?.kind === 'inspection' &&
					c.after.details.inspection_result === 'critical_defect' &&
					!(
						c.before.details?.kind === 'inspection' &&
						c.before.details.inspection_result === 'critical_defect'
					)
			);
			if (maintChanges.length === 0 && defectEscalations.length === 0) return;

			const vehicleIds = [
				...new Set([...maintChanges, ...defectEscalations].map((c) => c.after.vehicle_id))
			];
			const { vehicles, vehicle_logs } = yield* ctx.query({
				vehicles: {
					where: { id: { in: vehicleIds } },
					fields: ['revision', 'registration_no', 'status', 'odometer_km', 'service_interval_km'],
					limit: vehicleIds.length + 5
				},
				vehicle_logs: {
					where: {
						vehicle_id: { in: vehicleIds },
						status: { in: ['open', 'in_progress'] }
					},
					fields: ['vehicle_id', 'kind', 'status', 'details'],
					limit: vehicleIds.length * 10
				}
			});
			const vehicleById = new Map(vehicles.rows.map((v) => [v.id, v]));

			const vehicleUpdates = new Map<
				(typeof vehicleIds)[number],
				{
					readonly target: { readonly id: (typeof vehicleIds)[number]; readonly revision: number };
					readonly set: {
						readonly status?: 'available' | 'maintenance';
						readonly next_service_km?: string | null;
						readonly next_service_date?: PlainDate | null;
					};
				}
			>();
			const alerts: Array<{
				readonly vehicle_id: (typeof vehicleIds)[number];
				readonly driver_id?: (typeof changes)[number]['after']['driver_id'];
				readonly alert_type: 'safety_defect';
				readonly severity: 'critical';
				readonly recorded_at: Instant;
				readonly summary: string;
			}> = [];

			for (const c of defectEscalations) {
				const veh = vehicleById.get(c.after.vehicle_id);
				if (!veh) continue;
				vehicleUpdates.set(veh.id, {
					target: { id: veh.id, revision: veh.revision },
					set: { status: 'maintenance' }
				});
				const defectNotes =
					c.after.details?.kind === 'inspection' ? c.after.details.defect_notes : undefined;
				alerts.push({
					vehicle_id: veh.id,
					...(c.after.driver_id != null ? { driver_id: c.after.driver_id } : {}),
					alert_type: 'safety_defect',
					severity: 'critical',
					recorded_at: c.after.occurred_at,
					summary: `${veh.registration_no} grounded by DVIR (${c.after.log_number}): ${defectNotes || c.after.summary}`
				});
			}

			for (const c of maintChanges) {
				const veh = vehicleById.get(c.after.vehicle_id);
				if (!veh) continue;
				if (c.after.status === 'in_progress') {
					vehicleUpdates.set(veh.id, {
						target: { id: veh.id, revision: veh.revision },
						set: { status: 'maintenance' }
					});
				} else if (c.after.status === 'completed') {
					const hasOtherBlocker = vehicle_logs.rows.some(
						(l) =>
							l.vehicle_id === veh.id &&
							l.id !== c.after.id &&
							((l.kind === 'maintenance' && l.status === 'in_progress') ||
								(l.kind === 'inspection' &&
									l.details?.kind === 'inspection' &&
									l.details.inspection_result === 'critical_defect'))
					);
					const maintDetails = c.after.details?.kind === 'maintenance' ? c.after.details : null;
					const interval = veh.service_interval_km ?? 15000;
					const baseOdo = c.after.odometer_km ?? veh.odometer_km;
					const nextKm =
						maintDetails?.next_service_km != null
							? formatBigDecimal(toDecimal(maintDetails.next_service_km, ZERO), 1)
							: formatBigDecimal(
									BigDecimal.sum(toDecimal(baseOdo, ZERO), BigDecimal.fromBigInt(BigInt(interval))),
									1
								);
					vehicleUpdates.set(veh.id, {
						target: { id: veh.id, revision: veh.revision },
						set: {
							...(veh.status === 'maintenance' && !hasOtherBlocker
								? { status: 'available' as const }
								: {}),
							next_service_km: nextKm,
							...(maintDetails?.next_service_date != null
								? { next_service_date: maintDetails.next_service_date }
								: {})
						}
					});
				}
			}

			const vehList = [...vehicleUpdates.values()];
			if (vehList.length > 0 || alerts.length > 0) {
				yield* ctx.act({
					...(vehList.length > 0 ? { 'vehicles.update': vehList } : {}),
					...(alerts.length > 0 ? { 'fleet_alerts.create': alerts } : {})
				});
			}
		}
	},
	delete: {}
});
