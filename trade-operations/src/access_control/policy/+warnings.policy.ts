import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	extends: ['reports'],
	description:
		'Lets the warnings find who to tell, remember what was told, and clear away a reservation whose date has passed.',
	grants: {
		sys_user: { read: true },
		sys_team: { read: true },
		check_alerts: { crud: true },
		order_lines: { queries: { default: {} }, update: { fields: ['reserved'] } }
	}
});
