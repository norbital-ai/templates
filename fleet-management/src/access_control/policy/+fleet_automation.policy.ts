import { policy } from '@norbital-ai/fuselage';

export default policy({
	description:
		'Background system authority for GPS transponder sync & webhooks, live ETA refresh, fleet health/compliance checks, and WhatsApp/email POD & log filing.',
	grants: {
		vehicles: { outputs: { default: {} }, update: {} },
		routes: { outputs: { default: {} }, create: {}, update: { moves: 'all' } },
		deliveries: { outputs: { default: {} }, update: { moves: 'all' } },
		vehicle_logs: { outputs: { default: {} }, create: {}, update: { moves: 'all' } },
		fleet_alerts: { outputs: { default: {} }, create: {}, update: { moves: 'all' } },
		geofences: { outputs: { default: {} } },
		drivers: { outputs: { default: {} } },
		sys_integration: { outputs: { default: {} } },
		sys_message: { outputs: { default: {} } },
		sys_conversation: { outputs: { default: {} } }
	}
});
