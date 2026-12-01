import { policy } from '@norbital-ai/fuselage';

export default policy({
	description:
		'Read-only visibility across vehicles, routes, deliveries & POD, vehicle logs, fleet alerts, geofences, and drivers.',
	capabilities: { apps: ['operations'] },
	grants: {
		vehicles: { outputs: { default: {} } },
		routes: { outputs: { default: {} } },
		deliveries: { outputs: { default: {} } },
		vehicle_logs: { outputs: { default: {} } },
		fleet_alerts: { outputs: { default: {} } },
		geofences: { outputs: { default: {} } },
		drivers: { outputs: { default: {} } }
	}
});
