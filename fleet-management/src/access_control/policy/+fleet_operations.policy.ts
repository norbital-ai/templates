import { policy } from '@norbital-ai/fuselage';

export default policy({
	description:
		'Operational dispatch authority: manage vehicles, routes, multi-stop deliveries & POD, vehicle logs (DVIR, maintenance, fuel, incidents), alerts, and operational automations.',
	grants: {
		vehicles: { crud: true },
		routes: { crud: true, update: { moves: 'all' } },
		deliveries: { crud: true, update: { moves: 'all' } },
		vehicle_logs: { crud: true, update: { moves: 'all' } },
		fleet_alerts: { read: true, create: {}, update: { moves: 'all' } }
	},
	capabilities: {
		automations: ['plan_routes', 'refresh_route_eta', 'check_fleet_health'],
		syncs: ['vehicles.transponder']
	}
});
