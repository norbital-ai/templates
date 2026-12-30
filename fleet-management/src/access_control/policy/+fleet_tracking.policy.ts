import { policy } from '@norbital-ai/fuselage';

/**
 * Public customer delivery tracking visitors: they ask `track_delivery` about the token they hold, and nothing else. No
 * grant, so they read and list nothing.
 */
export default policy({
	audience: 'visitor',
	description:
		'Public customer delivery tracking: look up the one delivery a tracking token names.',
	grants: {}
});
