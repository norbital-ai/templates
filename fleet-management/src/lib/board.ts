// Client PageContext query helpers and board selection state for the Operations board.
import type { Id, QueryRow } from '@norbital-ai/fuselage';
import type { PageContextFor } from '@norbital-ai/fuselage/page';
import type { GeoPoint } from '../service/geo/+service.ts';

export const QUEUE = { route_id: { is_null: true }, status: { eq: 'pending' } } as const;

export const open_routes = (ctx: PageContextFor<{ query: { routes: 'board' } }>) =>
	ctx.query.routes({
		name: 'board',
		where: { status: { in: ['planned', 'dispatched', 'en_route'] } },
		order_by: { planned_departure: 'asc' },
		limit: 200
	});

export const open_stops = (ctx: PageContextFor<{ query: { deliveries: 'stop' } }>) =>
	ctx.query.deliveries({
		name: 'stop',
		where: { route_id: { is: { status: { in: ['planned', 'dispatched', 'en_route'] } } } },
		order_by: { stop_sequence: 'asc' },
		limit: 500
	});

export const queued_count = (ctx: PageContextFor<{ query: { deliveries: 'stop' } }>) =>
	ctx.query.deliveries({ name: 'stop', where: QUEUE, aggregate: { count: true } });

export const unrouted_stops = (ctx: PageContextFor<{ query: { deliveries: 'stop' } }>) =>
	ctx.query.deliveries({
		name: 'stop',
		where: QUEUE,
		order_by: { created_at: 'asc' },
		limit: 300
	});

export const open_alerts = (ctx: PageContextFor<{ query: { fleet_alerts: 'row' } }>) =>
	ctx.query.fleet_alerts({
		name: 'row',
		where: { status: { in: ['open', 'acknowledged'] } },
		order_by: { recorded_at: 'desc' },
		limit: 200
	});

export type BoardRoute = QueryRow<'routes', 'board'>;
export type BoardStop = QueryRow<'deliveries', 'stop'>;
export type BoardAlert = QueryRow<'fleet_alerts', 'row'>;

export type BoardSelection = {
	readonly model: 'routes' | 'deliveries' | 'fleet_alerts';
	readonly id: string;
	readonly label: string;
	readonly location: GeoPoint | null;
	readonly route_id: string | null;
	readonly vehicle_id: Id<'vehicles'> | null;
};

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
	'var(--brand)',
	'var(--chart-2)',
	'var(--chart-1)',
	'var(--info)',
	'var(--success)',
	'var(--chart-5)',
	'var(--chart-3)',
	'var(--chart-4)'
] as const;

export const route_color = (routes: readonly BoardRoute[], route: BoardRoute): string => {
	const index = routes.indexOf(route);
	return ROUTE_COLORS[(index < 0 ? 0 : index) % ROUTE_COLORS.length] ?? 'var(--brand)';
};
