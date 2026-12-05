import { BigDecimal } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { haversineMeters, toDecimal } from '../../../../lib/geo.js';

const ZERO = BigDecimal.fromBigInt(0n);
const MAX_POD_DISTANCE_M = 300;

const createColumns = [
	'route_id',
	'stop_sequence',
	'do_reference',
	'consignee_name',
	'consignee_phone',
	'address',
	'location',
	'cargo_summary',
	'ordered_qty',
	'delivered_qty',
	'tracking_token',
	'recipient_name',
	'pod_signed',
	'pod_captured_at',
	'pod_location',
	'pod_photos',
	'pod_photo_sha256',
	'failure_reason',
	'source_message_id',
	'notes'
] as const;

const updateColumns = [
	'route_id',
	'stop_sequence',
	'do_reference',
	'consignee_name',
	'consignee_phone',
	'address',
	'location',
	'cargo_summary',
	'ordered_qty',
	'delivered_qty',
	'status',
	'recipient_name',
	'pod_signed',
	'pod_captured_at',
	'pod_location',
	'pod_photos',
	'pod_photo_sha256',
	'pod_verification_status',
	'failure_reason',
	'source_message_id',
	'notes'
] as const;

type DeliveryStatus = 'pending' | 'en_route' | 'arrived' | 'delivered' | 'partial' | 'failed';
type PodStatus =
	'pending' | 'verified' | 'off_site' | 'unsigned' | 'quantity_mismatch' | 'duplicate_photo';

function evaluatePodStatus(args: {
	readonly status: DeliveryStatus;
	readonly orderedQty: string;
	readonly deliveredQty: string | null;
	readonly podSigned: boolean;
	readonly recipientName: string | null;
	readonly podDistanceM: number | null;
	readonly isDuplicatePhoto: boolean;
}): PodStatus {
	if (args.status !== 'delivered' && args.status !== 'partial') return 'pending';
	if (args.isDuplicatePhoto) return 'duplicate_photo';
	if (args.podDistanceM != null && args.podDistanceM > MAX_POD_DISTANCE_M) return 'off_site';
	const ordered = toDecimal(args.orderedQty, ZERO);
	const delivered = args.deliveredQty != null ? toDecimal(args.deliveredQty, ZERO) : ordered;
	if (args.status === 'partial' || !BigDecimal.equals(delivered, ordered)) {
		return 'quantity_mismatch';
	}
	if (!args.podSigned || !args.recipientName || args.recipientName.trim() === '') {
		return 'unsigned';
	}
	return 'verified';
}

/**
 * Multi-stop Delivery Orders & Proof of Delivery (POD) nested under routes.
 * Optional `route_id` allows unassigned backlog and rescheduling failed stops onto new routes.
 */
export default model('deliveries', {
	description:
		'Multi-stop delivery orders with customer tracking tokens, GPS-verified Proof of Delivery (POD), photo deduplication, and delivery exception alerting.',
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
				en_route: { to: ['arrived', 'delivered', 'partial', 'failed'] },
				arrived: { to: ['delivered', 'partial', 'failed'] },
				partial: { to: ['delivered'] },
				failed: { to: ['pending'] },
				delivered: { to: [] }
			}
		},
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
			except: ['notes', 'pod_verification_status']
		}
	},
	indexes: {
		by_route_seq: { on: ['route_id', 'stop_sequence'] },
		by_status: { on: ['status', 'pod_verification_status'] },
		by_photo_hash: { on: ['pod_photo_sha256'] },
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
	outputs: {
		default: {
			fields: 'all',
			route_id: { fields: ['route_number', 'title', 'status', 'vehicle_id', 'driver_id'] }
		},
		tracking: {
			fields: [
				'delivery_number',
				'tracking_token',
				'route_id',
				'stop_sequence',
				'consignee_name',
				'address',
				'location',
				'cargo_summary',
				'ordered_qty',
				'delivered_qty',
				'status',
				'recipient_name',
				'pod_signed',
				'pod_captured_at',
				'pod_verification_status'
			],
			route_id: {
				fields: [
					'route_number',
					'title',
					'status',
					'origin_name',
					'destination_name',
					'eta_minutes',
					'vehicle_id'
				],
				vehicle_id: {
					fields: [
						'registration_no',
						'vehicle_name',
						'vehicle_type',
						'status',
						'last_location',
						'current_speed_kmh',
						'heading_deg',
						'last_ping_at'
					]
				}
			}
		}
	},
	create: {
		fields: [...createColumns],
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
					: (yield* ctx.query({
							deliveries: {
								where: { pod_photo_sha256: { in: hashes } },
								fields: ['pod_photo_sha256'],
								limit: hashes.length + 5,
								as_of: 'act'
							}
						})).deliveries.rows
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
				const podDistanceM =
					after.pod_location != null
						? Math.round(haversineMeters(after.location, after.pod_location))
						: null;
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
		}
	},
	update: {
		fields: [...updateColumns],
		transform: function* (changes, ctx) {
			const routeIds = [
				...new Set(
					changes
						.map((c) => c.after.route_id)
						.filter((id): id is NonNullable<typeof id> => id != null)
				)
			];
			const routesRes =
				routeIds.length > 0
					? (yield* ctx.query({
							routes: {
								where: { id: { in: routeIds } },
								fields: ['vehicle_id'],
								limit: routeIds.length + 5,
								as_of: 'act'
							}
						})).routes.rows
					: [];
			const routeVehicleIds = [...new Set(routesRes.map((r) => r.vehicle_id))];
			const vehiclesRes =
				routeVehicleIds.length > 0
					? (yield* ctx.query({
							vehicles: {
								where: { id: { in: routeVehicleIds } },
								fields: ['last_location'],
								limit: routeVehicleIds.length + 5,
								as_of: 'act'
							}
						})).vehicles.rows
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
				const matched = (yield* ctx.query({
					deliveries: {
						where: { pod_photo_sha256: { in: hashes } },
						fields: ['pod_photo_sha256'],
						limit: hashes.length * 4 + 5,
						as_of: 'act'
					}
				})).deliveries.rows;
				for (const m of matched) {
					if (m.pod_photo_sha256) {
						const set = hashOwners.get(m.pod_photo_sha256) ?? new Set<string>();
						set.add(m.id);
						hashOwners.set(m.pod_photo_sha256, set);
					}
				}
			}

			return changes.map((c) => {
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

				const enteringPodState =
					c.after.status === 'delivered' ||
					c.after.status === 'partial' ||
					c.after.status === 'failed';
				const podCapturedAt =
					enteringPodState && c.after.pod_captured_at == null ? ctx.now : c.after.pod_captured_at;

				const resolvedPodLoc =
					c.after.pod_location ??
					(enteringPodState && c.after.route_id != null
						? (vehicleLocByRoute.get(c.after.route_id) ?? null)
						: null);

				const podDistanceM =
					resolvedPodLoc != null
						? Math.round(haversineMeters(c.after.location, resolvedPodLoc))
						: c.after.pod_distance_m;

				const hash = c.after.pod_photo_sha256?.trim() || null;
				const owners = hash !== null ? hashOwners.get(hash) : undefined;
				const isDup = owners !== undefined && [...owners].some((id) => id !== c.after.id);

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
			const flagged = changes.filter((c) => {
				const isFlaggedPod =
					c.after.pod_verification_status === 'off_site' ||
					c.after.pod_verification_status === 'unsigned' ||
					c.after.pod_verification_status === 'quantity_mismatch' ||
					c.after.pod_verification_status === 'duplicate_photo';
				const isExceptionStatus = c.after.status === 'failed' || c.after.status === 'partial';
				return (
					(isExceptionStatus && c.changed('status')) ||
					(isFlaggedPod && c.changed('pod_verification_status'))
				);
			});
			if (flagged.length === 0) return;

			const routeIds = [
				...new Set(
					flagged
						.map((c) => c.after.route_id)
						.filter((id): id is NonNullable<typeof id> => id != null)
				)
			];
			if (routeIds.length === 0) return;

			const { routes } = yield* ctx.query({
				routes: {
					where: { id: { in: routeIds } },
					fields: ['vehicle_id', 'driver_id'],
					limit: routeIds.length + 5
				}
			});
			const routeById = new Map(routes.rows.map((r) => [r.id, r]));

			const alerts = flagged.flatMap((c) => {
				const route = c.after.route_id != null ? routeById.get(c.after.route_id) : undefined;
				if (!route) return [];
				const isCritical =
					c.after.status === 'failed' ||
					c.after.pod_verification_status === 'duplicate_photo' ||
					c.after.pod_verification_status === 'off_site';
				const reason =
					c.after.status === 'failed'
						? `failed (${c.after.failure_reason ?? 'unspecified'})`
						: `POD flagged: ${c.after.pod_verification_status.replaceAll('_', ' ')}`;
				return [
					{
						vehicle_id: route.vehicle_id,
						...(route.driver_id != null ? { driver_id: route.driver_id } : {}),
						route_id: route.id,
						delivery_id: c.after.id,
						alert_type: 'delivery_exception' as const,
						severity: isCritical ? ('critical' as const) : ('warning' as const),
						recorded_at: c.after.pod_captured_at ?? ctx.now,
						location: c.after.pod_location ?? c.after.location,
						summary: `${c.after.delivery_number} (${c.after.consignee_name}) — ${reason}.`
					}
				];
			});

			if (alerts.length > 0) {
				yield* ctx.act({ 'fleet_alerts.create': alerts });
			}
		}
	},
	delete: {}
});
