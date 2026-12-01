import { integration } from '@norbital-ai/fuselage';

/**
 * Traccar-compatible & generic GPS transponder telematics gateway.
 * Verified HMAC-SHA256 webhooks immediately wake `vehicles.sync.transponder`, while
 * periodic HTTP polling catches any missed fixes automatically with zero raw ping storage.
 */
export default integration('gps_transponder', {
	description:
		'Traccar-compatible GPS transponder gateway receiving live location, speed, heading, ignition, odometer, and fuel fixes via signed webhooks and scheduled HTTP polling.',
	driver: 'http',
	configuration: {
		base_url: { kind: 'text', default: 'https://telematics.example.com' },
		poll_path: { kind: 'text', default: '/api/positions' }
	},
	credential: {
		api_key: { kind: 'text' },
		webhook_secret: { kind: 'text' }
	},
	http: {
		base_url: 'base_url',
		auth: { bearer: 'api_key' },
		allow: {
			methods: ['GET'],
			paths: ['/**']
		}
	},
	webhook: {
		verify: { scheme: 'hmac-sha256', secret: 'webhook_secret' }
	},
	rate: '20/s',
	test: function* (ctx) {
		yield* ctx.request({
			method: 'GET',
			path: ctx.configuration.poll_path || '/api/positions',
			output: { kind: 'json' }
		});
	}
});
