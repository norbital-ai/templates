import { Effect } from 'effect';
import { model, type WriteInput, type FileRef, type Id } from '@norbital-ai/fuselage';
import { computeRouteDistanceKm } from '../../../../service/geo/+service.ts';
import {
	classifyDeliveryAlert,
	computePodDistanceMeters,
	evaluatePodStatus,
	isFlaggedPodStatus,
	selectCanonicalPhotoHash
} from '../../../../service/pod/+service.ts';

const hasPod = (status: string) =>
	status === 'delivered' || status === 'partial' || status === 'failed';

export default model('deliveries', {
	description: 'models.deliveries.description',
	icon: 'lucide:package-check',
	record_label:
		"record.delivery_number != null ? record.delivery_number + ' · ' + record.consignee_name : record.consignee_name",
	fields: {
		delivery_number: { kind: 'seq', pattern: 'DEL-{yyyy}-{000}' },
		route_id: {
			kind: 'ref',
			to: 'routes',
			inverse: 'deliveries',
			optional: true,
			on_delete: 'set_null'
		},
		stop_sequence: { kind: 'int', min: 1, default: 1 },
		do_reference: { kind: 'text', optional: true },
		consignee_name: { kind: 'text' },
		consignee_phone: { kind: 'text', format: 'phone', optional: true },
		address: { kind: 'text' },
		location: { kind: 'point' },
		cargo_summary: { kind: 'text', optional: true },
		ordered_qty: { kind: 'decimal', scale: 2, default: 1 },
		delivered_qty: { kind: 'decimal', scale: 2, optional: true },
		status: {
			kind: 'state',
			initial: 'pending',
			states: {
				pending: { to: ['en_route', 'arrived', 'delivered', 'partial', 'failed'] },
				en_route: { to: ['arrived', 'delivered', 'partial', 'failed', 'pending'] },
				arrived: { to: ['delivered', 'partial', 'failed', 'pending'] },
				partial: { to: ['delivered'] },
				failed: { to: ['pending'] },
				delivered: { to: [] }
			}
		},
		eta_minutes: { kind: 'int', min: 0, optional: true },
		arrived_at: { kind: 'instant', optional: true },
		tracking_token: { kind: 'text', optional: true },
		recipient_name: { kind: 'text', optional: true },
		pod_signed: { kind: 'bool', default: false },
		pod_captured_at: { kind: 'instant', optional: true },
		pod_location: { kind: 'point', optional: true },
		pod_distance_m: { kind: 'int', min: 0, optional: true },
		pod_photos: {
			kind: 'file',
			accept: ['image/*', 'application/pdf'],
			max: '5MiB',
			many: true,
			optional: true
		},
		pod_photo_sha256: { kind: 'text', optional: true },
		pod_verification_status: {
			kind: 'enum',
			values: [
				'pending',
				'verified',
				'off_site',
				'unsigned',
				'quantity_mismatch',
				'duplicate_photo'
			],
			default: 'pending'
		},
		failure_reason: {
			kind: 'enum',
			values: [
				'recipient_absent',
				'wrong_address',
				'refused_damaged',
				'refused_wrong_item',
				'site_closed',
				'other'
			],
			optional: true
		},
		source_message_id: {
			kind: 'ref',
			to: 'sys_message',
			optional: true,
			on_delete: 'set_null'
		},
		notes: { kind: 'text', format: 'markdown', optional: true }
	},
	constraints: {
		tracking_token_unique: {
			unique: ['tracking_token'],
			where: { tracking_token: { is_null: false } }
		},
		valid_quantities: {
			check: {
				and: [
					{ ordered_qty: { gt: 0 } },
					{ or: [{ delivered_qty: { is_null: true } }, { delivered_qty: { gte: 0 } }] }
				]
			}
		},
		delivered_pod_locked: {
			locked: { status: { eq: 'delivered' } },
			except: ['notes', 'pod_verification_status', 'pod_photo_sha256']
		}
	},
	indexes: {
		by_route_seq: { on: ['route_id', 'stop_sequence'] },
		by_status: { on: ['status', 'pod_verification_status'] },
		by_photo_hash: { on: ['pod_photo_sha256'] },
		by_source_message: { on: ['source_message_id'] },
		find: {
			text: [
				'delivery_number',
				'do_reference',
				'consignee_name',
				'address',
				'tracking_token',
				'recipient_name'
			]
		}
	},
	queries: {
		default: {
			fields: 'all',
			route_id: {
				fields: ['route_number', 'title', 'status', 'vehicle_id', 'driver_id'],
				vehicle_id: { fields: ['registration_no'] },
				driver_id: { fields: ['full_name'] }
			}
		},
		row: { fields: 'all' },
		/** The message each was filed from. */
		filed: { fields: ['source_message_id'] },
		/** The fingerprint of its first photo, which no other delivery may share. */
		photo: { fields: ['pod_photo_sha256'] },
		/** What a message's proof of delivery is matched by and added to. */
		proof: {
			fields: ['delivery_number', 'do_reference', 'status', 'pod_photos'],
			route_id: { fields: ['driver_id'] }
		},
		/** A stop as the board and the route planner place it: where it is, in which route and how far along. */
		stop: {
			fields: [
				'route_id',
				'stop_sequence',
				'consignee_name',
				'status',
				'eta_minutes',
				'pod_verification_status',
				'location'
			],
			route_id: { fields: ['status'] }
		},
		/** What a stop's arrival time is worked out from and written to. */
		arrivals: {
			fields: ['route_id', 'stop_sequence', 'status', 'location', 'eta_minutes', 'arrived_at']
		},
		/** What its consignee may know, which `track_delivery` answers a token with: never a position, phone or driver. */
		tracking: {
			fields: [
				'tracking_token',
				'delivery_number',
				'consignee_name',
				'address',
				'cargo_summary',
				'ordered_qty',
				'delivered_qty',
				'status',
				'eta_minutes',
				'arrived_at',
				'recipient_name',
				'pod_captured_at',
				'pod_verification_status',
				'route_id'
			],
			route_id: {
				fields: ['eta_minutes', 'vehicle_id'],
				vehicle_id: { fields: ['registration_no'] }
			}
		}
	},
	create: {
		fields: { exclude: ['status', 'pod_distance_m', 'pod_verification_status'] },
		transform: function* (changes, ctx) {
			const hashes = [
				...new Set(
					changes
						.map((c) => c.after.pod_photo_sha256)
						.filter((h): h is string => h != null && h.trim() !== '')
				)
			];
			const existingHashes = new Set(
				hashes.length === 0
					? []
					: (yield* ctx.query.deliveries({
							name: 'photo',
							where: { pod_photo_sha256: { in: hashes } },
							limit: hashes.length + 5,
							as_of: 'write'
						})).rows
							.map((r) => r.pod_photo_sha256)
							.filter((h): h is string => h != null)
			);

			const seenInBatch = new Set<string>();
			return changes.map(({ set, after }) => {
				const token =
					after.tracking_token && after.tracking_token.trim() !== ''
						? after.tracking_token.trim()
						: `TRK-${after.id.replaceAll('-', '').slice(-10).toUpperCase()}`;
				const isFinal =
					after.status === 'delivered' || after.status === 'partial' || after.status === 'failed';
				const podCapturedAt = isFinal ? (after.pod_captured_at ?? ctx.now) : after.pod_captured_at;
				const podDistanceM = computePodDistanceMeters(after.location, after.pod_location);
				const hash = after.pod_photo_sha256?.trim() || null;
				const isDup = hash !== null && (existingHashes.has(hash) || seenInBatch.has(hash));
				if (hash !== null) seenInBatch.add(hash);

				const deliveredQty =
					after.status === 'delivered' && after.delivered_qty == null
						? (after.ordered_qty ?? '1.00')
						: (after.delivered_qty ?? null);
				const verification = evaluatePodStatus({
					status: after.status ?? 'pending',
					orderedQty: after.ordered_qty ?? '1.00',
					deliveredQty,
					podSigned: after.pod_signed ?? false,
					recipientName: after.recipient_name ?? null,
					podDistanceM,
					isDuplicatePhoto: isDup
				});

				return {
					...set,
					tracking_token: token,
					...(podCapturedAt !== undefined ? { pod_captured_at: podCapturedAt } : {}),
					...(deliveredQty !== undefined ? { delivered_qty: deliveredQty } : {}),
					...(podDistanceM !== null ? { pod_distance_m: podDistanceM } : {}),
					pod_verification_status: verification
				};
			});
		},
		effect: function* (changes, ctx) {
			const withPhotos = changes.filter(
				(c) => (c.after.pod_photos?.length ?? 0) > 0 && c.after.pod_photo_sha256 == null
			);
			const routeIds = [
				...new Set(
					changes.map((c) => c.after.route_id).filter((id): id is Id<'routes'> => id != null)
				)
			];
			if (withPhotos.length === 0 && routeIds.length === 0) return;

			const deliveryUpdates: WriteInput<'deliveries.update'>[number][] = [];
			if (withPhotos.length > 0) {
				const hashesByDelivery = new Map<Id<'deliveries'>, readonly string[]>();
				const allHashes = new Set<string>();
				for (const c of withPhotos) {
					const metas = yield* Effect.forEach(c.after.pod_photos ?? [], (file: FileRef) =>
						ctx.files.meta(file).pipe(
							Effect.tapError((error) =>
								Effect.logWarning('Unable to read POD photo metadata for SHA-256 hashing', {
									deliveryId: c.after.id,
									fileId: file.id,
									error
								})
							),
							Effect.catchTag('FacilityFailure', () => Effect.succeed(null))
						)
					);
					const hashes = metas.flatMap((m) => (m?.sha256 ? [m.sha256] : []));
					hashesByDelivery.set(c.after.id, hashes);
					for (const h of hashes) allHashes.add(h);
				}
				if (allHashes.size > 0) {
					const existing = (yield* ctx.query.deliveries({
						name: 'photo',
						where: { pod_photo_sha256: { in: [...allHashes] } },
						limit: allHashes.size * 4 + 5
					})).rows;
					const ownersByHash = new Map<string, Set<string>>();
					for (const row of existing) {
						if (!row.pod_photo_sha256) continue;
						const set = ownersByHash.get(row.pod_photo_sha256) ?? new Set<string>();
						set.add(row.id);
						ownersByHash.set(row.pod_photo_sha256, set);
					}
					for (const c of withPhotos) {
						const { hash } = selectCanonicalPhotoHash({
							hashes: hashesByDelivery.get(c.after.id) ?? [],
							ownDeliveryId: c.after.id,
							ownersByHash
						});
						if (hash !== null) {
							deliveryUpdates.push({
								target: { id: c.after.id, revision: c.after.revision },
								set: { pod_photo_sha256: hash }
							});
							const set = ownersByHash.get(hash) ?? new Set<string>();
							set.add(c.after.id);
							ownersByHash.set(hash, set);
						}
					}
				}
			}

			const routeUpdates: WriteInput<'routes.update'>[number][] = [];
			if (routeIds.length > 0) {
				const { routes, deliveries } = yield* Effect.all(
					{
						routes: ctx.query.routes({
							name: 'course',
							where: {
								id: { in: routeIds },
								status: { in: ['planned', 'dispatched', 'en_route'] }
							},
							limit: routeIds.length + 5
						}),
						deliveries: ctx.query.deliveries({
							name: 'stop',
							where: { route_id: { in: routeIds }, status: { ne: 'failed' } },
							order_by: { stop_sequence: 'asc' },
							limit: routeIds.length * 100
						})
					},
					{ concurrency: 'unbounded' }
				);
				for (const r of routes.rows) {
					const pts = deliveries.rows.filter((d) => d.route_id?.id === r.id).map((d) => d.location);
					const nextDist = computeRouteDistanceKm(r.origin_location, r.destination_location, pts);
					if (nextDist !== r.planned_distance_km) {
						routeUpdates.push({
							target: { id: r.id, revision: r.revision },
							set: { planned_distance_km: nextDist }
						});
					}
				}
			}

			if (deliveryUpdates.length > 0 || routeUpdates.length > 0) {
				yield* ctx.transaction([
					...(deliveryUpdates.length > 0 ? [ctx.update.deliveries(deliveryUpdates)] : []),
					...(routeUpdates.length > 0 ? [ctx.update.routes(routeUpdates)] : [])
				]);
			}
		}
	},
	update: {
		fields: { exclude: ['tracking_token', 'pod_distance_m'] },
		transform: function* (changes, ctx) {
			for (const c of changes) {
				if (
					c.before.status === 'delivered' &&
					c.before.pod_photo_sha256 != null &&
					c.changed('pod_photo_sha256')
				) {
					return yield* ctx.refuse('errors.delivered_photo_hash_locked', {
						field: 'pod_photo_sha256'
					});
				}
			}

			// a vehicle's position moves with every ping, so only a proof that needs one reads it
			const routeIds = [
				...new Set(
					changes.flatMap((c) =>
						hasPod(c.after.status) && c.after.pod_location == null && c.after.route_id != null
							? [c.after.route_id]
							: []
					)
				)
			];
			const routesRes =
				routeIds.length > 0
					? (yield* ctx.query.routes({
							name: 'crew',
							where: { id: { in: routeIds } },
							limit: routeIds.length + 5,
							as_of: 'write'
						})).rows
					: [];
			const routeVehicleIds = [...new Set(routesRes.map((r) => r.vehicle_id))];
			const vehiclesRes =
				routeVehicleIds.length > 0
					? (yield* ctx.query.vehicles({
							name: 'position',
							where: { id: { in: routeVehicleIds } },
							limit: routeVehicleIds.length + 5,
							as_of: 'write'
						})).rows
					: [];
			const locByVehicle = new Map(vehiclesRes.map((v) => [v.id, v.last_location]));
			const vehicleLocByRoute = new Map(
				routesRes.map((r) => [r.id, locByVehicle.get(r.vehicle_id) ?? null])
			);

			const hashes = [
				...new Set(
					changes
						.map((c) => c.after.pod_photo_sha256)
						.filter((h): h is string => h != null && h.trim() !== '')
				)
			];
			const hashOwners = new Map<string, Set<string>>();
			if (hashes.length > 0) {
				const matched = (yield* ctx.query.deliveries({
					name: 'photo',
					where: { pod_photo_sha256: { in: hashes } },
					limit: hashes.length * 4 + 5,
					as_of: 'write'
				})).rows;
				for (const m of matched) {
					if (m.pod_photo_sha256) {
						const set = hashOwners.get(m.pod_photo_sha256) ?? new Set<string>();
						set.add(m.id);
						hashOwners.set(m.pod_photo_sha256, set);
					}
				}
			}

			const seenInBatch = new Map<string, string>();
			return changes.map((c) => {
				if (c.changed('status') && c.after.status === 'pending') {
					return {
						...c.set,
						eta_minutes: null,
						arrived_at: null,
						delivered_qty: null,
						recipient_name: null,
						pod_signed: false,
						pod_captured_at: null,
						pod_location: null,
						pod_distance_m: null,
						pod_photo_sha256: null,
						failure_reason: null,
						pod_verification_status: 'pending' as const
					};
				}
				const podEvidenceChanged = c.changed(
					'status',
					'delivered_qty',
					'ordered_qty',
					'pod_signed',
					'recipient_name',
					'pod_location',
					'pod_photo_sha256',
					'location'
				);
				if (!podEvidenceChanged) return c.set;

				const enteringPodState = hasPod(c.after.status);
				const podCapturedAt =
					enteringPodState && c.after.pod_captured_at == null ? ctx.now : c.after.pod_captured_at;

				const resolvedPodLoc =
					c.after.pod_location ??
					(enteringPodState && c.after.route_id != null
						? (vehicleLocByRoute.get(c.after.route_id) ?? null)
						: null);

				const podDistanceM =
					resolvedPodLoc != null
						? computePodDistanceMeters(c.after.location, resolvedPodLoc)
						: c.after.pod_distance_m;

				const hash = c.after.pod_photo_sha256?.trim() || null;
				const owners = hash !== null ? hashOwners.get(hash) : undefined;
				const seenOwner = hash !== null ? seenInBatch.get(hash) : undefined;
				const isDup =
					(owners !== undefined && [...owners].some((id) => id !== c.after.id)) ||
					(seenOwner !== undefined && seenOwner !== c.after.id);
				if (hash !== null && !seenInBatch.has(hash)) seenInBatch.set(hash, c.after.id);

				const deliveredQty =
					c.after.status === 'delivered' && c.after.delivered_qty == null
						? c.after.ordered_qty
						: c.after.delivered_qty;

				const verification = c.changed('pod_verification_status')
					? c.after.pod_verification_status
					: evaluatePodStatus({
							status: c.after.status,
							orderedQty: c.after.ordered_qty,
							deliveredQty,
							podSigned: c.after.pod_signed,
							recipientName: c.after.recipient_name,
							podDistanceM,
							isDuplicatePhoto: isDup
						});

				return {
					...c.set,
					...(c.after.status === 'delivered' || c.after.status === 'failed'
						? { eta_minutes: 0 }
						: {}),
					...(podCapturedAt !== undefined ? { pod_captured_at: podCapturedAt } : {}),
					...(resolvedPodLoc !== null && c.after.pod_location == null
						? { pod_location: resolvedPodLoc }
						: {}),
					...(podDistanceM !== undefined ? { pod_distance_m: podDistanceM } : {}),
					...(deliveredQty !== undefined ? { delivered_qty: deliveredQty } : {}),
					pod_verification_status: verification
				};
			});
		},
		effect: function* (changes, ctx) {
			const needsHash = changes.filter(
				(c) =>
					(c.after.pod_photos?.length ?? 0) > 0 &&
					((c.changed('pod_photos') && c.after.status !== 'delivered') ||
						c.after.pod_photo_sha256 == null)
			);
			const deliveryUpdates: WriteInput<'deliveries.update'>[number][] = [];
			if (needsHash.length > 0) {
				const hashesByDelivery = new Map<Id<'deliveries'>, readonly string[]>();
				const allHashes = new Set<string>();
				for (const c of needsHash) {
					const metas = yield* Effect.forEach(c.after.pod_photos ?? [], (file: FileRef) =>
						ctx.files.meta(file).pipe(
							Effect.tapError((error) =>
								Effect.logWarning('Unable to read POD photo metadata for SHA-256 hashing', {
									deliveryId: c.after.id,
									fileId: file.id,
									error
								})
							),
							Effect.catchTag('FacilityFailure', () => Effect.succeed(null))
						)
					);
					const hashes = metas.flatMap((m) => (m?.sha256 ? [m.sha256] : []));
					hashesByDelivery.set(c.after.id, hashes);
					for (const h of hashes) allHashes.add(h);
				}
				if (allHashes.size > 0) {
					const existing = (yield* ctx.query.deliveries({
						name: 'photo',
						where: { pod_photo_sha256: { in: [...allHashes] } },
						limit: allHashes.size * 4 + 5
					})).rows;
					const ownersByHash = new Map<string, Set<string>>();
					for (const row of existing) {
						if (!row.pod_photo_sha256) continue;
						const set = ownersByHash.get(row.pod_photo_sha256) ?? new Set<string>();
						set.add(row.id);
						ownersByHash.set(row.pod_photo_sha256, set);
					}
					for (const c of needsHash) {
						const { hash } = selectCanonicalPhotoHash({
							hashes: hashesByDelivery.get(c.after.id) ?? [],
							ownDeliveryId: c.after.id,
							ownersByHash
						});
						if (hash !== null && hash !== c.after.pod_photo_sha256) {
							deliveryUpdates.push({
								target: { id: c.after.id, revision: c.after.revision },
								set: { pod_photo_sha256: hash }
							});
							const set = ownersByHash.get(hash) ?? new Set<string>();
							set.add(c.after.id);
							ownersByHash.set(hash, set);
						}
					}
				}
			}

			const flagged = changes.filter((c) => {
				const isFlaggedPod = isFlaggedPodStatus(c.after.pod_verification_status);
				const isExceptionStatus = c.after.status === 'failed' || c.after.status === 'partial';
				return (
					(isExceptionStatus && c.changed('status')) ||
					(isFlaggedPod && c.changed('pod_verification_status'))
				);
			});

			const affectedRouteIds = [
				...new Set(
					changes.flatMap((c) =>
						c.changed('route_id', 'stop_sequence', 'location', 'status')
							? [c.before.route_id, c.after.route_id].filter((id): id is Id<'routes'> => id != null)
							: []
					)
				)
			];
			const alertRouteIds = [
				...new Set(
					flagged.map((c) => c.after.route_id).filter((id): id is Id<'routes'> => id != null)
				)
			];
			const allRouteIds = [...new Set([...affectedRouteIds, ...alertRouteIds])];

			const routesRows =
				allRouteIds.length > 0
					? (yield* ctx.query.routes({
							name: 'course',
							where: { id: { in: allRouteIds } },
							limit: allRouteIds.length + 5
						})).rows
					: [];
			const routeById = new Map(routesRows.map((r) => [r.id, r]));

			const alerts = flagged.map((c) => {
				const route = c.after.route_id != null ? routeById.get(c.after.route_id) : undefined;
				const { severity, summary } = classifyDeliveryAlert({
					deliveryNumber: c.after.delivery_number,
					consigneeName: c.after.consignee_name,
					status: c.after.status,
					podVerificationStatus: c.after.pod_verification_status,
					failureReason: c.after.failure_reason
				});
				return {
					...(route !== undefined ? { vehicle_id: route.vehicle_id, route_id: route.id } : {}),
					...(route?.driver_id != null ? { driver_id: route.driver_id } : {}),
					delivery_id: c.after.id,
					alert_type: 'delivery_exception' as const,
					severity,
					recorded_at: c.after.pod_captured_at ?? ctx.now,
					location: c.after.pod_location ?? c.after.location,
					summary
				};
			});

			const openAffectedRoutes = affectedRouteIds
				.map((id) => routeById.get(id))
				.filter(
					(r): r is NonNullable<typeof r> =>
						r !== undefined &&
						(r.status === 'planned' || r.status === 'dispatched' || r.status === 'en_route')
				);
			const routeUpdates: WriteInput<'routes.update'>[number][] = [];
			if (openAffectedRoutes.length > 0) {
				const openIds = openAffectedRoutes.map((r) => r.id);
				const routeStops = (yield* ctx.query.deliveries({
					name: 'stop',
					where: { route_id: { in: openIds }, status: { ne: 'failed' } },
					order_by: { stop_sequence: 'asc' },
					limit: openIds.length * 100
				})).rows;
				for (const r of openAffectedRoutes) {
					const pts = routeStops.filter((d) => d.route_id?.id === r.id).map((d) => d.location);
					const nextDist = computeRouteDistanceKm(r.origin_location, r.destination_location, pts);
					if (nextDist !== r.planned_distance_km) {
						routeUpdates.push({
							target: { id: r.id, revision: r.revision },
							set: { planned_distance_km: nextDist }
						});
					}
				}
			}

			if (deliveryUpdates.length > 0 || alerts.length > 0 || routeUpdates.length > 0) {
				yield* ctx.transaction([
					...(deliveryUpdates.length > 0 ? [ctx.update.deliveries(deliveryUpdates)] : []),
					...(alerts.length > 0 ? [ctx.create.fleet_alerts(alerts)] : []),
					...(routeUpdates.length > 0 ? [ctx.update.routes(routeUpdates)] : [])
				]);
			}
		}
	},
	delete: {
		effect: function* (changes, ctx) {
			const routeIds = [
				...new Set(
					changes.map((c) => c.before.route_id).filter((id): id is Id<'routes'> => id != null)
				)
			];
			if (routeIds.length === 0) return;
			const { routes, deliveries } = yield* Effect.all(
				{
					routes: ctx.query.routes({
						name: 'course',
						where: {
							id: { in: routeIds },
							status: { in: ['planned', 'dispatched', 'en_route'] }
						},
						limit: routeIds.length + 5
					}),
					deliveries: ctx.query.deliveries({
						name: 'stop',
						where: { route_id: { in: routeIds }, status: { ne: 'failed' } },
						order_by: { stop_sequence: 'asc' },
						limit: routeIds.length * 100
					})
				},
				{ concurrency: 'unbounded' }
			);
			const routeUpdates: WriteInput<'routes.update'>[number][] = [];
			for (const r of routes.rows) {
				const pts = deliveries.rows.filter((d) => d.route_id?.id === r.id).map((d) => d.location);
				const nextDist = computeRouteDistanceKm(r.origin_location, r.destination_location, pts);
				if (nextDist !== r.planned_distance_km) {
					routeUpdates.push({
						target: { id: r.id, revision: r.revision },
						set: { planned_distance_km: nextDist }
					});
				}
			}
			if (routeUpdates.length > 0) {
				yield* ctx.update.routes(routeUpdates);
			}
		}
	}
});
