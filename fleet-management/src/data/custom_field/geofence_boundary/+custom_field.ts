import { custom_field } from '@norbital-ai/fuselage';

/** Closed polygon ring vertices for non-circular geofences (industrial yards, ports, corridors). */
export default custom_field({
	description: 'Ordered WGS84 polygon vertices defining a custom geofence boundary.',
	shape: {
		kind: 'object',
		many: true,
		max_items: 500,
		fields: {
			lat: { kind: 'number', min: -90, max: 90 },
			lng: { kind: 'number', min: -180, max: 180 }
		}
	}
});
