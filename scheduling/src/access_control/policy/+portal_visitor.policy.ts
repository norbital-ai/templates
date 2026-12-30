import { policy } from '@norbital-ai/fuselage';

/** Unauthenticated booking portal visitors: active services and published open start times only. */
export default policy({
	audience: 'visitor',
	description: 'Portal visitors: active services and published open start times.',
	grants: {
		services: { queries: { portal: { where: { active: { eq: true } } } } },
		openings: { queries: { portal: {} } }
	}
});
