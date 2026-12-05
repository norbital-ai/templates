import { policy } from '@norbital-ai/fuselage';

export default policy({
	description:
		'Isolated configuration authority: manage circle/polygon geofences, driver directory, and GPS transponder / Google Routes / channel connections.',
	capabilities: { apps: ['configuration'] },
	grants: {
		geofences: { crud: true },
		drivers: { crud: true },
		sys_integration: { crud: true }
	}
});
