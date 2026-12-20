import { policy } from '@norbital-ai/fuselage';

export default policy({
	description:
		'Lets the daily checks find who to tell, remember what was told, and let go of a reservation whose date has passed.',
	grants: {
		sys_user: { read: true },
		sys_team: { read: true },
		check_alerts: { crud: true },
		order_lines: { outputs: { default: {} }, update: { fields: ['reserved'] } }
	}
});
