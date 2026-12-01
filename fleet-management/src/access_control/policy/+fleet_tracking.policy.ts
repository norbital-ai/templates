import { policy } from '@norbital-ai/fuselage';

/** Public customer delivery tracking visitors: narrow `tracking` output only, never phone numbers or internal logs. */
export default policy({
	description: 'Public customer delivery tracking: narrow live status and POD summary only.',
	grants: {
		deliveries: { outputs: { tracking: {} } },
		routes: { outputs: { tracking: {} } },
		vehicles: { outputs: { tracking: {} } }
	}
});
