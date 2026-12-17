import { policy } from '@norbital-ai/fuselage';

export default policy({
	description: 'Lets the daily checks find who to tell and remember what was told.',
	grants: {
		sys_user: { read: true },
		sys_team: { read: true },
		check_alerts: { crud: true }
	}
});
