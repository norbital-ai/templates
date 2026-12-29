import { Effect } from 'effect';
import { model, type Id, type Instant, type WriteInput } from '@norbital-ai/fuselage';
import { DECIMAL_ZERO, cmpDecimal } from '@norbital-ai/fuselage/pure';
import { toScaledDecimal } from '../../../../service/geo/+service.ts';
import {
	computeFuelLogEfficiencies,
	computeNextServiceKm,
	evaluateFuelAnomalies,
	findCoveringRoute,
	mergeVehiclePatches,
	reconcileVehicleGrounding,
	type LogBlockerInput,
	type VehicleLogPatch
} from '../../../../service/vehicle_logs/+service.ts';

function toBlocker(row: {
	readonly id: string;
	readonly vehicle_id: string;
	readonly kind: 'inspection' | 'maintenance' | 'fuel' | 'incident';
	readonly status: 'open' | 'in_progress' | 'completed' | 'waived';
	readonly details:
		| {
				readonly kind: 'inspection';
				readonly inspection_result?: 'pass' | 'minor_defect' | 'critical_defect' | null;
		  }
		| { readonly kind: string }
		| null;
}): LogBlockerInput {
	return {
		id: row.id,
		vehicle_id: row.vehicle_id,
		kind: row.kind,
		status: row.status,
		inspection_result:
			row.details?.kind === 'inspection' && 'inspection_result' in row.details
				? (row.details.inspection_result ?? null)
				: null
	};
}

export default model('vehicle_logs', {
	description: 'models.vehicle_logs.description',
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
		by_source_message: { on: ['source_message_id'] },
		find: { text: ['log_number', 'summary', 'notes'] }
	},
	queries: {
		default: {
			fields: 'all',
			vehicle_id: { fields: ['registration_no', 'vehicle_name'] },
			driver_id: { fields: ['employee_code', 'full_name'] },
			route_id: { fields: ['route_number', 'title'] }
		},
		row: { fields: 'all' },
		/** The message each was filed from. */
		filed: { fields: ['source_message_id'] },
		/** What a vehicle's fuel efficiency and its grounding are worked out from. */
		entry: {
			fields: ['vehicle_id', 'kind', 'status', 'occurred_at', 'odometer_km', 'details']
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
			const fuelVehicleIds = [
				...new Set(changes.filter((c) => c.after.kind === 'fuel').map((c) => c.after.vehicle_id))
			];

			const vehicles = yield* ctx.query.vehicles({
				name: 'row',
				where: { id: { in: vehicleIds } },
				limit: vehicleIds.length + 5,
				as_of: 'write'
			});
			const vehicleById = new Map(vehicles.rows.map((v) => [v.id, v]));

			const routesList =
				unattributed.length > 0
					? (yield* ctx.query.routes({
							name: 'row',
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
							order_by: { planned_departure: 'desc' },
							limit: unattributed.length * 10,
							as_of: 'write'
						})).rows
					: [];

			const storedFuels =
				fuelVehicleIds.length > 0
					? (yield* ctx.query.vehicle_logs({
							name: 'entry',
							where: {
								vehicle_id: { in: fuelVehicleIds },
								kind: { eq: 'fuel' },
								odometer_km: { is_null: false }
							},
							order_by: { occurred_at: 'asc' },
							limit: fuelVehicleIds.length * 200,
							as_of: 'write'
						})).rows
					: [];

			const efficienciesByVehicle = new Map<Id<'vehicles'>, ReadonlyMap<string, number | null>>();
			for (const vid of fuelVehicleIds) {
				const entries = new Map<
					string,
					{
						readonly id: string;
						readonly occurred_at: Instant;
						readonly odometer_km: string | null;
						readonly fuel_liters: number | null;
					}
				>();
				for (const row of storedFuels) {
					if (row.vehicle_id !== vid) continue;
					entries.set(row.id, {
						id: row.id,
						occurred_at: row.occurred_at,
						odometer_km: row.odometer_km,
						fuel_liters: row.details?.kind === 'fuel' ? (row.details.fuel_liters ?? null) : null
					});
				}
				for (const { after } of changes) {
					if (after.kind !== 'fuel' || after.vehicle_id !== vid) continue;
					entries.set(after.id, {
						id: after.id,
						occurred_at: after.occurred_at,
						odometer_km: after.odometer_km ?? null,
						fuel_liters: after.details?.kind === 'fuel' ? (after.details.fuel_liters ?? null) : null
					});
				}
				efficienciesByVehicle.set(vid, computeFuelLogEfficiencies([...entries.values()]));
			}

			return changes.map(({ set, after }) => {
				const vehicle = vehicleById.get(after.vehicle_id);
				let driverId = after.driver_id;
				let routeId = after.route_id;

				if (after.kind === 'incident' && driverId == null) {
					const match = findCoveringRoute(routesList, after.vehicle_id, after.occurred_at);
					if (match !== null) {
						driverId = match.driver_id;
						if (routeId == null) routeId = match.id;
					}
					if (driverId == null && vehicle?.driver_id != null) {
						driverId = vehicle.driver_id;
					}
				}

				let nextDetails = after.details;
				if (after.kind === 'fuel' && after.details?.kind === 'fuel') {
					const derivedKml = efficienciesByVehicle.get(after.vehicle_id)?.get(after.id) ?? null;
					if (derivedKml !== (after.details.km_per_liter ?? null)) {
						nextDetails = { ...after.details, km_per_liter: derivedKml };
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
			const fuelVehicleIds = [
				...new Set(
					changes
						.filter((c) => c.after.kind === 'fuel' && c.after.odometer_km != null)
						.map((c) => c.after.vehicle_id)
				)
			];
			const vehicles = yield* ctx.query.vehicles({
				name: 'row',
				where: { id: { in: vehicleIds } },
				limit: vehicleIds.length + 5
			});
			const vehicleById = new Map(vehicles.rows.map((v) => [v.id, v]));

			const patchByVehicle = new Map<Id<'vehicles'>, VehicleLogPatch>();
			const alerts: WriteInput<'fleet_alerts.create'>[number][] = [];

			for (const { after } of changes) {
				const veh = vehicleById.get(after.vehicle_id);
				if (!veh) continue;

				let patch: VehicleLogPatch = {};
				if (after.odometer_km != null) {
					const curr = toScaledDecimal(veh.odometer_km, DECIMAL_ZERO);
					const next = toScaledDecimal(after.odometer_km, DECIMAL_ZERO);
					if (cmpDecimal(next, curr) > 0) {
						patch = { ...patch, odometer_km: after.odometer_km };
					}
				}

				if (
					after.kind === 'inspection' &&
					after.details?.kind === 'inspection' &&
					after.details.inspection_result === 'critical_defect'
				) {
					patch = { ...patch, status: 'maintenance' };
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

				if (after.kind === 'fuel' && after.details?.kind === 'fuel') {
					const anomalies = evaluateFuelAnomalies({
						registrationNo: veh.registration_no,
						logNumber: after.log_number,
						fuelLiters: after.details.fuel_liters,
						tankCapacityL: veh.tank_capacity_l,
						occurredAt: after.occurred_at,
						logLocation: after.location,
						vehicleLastLocation: veh.last_location,
						vehicleLastPingAt: veh.last_ping_at
					});
					for (const anomaly of anomalies) {
						alerts.push({
							vehicle_id: veh.id,
							...(after.driver_id != null ? { driver_id: after.driver_id } : {}),
							alert_type: 'fuel_anomaly',
							severity: anomaly.severity,
							recorded_at: after.occurred_at,
							...(anomaly.location !== undefined ? { location: anomaly.location } : {}),
							summary: anomaly.summary
						});
					}
				}

				if (Object.keys(patch).length > 0) {
					const prior = patchByVehicle.get(veh.id);
					patchByVehicle.set(veh.id, prior ? mergeVehiclePatches(prior, patch) : patch);
				}
			}

			const fuelRewrites: WriteInput<'vehicle_logs.update'>[number][] = [];
			if (fuelVehicleIds.length > 0) {
				const allFuels = (yield* ctx.query.vehicle_logs({
					name: 'entry',
					where: { vehicle_id: { in: fuelVehicleIds }, kind: { eq: 'fuel' } },
					order_by: { occurred_at: 'asc' },
					limit: fuelVehicleIds.length * 200
				})).rows;
				for (const vid of fuelVehicleIds) {
					const own = allFuels.filter((r) => r.vehicle_id === vid);
					const computed = computeFuelLogEfficiencies(
						own.map((r) => ({
							id: r.id,
							occurred_at: r.occurred_at,
							odometer_km: r.odometer_km,
							fuel_liters: r.details?.kind === 'fuel' ? (r.details.fuel_liters ?? null) : null
						}))
					);
					for (const r of own) {
						if (r.status === 'completed' || r.details?.kind !== 'fuel') continue;
						const nextKml = computed.get(r.id) ?? null;
						const currKml = r.details.km_per_liter ?? null;
						if (nextKml !== currKml) {
							fuelRewrites.push({
								target: { id: r.id, revision: r.revision },
								set: { details: { ...r.details, km_per_liter: nextKml } }
							});
						}
					}
				}
			}

			const vehUpdates = [...patchByVehicle.entries()].flatMap(([id, set]) => {
				const veh = vehicleById.get(id);
				return veh ? [{ target: { id, revision: veh.revision }, set }] : [];
			});

			if (vehUpdates.length > 0 || alerts.length > 0 || fuelRewrites.length > 0) {
				yield* ctx.transaction([
					...(vehUpdates.length > 0 ? [ctx.update.vehicles(vehUpdates)] : []),
					...(alerts.length > 0 ? [ctx.create.fleet_alerts(alerts)] : []),
					...(fuelRewrites.length > 0 ? [ctx.update.vehicle_logs(fuelRewrites)] : [])
				]);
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
			const blockerVehicleIds = new Set<Id<'vehicles'>>();
			const fuelVehicleIds = new Set<Id<'vehicles'>>();
			const odometerVehicleIds = new Set<Id<'vehicles'>>();
			const defectEscalations = [];
			const completedMaintenance = [];

			for (const c of changes) {
				if (c.changed('odometer_km') && c.after.odometer_km != null) {
					odometerVehicleIds.add(c.after.vehicle_id);
				}
				if (c.after.kind === 'maintenance' && c.changed('status')) {
					blockerVehicleIds.add(c.after.vehicle_id);
					if (c.after.status === 'completed') completedMaintenance.push(c);
				}
				if (c.after.kind === 'inspection' && (c.changed('status') || c.changed('details'))) {
					blockerVehicleIds.add(c.after.vehicle_id);
					const nowCritical =
						(c.after.status === 'open' || c.after.status === 'in_progress') &&
						c.after.details?.kind === 'inspection' &&
						c.after.details.inspection_result === 'critical_defect';
					const wasCritical =
						(c.before.status === 'open' || c.before.status === 'in_progress') &&
						c.before.details?.kind === 'inspection' &&
						c.before.details.inspection_result === 'critical_defect';
					if (nowCritical && !wasCritical) {
						defectEscalations.push(c);
					}
				}
				if (c.after.kind === 'fuel') {
					const beforeLiters =
						c.before.details?.kind === 'fuel' ? (c.before.details.fuel_liters ?? null) : null;
					const afterLiters =
						c.after.details?.kind === 'fuel' ? (c.after.details.fuel_liters ?? null) : null;
					if (
						c.changed('odometer_km') ||
						c.changed('occurred_at') ||
						beforeLiters !== afterLiters
					) {
						fuelVehicleIds.add(c.after.vehicle_id);
					}
				}
			}

			const affectedVehicleIds = [...new Set([...blockerVehicleIds, ...odometerVehicleIds])];
			const fuelVehList = [...fuelVehicleIds];
			if (affectedVehicleIds.length === 0 && fuelVehList.length === 0) return;

			const { vehiclesRows, openLogsRows, fuelLogsRows } = yield* Effect.all(
				{
					vehiclesRows:
						affectedVehicleIds.length > 0
							? ctx.query
									.vehicles({
										name: 'row',
										where: { id: { in: affectedVehicleIds } },
										limit: affectedVehicleIds.length + 5
									})
									.pipe(Effect.map(({ rows }) => rows))
							: Effect.succeed([]),
					openLogsRows:
						blockerVehicleIds.size > 0
							? ctx.query
									.vehicle_logs({
										name: 'entry',
										where: {
											vehicle_id: { in: [...blockerVehicleIds] },
											kind: { in: ['maintenance', 'inspection'] },
											status: { in: ['open', 'in_progress'] }
										},
										limit: blockerVehicleIds.size * 50
									})
									.pipe(Effect.map(({ rows }) => rows))
							: Effect.succeed([]),
					fuelLogsRows:
						fuelVehList.length > 0
							? ctx.query
									.vehicle_logs({
										name: 'entry',
										where: { vehicle_id: { in: fuelVehList }, kind: { eq: 'fuel' } },
										order_by: { occurred_at: 'asc' },
										limit: fuelVehList.length * 200
									})
									.pipe(Effect.map(({ rows }) => rows))
							: Effect.succeed([])
				},
				{ concurrency: 'unbounded' }
			);

			const vehicleById = new Map(vehiclesRows.map((v) => [v.id, v]));
			const patchByVehicle = new Map<Id<'vehicles'>, VehicleLogPatch>();
			const mergePatch = (id: Id<'vehicles'>, next: VehicleLogPatch) => {
				if (Object.keys(next).length === 0) return;
				const prior = patchByVehicle.get(id);
				patchByVehicle.set(id, prior ? mergeVehiclePatches(prior, next) : next);
			};

			for (const c of changes) {
				if (!c.changed('odometer_km') || c.after.odometer_km == null) continue;
				const veh = vehicleById.get(c.after.vehicle_id);
				if (
					veh &&
					cmpDecimal(
						toScaledDecimal(c.after.odometer_km, DECIMAL_ZERO),
						toScaledDecimal(veh.odometer_km, DECIMAL_ZERO)
					) > 0
				) {
					mergePatch(veh.id, { odometer_km: c.after.odometer_km });
				}
			}

			for (const vehId of blockerVehicleIds) {
				const veh = vehicleById.get(vehId);
				if (!veh) continue;
				const blockers = openLogsRows.filter((l) => l.vehicle_id === vehId).map(toBlocker);
				const nextStatus = reconcileVehicleGrounding({
					currentStatus: veh.status,
					openBlockers: blockers
				});
				if (nextStatus !== undefined) {
					mergePatch(vehId, { status: nextStatus });
				}
			}

			for (const c of completedMaintenance) {
				const veh = vehicleById.get(c.after.vehicle_id);
				if (!veh) continue;
				const maintDetails = c.after.details?.kind === 'maintenance' ? c.after.details : null;
				const nextKm = computeNextServiceKm({
					explicitNextServiceKm: maintDetails?.next_service_km,
					logOdometerKm: c.after.odometer_km,
					vehicleOdometerKm: veh.odometer_km,
					serviceIntervalKm: veh.service_interval_km
				});
				mergePatch(veh.id, {
					next_service_km: nextKm,
					...(maintDetails?.next_service_date != null
						? { next_service_date: maintDetails.next_service_date }
						: {})
				});
			}

			const alerts: WriteInput<'fleet_alerts.create'>[number][] = [];
			for (const c of defectEscalations) {
				const veh = vehicleById.get(c.after.vehicle_id);
				if (!veh) continue;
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

			const fuelRewrites: WriteInput<'vehicle_logs.update'>[number][] = [];
			for (const vid of fuelVehList) {
				const own = fuelLogsRows.filter((r) => r.vehicle_id === vid);
				const computed = computeFuelLogEfficiencies(
					own.map((r) => ({
						id: r.id,
						occurred_at: r.occurred_at,
						odometer_km: r.odometer_km,
						fuel_liters: r.details?.kind === 'fuel' ? (r.details.fuel_liters ?? null) : null
					}))
				);
				for (const r of own) {
					if (r.status === 'completed' || r.details?.kind !== 'fuel') continue;
					const nextKml = computed.get(r.id) ?? null;
					const currKml = r.details.km_per_liter ?? null;
					if (nextKml !== currKml) {
						fuelRewrites.push({
							target: { id: r.id, revision: r.revision },
							set: { details: { ...r.details, km_per_liter: nextKml } }
						});
					}
				}
			}

			const vehUpdates = [...patchByVehicle.entries()].flatMap(([id, set]) => {
				const veh = vehicleById.get(id);
				return veh ? [{ target: { id, revision: veh.revision }, set }] : [];
			});

			if (vehUpdates.length > 0 || alerts.length > 0 || fuelRewrites.length > 0) {
				yield* ctx.transaction([
					...(vehUpdates.length > 0 ? [ctx.update.vehicles(vehUpdates)] : []),
					...(alerts.length > 0 ? [ctx.create.fleet_alerts(alerts)] : []),
					...(fuelRewrites.length > 0 ? [ctx.update.vehicle_logs(fuelRewrites)] : [])
				]);
			}
		}
	},
	delete: {
		effect: function* (changes, ctx) {
			const blockerVehicleIds = [
				...new Set(
					changes
						.filter((c) => c.before.kind === 'maintenance' || c.before.kind === 'inspection')
						.map((c) => c.before.vehicle_id)
				)
			];
			const fuelVehicleIds = [
				...new Set(
					changes
						.filter((c) => c.before.kind === 'fuel' && c.before.odometer_km != null)
						.map((c) => c.before.vehicle_id)
				)
			];
			if (blockerVehicleIds.length === 0 && fuelVehicleIds.length === 0) return;

			const vehUpdates: WriteInput<'vehicles.update'>[number][] = [];
			if (blockerVehicleIds.length > 0) {
				const { vehicles, vehicle_logs } = yield* Effect.all(
					{
						vehicles: ctx.query.vehicles({
							name: 'row',
							where: { id: { in: blockerVehicleIds }, status: { eq: 'maintenance' } },
							limit: blockerVehicleIds.length + 5
						}),
						vehicle_logs: ctx.query.vehicle_logs({
							name: 'entry',
							where: {
								vehicle_id: { in: blockerVehicleIds },
								kind: { in: ['maintenance', 'inspection'] },
								status: { in: ['open', 'in_progress'] }
							},
							limit: blockerVehicleIds.length * 50
						})
					},
					{ concurrency: 'unbounded' }
				);
				for (const veh of vehicles.rows) {
					const blockers = vehicle_logs.rows.filter((l) => l.vehicle_id === veh.id).map(toBlocker);
					const nextStatus = reconcileVehicleGrounding({
						currentStatus: veh.status,
						openBlockers: blockers
					});
					if (nextStatus !== undefined) {
						vehUpdates.push({
							target: { id: veh.id, revision: veh.revision },
							set: { status: nextStatus }
						});
					}
				}
			}

			const fuelRewrites: WriteInput<'vehicle_logs.update'>[number][] = [];
			if (fuelVehicleIds.length > 0) {
				const allFuels = (yield* ctx.query.vehicle_logs({
					name: 'entry',
					where: { vehicle_id: { in: fuelVehicleIds }, kind: { eq: 'fuel' } },
					order_by: { occurred_at: 'asc' },
					limit: fuelVehicleIds.length * 200
				})).rows;
				for (const vid of fuelVehicleIds) {
					const own = allFuels.filter((r) => r.vehicle_id === vid);
					const computed = computeFuelLogEfficiencies(
						own.map((r) => ({
							id: r.id,
							occurred_at: r.occurred_at,
							odometer_km: r.odometer_km,
							fuel_liters: r.details?.kind === 'fuel' ? (r.details.fuel_liters ?? null) : null
						}))
					);
					for (const r of own) {
						if (r.status === 'completed' || r.details?.kind !== 'fuel') continue;
						const nextKml = computed.get(r.id) ?? null;
						const currKml = r.details.km_per_liter ?? null;
						if (nextKml !== currKml) {
							fuelRewrites.push({
								target: { id: r.id, revision: r.revision },
								set: { details: { ...r.details, km_per_liter: nextKml } }
							});
						}
					}
				}
			}

			if (vehUpdates.length > 0 || fuelRewrites.length > 0) {
				yield* ctx.transaction([
					...(vehUpdates.length > 0 ? [ctx.update.vehicles(vehUpdates)] : []),
					...(fuelRewrites.length > 0 ? [ctx.update.vehicle_logs(fuelRewrites)] : [])
				]);
			}
		}
	}
});
