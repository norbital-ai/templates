import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'member',
	description:
		'Read-only visibility across vehicles, routes, deliveries & POD, vehicle logs, fleet alerts, geofences, and drivers, in both apps.',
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
