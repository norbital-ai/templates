import { policy } from '@norbital-ai/fuselage';
/**
 * The resolve automation's authority: it closes an open finding once, and `resolved_by` is the controller the run's
 * trigger names, never a value a person types. No member holds it.
 */
export default policy({
	description:
		'Closes an open suspicion finding with the conclusion of the controller who started the resolution.',
	grants: {
		suspicious_activity_logs: { read: true, update: {} },
		// the member `resolved_by` links: a writer reads what it links, here by name only
		sys_user: { outputs: { directory: {} } }
	}
});
