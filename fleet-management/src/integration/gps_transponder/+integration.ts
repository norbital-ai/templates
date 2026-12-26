import { integration } from '@norbital-ai/fuselage';
import { transponderPositionsStamp } from '../../data/model/vehicles/telemetry.js';

export default integration('gps_transponder', {
	description: 'integrations.gps_transponder.description',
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
	every: '5min',
	test: function* (ctx) {
		yield* ctx.request({
			method: 'GET',
			path: ctx.configuration.poll_path || '/api/positions',
			output: { kind: 'json' }
		});
	},
	check: function* (ctx) {
		const payload = yield* ctx.request({
			method: 'GET',
			path: ctx.configuration.poll_path || '/api/positions',
			output: { kind: 'json' }
		});
		return {
			'vehicles.transponder': transponderPositionsStamp(payload, ctx.now)
		};
	}
});
