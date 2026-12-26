import { policy } from '@norbital-ai/fuselage';
import { OWNER_HOLDING_FIELDS } from '../../data/model/holding/fields.ts';

export default policy({
	description:
		'Full access to the book and the reports, configuration, and the agent that researches and reports on it.',
	capabilities: {
		apps: ['portfolio', 'configuration'],
		automations: ['portfolio_agent', 'report_pdf']
	},
	grants: {
		holding: {
			read: true,
			create: {},
			update: { fields: OWNER_HOLDING_FIELDS },
			delete: {}
		},
		report: { read: true, delete: {} },
		portfolio_settings: { crud: true, queries: { default: {}, currency: {} } },
		sys_integration: { read: true },
		sys_envoy: { read: true },
		sys_envoy_channel: { read: true },
		report_subscription: { read: true, create: {}, delete: {} },
		sys_user: { read: true }
	}
});
