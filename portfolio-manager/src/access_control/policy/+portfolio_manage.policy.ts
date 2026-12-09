import { policy } from '@norbital-ai/fuselage';

/** The portfolio owner: reads every record, maintains the book and the settings, and runs the agent by hand; reports are read-only. */
export default policy({
	description:
		'Full access to the book and the reports, configuration, and the agent that researches and reports on it.',
	capabilities: {
		apps: ['portfolio', 'configuration'],
		automations: ['portfolio_agent', 'report_pdf']
	},
	grants: {
		holding: { crud: true },
		/** Reports are what the agent saw on a day: read and delete them, never edit them. */
		report: { read: true, delete: {} },
		portfolio_settings: { crud: true, outputs: { default: {}, currency: {} } },
		sys_integration: { read: true },
		sys_envoy: { read: true },
		sys_envoy_channel: { read: true },
		report_subscription: { read: true, create: {}, delete: {} },
		/** The users who may be subscribed to the report. */
		sys_user: { read: true }
	}
});
