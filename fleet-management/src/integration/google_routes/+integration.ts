import { integration } from '@norbital-ai/fuselage';

/** Optional Google Routes integration: how long routes take in traffic. Its cost grows with the stops driven to. */
export default integration('google_routes', {
	description: 'integrations.google_routes.description',
	driver: 'http',
	credential: { api_key: { kind: 'text' } },
	http: {
		base_url: 'https://routes.googleapis.com',
		auth: { header: { name: 'X-Goog-Api-Key', value: 'api_key' } },
		allow: {
			methods: ['POST'],
			paths: ['/directions/**', '/distanceMatrix/**']
		}
	},
	rate: '10/s'
});
