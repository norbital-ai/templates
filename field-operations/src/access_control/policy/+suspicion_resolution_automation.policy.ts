import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description:
		'Closes an open suspicion finding with the conclusion of the controller who started the resolution.',
	grants: {
		suspicious_activity_logs: {
			read: true,
			update: { moves: { status: ['open->resolved'] } }
		},
		// the member `resolved_by` links: a writer reads what it links, here by name only
		sys_user: { queries: { directory: {} } }
	}
});
