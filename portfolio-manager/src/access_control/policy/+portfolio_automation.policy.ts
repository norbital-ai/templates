import { policy } from '@norbital-ai/fuselage';

/**
 * What the daily agent holds: read the book, the settings, the subscribers and the envoy's accounts, write the research
 * on each line and the day's report.
 */
export default policy({
	description:
		'The daily portfolio agent: read the book and the settings, write the research and the report.',
	grants: {
		holding: { read: true, update: {} },
		report: { read: true, create: {}, update: {} },
		portfolio_settings: { read: true },
		/** Every subscriber, notified directly. */
		report_subscription: { read: true },
		/** The accounts an envoy is deployed on: the report goes out through them. */
		sys_integration: { read: true },
		sys_envoy: { read: true },
		sys_envoy_channel: { read: true }
	}
});
