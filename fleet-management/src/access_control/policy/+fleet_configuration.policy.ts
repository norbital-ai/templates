import { policy } from '@norbital-ai/fuselage';

export default policy({
	description:
		'Isolated configuration authority: manage circle/polygon geofences, driver directory, and GPS transponder / Google Routes / channel connections.',
	capabilities: { apps: ['configuration'] },
	grants: {
		geofences: { outputs: { default: {} }, create: {}, update: {}, delete: {} },
		drivers: { outputs: { default: {} }, create: {}, update: {}, delete: {} },
		sys_integration: { outputs: { default: {} }, create: {}, update: {}, delete: {} }
	}
});
