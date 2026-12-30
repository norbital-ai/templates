import { policy } from '@norbital-ai/fuselage';

/** Calendar activity projection can cancel/reinstate meetings without broad workflow transition authority. */
export default policy({
	audience: 'system',
	description: 'Registers calendar appointments under their matched clients and jobs.',
	grants: {
		companies: { read: true },
		sys_user: { read: true },
		// a synced meeting names its Google Calendar account (`calendar_account`): the ref must be readable
		sys_integration: { read: true },
		calendar_entries: { read: true },
		contacts: { queries: { crm: {} } },
		projects: { read: true },
		activities: {
			read: true,
			create: {},
			update: { moves: { status: ['open->cancelled', 'cancelled->open'] } }
		}
	}
});
