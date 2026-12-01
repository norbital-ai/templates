import { policy } from '@norbital-ai/fuselage';

export default policy({
	description:
		'Operational dispatch authority: manage vehicles, routes, multi-stop deliveries & POD, vehicle logs (DVIR, maintenance, fuel, incidents), alerts, and operational automations.',
	grants: {
		vehicles: { outputs: { default: {} }, create: {}, update: {}, delete: {} },
		routes: { outputs: { default: {} }, create: {}, update: { moves: 'all' }, delete: {} },
		deliveries: { outputs: { default: {} }, create: {}, update: { moves: 'all' }, delete: {} },
		vehicle_logs: { outputs: { default: {} }, create: {}, update: { moves: 'all' }, delete: {} },
		fleet_alerts: { outputs: { default: {} }, create: {}, update: { moves: 'all' } }
	},
	capabilities: {
		automations: ['refresh_route_eta', 'check_fleet_health'],
		syncs: ['vehicles.transponder']
	}
});
