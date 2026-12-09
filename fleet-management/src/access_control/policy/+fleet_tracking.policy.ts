import { policy } from '@norbital-ai/fuselage';

/**
 * Public customer delivery tracking visitors: they file the token they hold as a lookup and read back only their own
 * lookups, each projecting the one delivery it matched. No grant on deliveries, routes or vehicles, so nothing lists them.
 */
export default policy({
	description:
		'Public customer delivery tracking: look up a delivery by its tracking token and read only your own lookups.',
	grants: {
		tracking_lookups: {
			create: {},
			outputs: { tracking: { where: { visitor: { eq: { var: 'actor.id' } } } } }
		}
	}
});
