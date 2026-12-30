import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'member',
	extends: ['fleet_operations'],
	description:
		'Full fleet operations and configuration authority: manage circle/polygon geofences, driver directory, and GPS transponder / Google Routes / channel connections.',
	grants: {
		geofences: { crud: true },
		drivers: { crud: true },
		sys_integration: { crud: true }
	}
});
