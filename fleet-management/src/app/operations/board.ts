import type { Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import type { GeoPoint } from '../../lib/geo.js';

/** The unrouted queue: stops no route makes yet. */
export const QUEUE = { route_id: { is_null: true }, status: { eq: 'pending' } } as const;

/** The routes still to finish, drafts included, and the stops on them. */
export const open_routes = (ctx: PageContext) =>
	ctx.query({
		routes: {
			where: { status: { in: ['planned', 'dispatched', 'en_route'] } },
			fields: [
				'revision',
				'route_number',
				'title',
				'status',
				'origin_location',
				'destination_name',
				'destination_location',
				'eta_minutes',
				'vehicle_id',
				'driver_id'
			],
			vehicle_id: { fields: ['registration_no', 'last_location'] },
			driver_id: { fields: ['full_name'] },
			order_by: { planned_departure: 'asc' },
			limit: 200
		},
		deliveries: {
			where: { route_id: { is: { status: { in: ['planned', 'dispatched', 'en_route'] } } } },
			fields: [
				'route_id',
				'stop_sequence',
				'consignee_name',
				'status',
				'pod_verification_status',
				'location'
			],
			order_by: { stop_sequence: 'asc' },
			limit: 2_000
		}
	});

/** The unrouted queue's pins; its table pages the rest. */
export const unrouted_stops = (ctx: PageContext) =>
	ctx.query({
		deliveries: {
			where: QUEUE,
			fields: ['consignee_name', 'location'],
			order_by: { created_at: 'asc' },
			limit: 300
		}
	});

/** The open alerts' pins; their table pages the rest. */
export const open_alerts = (ctx: PageContext) =>
	ctx.query({
		fleet_alerts: {
			where: { status: { in: ['open', 'acknowledged'] } },
			fields: ['alert_number', 'alert_type', 'severity', 'location', 'vehicle_id', 'route_id'],
			order_by: { recorded_at: 'desc' },
			limit: 200
		}
	});

type OpenRoutes = NonNullable<ReturnType<typeof open_routes>['current']>;
export type BoardRoute = OpenRoutes['routes']['rows'][number];
export type BoardStop = OpenRoutes['deliveries']['rows'][number];
export type QueuedStop = NonNullable<
	ReturnType<typeof unrouted_stops>['current']
>['deliveries']['rows'][number];
export type BoardAlert = NonNullable<
	ReturnType<typeof open_alerts>['current']
>['fleet_alerts']['rows'][number];

/** The record in focus, on the map and in the panel beside it. */
export type BoardSelection = {
	readonly model: 'routes' | 'deliveries' | 'fleet_alerts';
	readonly id: string;
	readonly label: string;
	readonly location: GeoPoint | null;
	readonly route_id: string | null;
	readonly vehicle_id: Id<'vehicles'> | null;
};

/** Who drives a route, as the board names it. */
export const route_label = (route: BoardRoute): string =>
	route.driver_id?.full_name ?? route.vehicle_id?.registration_no ?? route.title;

export const select_route = (route: BoardRoute): BoardSelection => ({
	model: 'routes',
	id: route.id,
	label: route_label(route),
	location: null,
	route_id: route.id,
	vehicle_id: route.vehicle_id?.id ?? null
});

export const select_stop = (
	stop: QueuedStop | BoardStop,
	route: BoardRoute | undefined
): BoardSelection => ({
	model: 'deliveries',
	id: stop.id,
	label: stop.consignee_name,
	location: stop.location,
	route_id: route?.id ?? null,
	vehicle_id: route?.vehicle_id?.id ?? null
});

export const select_alert = (alert: BoardAlert): BoardSelection => ({
	model: 'fleet_alerts',
	id: alert.id,
	label: alert.alert_number,
	location: alert.location,
	route_id: alert.route_id,
	vehicle_id: alert.vehicle_id
});

const ROUTE_COLORS = [
	'#2563eb',
	'#0d9488',
	'#d97706',
	'#7c3aed',
	'#db2777',
	'#059669',
	'#ea580c',
	'#4f46e5'
];
/** Each route's colour, on the map and beside its name. */
export const route_color = (routes: readonly BoardRoute[], route: BoardRoute): string =>
	ROUTE_COLORS[routes.indexOf(route) % ROUTE_COLORS.length] ?? 'var(--brand)';
