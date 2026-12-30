import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description:
		'Background system authority for route planning, GPS transponder sync & webhooks, live ETA refresh, fleet health/compliance checks, and WhatsApp/email POD & log filing.',
	grants: {
		vehicles: { read: true, update: {} },
		routes: { read: true, create: {}, update: { moves: 'all' } },
		deliveries: { read: true, update: { moves: 'all' } },
		vehicle_logs: { read: true, create: {}, update: { moves: 'all' } },
		fleet_alerts: { read: true, create: {}, update: { moves: 'all' } },
		geofences: { read: true },
		drivers: { read: true },
		sys_integration: { read: true },
		sys_message: { read: true },
		sys_conversation: { read: true }
	}
});
