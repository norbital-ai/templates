import type { Id, QueryRow } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import type { GeoPoint } from '../../lib/geo.js';

/** The unrouted queue: stops no route makes yet. */
export const QUEUE = { route_id: { is_null: true }, status: { eq: 'pending' } } as const;

/** The routes still to finish, drafts included. */
export const open_routes = (ctx: PageContext) =>
	ctx.query.routes({
		name: 'board',
		where: { status: { in: ['planned', 'dispatched', 'en_route'] } },
		order_by: { planned_departure: 'asc' },
		limit: 200
	});

/** The stops on those routes. */
export const open_stops = (ctx: PageContext) =>
	ctx.query.deliveries({
		name: 'stop',
		where: { route_id: { is: { status: { in: ['planned', 'dispatched', 'en_route'] } } } },
		order_by: { stop_sequence: 'asc' },
		limit: 2_000
	});

/** The unrouted queue's pins; its table pages the rest. */
export const unrouted_stops = (ctx: PageContext) =>
	ctx.query.deliveries({
		name: 'stop',
		where: QUEUE,
		order_by: { created_at: 'asc' },
		limit: 300
	});

/** The open alerts' pins; their table pages the rest. */
export const open_alerts = (ctx: PageContext) =>
	ctx.query.fleet_alerts({
		name: 'row',
		where: { status: { in: ['open', 'acknowledged'] } },
		order_by: { recorded_at: 'desc' },
		limit: 200
	});

export type BoardRoute = QueryRow<'routes', 'board'>;
export type BoardStop = QueryRow<'deliveries', 'stop'>;
export type BoardAlert = QueryRow<'fleet_alerts', 'row'>;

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

export const select_stop = (stop: BoardStop, route: BoardRoute | undefined): BoardSelection => ({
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
