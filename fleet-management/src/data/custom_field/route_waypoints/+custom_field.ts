import { custom_field } from '@norbital-ai/fuselage';

const BASE_WAYPOINT_FIELDS = {
	name: { kind: 'text' },
	lat: { kind: 'number', min: -90, max: 90 },
	lng: { kind: 'number', min: -180, max: 180 },
	eta: { kind: 'time', optional: true }
} as const;

/** Ordered intermediate stops along a dispatched vehicle route. */
export default custom_field({
	description: 'Ordered GPS waypoints along a route with optional ETA and arrival time.',
	shape: {
		kind: 'union',
		by: 'status',
		many: true,
		max_items: 100,
		arms: {
			pending: {
				...BASE_WAYPOINT_FIELDS
			},
			arrived: {
				...BASE_WAYPOINT_FIELDS,
				arrived_at: { kind: 'time', optional: true }
			},
			skipped: {
				...BASE_WAYPOINT_FIELDS
			}
		}
	}
});
