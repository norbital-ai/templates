import { policy } from '@norbital-ai/fuselage';

export default policy({
	description:
		'Read-only visibility across vehicles, routes, deliveries & POD, vehicle logs, fleet alerts, geofences, and drivers, in both apps.',
	capabilities: { apps: ['operations', 'configuration'] },
	grants: {
		vehicles: { read: true },
		routes: { read: true },
		deliveries: { read: true },
		vehicle_logs: { read: true },
		fleet_alerts: { read: true },
		geofences: { read: true },
		drivers: { read: true }
	}
});
