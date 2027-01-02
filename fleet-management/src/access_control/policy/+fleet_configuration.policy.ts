import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'member',
	extends: ['fleet_operations'],
	description:
		'Full fleet operations and configuration authority: manage circle/polygon geofences and driver directory.',
	grants: {
		geofences: { crud: true },
		drivers: { crud: true }
	}
});
