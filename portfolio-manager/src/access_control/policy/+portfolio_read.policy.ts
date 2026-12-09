import { policy } from '@norbital-ai/fuselage';

const SELF = { user: { eq: { var: 'actor.id' } } } as const;

/** A viewer: reads the book and the reports, downloads a report, and subscribes or unsubscribes themselves to the daily report. */
export default policy({
	description:
		'Read-only access to the holdings and the daily reports, and the viewer’s own subscription to the report.',
	capabilities: { apps: ['portfolio'], automations: ['report_pdf'] },
	grants: {
		holding: { read: true },
		report: { read: true },
		/** Narrow non-sensitive read of base currency so Holdings formats values cleanly without exposing setup/channels. */
		portfolio_settings: { outputs: { currency: {} } },
		/** Only their own row: create and delete it for themselves, never for someone else. */
		report_subscription: {
			read: { where: SELF },
			create: { where: SELF, refuse: 'errors.own_subscription' },
			delete: { where: SELF, refuse: 'errors.own_subscription' }
		}
	}
});
