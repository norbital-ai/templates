import { custom_field } from '@norbital-ai/fuselage';

/** Compressed Ramer-Douglas-Peucker GPS trip trail stored directly on a route record. */
export default custom_field({
	description: 'Simplified GPS breadcrumb trail recorded along a dispatched or unscheduled trip.',
	shape: {
		kind: 'object',
		many: true,
		// `appendCompressedTrackPoint` keeps at most 60 simplified points
		max_items: 60,
		fields: {
			lat: { kind: 'number', min: -90, max: 90 },
			lng: { kind: 'number', min: -180, max: 180 },
			at: { kind: 'instant' },
			speed_kmh: { kind: 'number', min: 0 }
		}
	}
});
