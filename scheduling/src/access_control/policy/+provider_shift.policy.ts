import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description: 'Shift-check automations: record a provider’s confirmation or unavailability.',
	grants: {
		providers: { read: true },
		appointments: {
			queries: { provider: {} },
			update: { fields: ['shift_check'] }
		}
	}
});
