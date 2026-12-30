import { policy } from '@norbital-ai/fuselage';
import { AGENT_HOLDING_FIELDS } from '../../service/holding/+service.ts';

export default policy({
	audience: 'system',
	description:
		'The daily portfolio agent: read the book and the settings, write the research and the report.',
	grants: {
		holding: { read: true, update: { fields: AGENT_HOLDING_FIELDS } },
		report: { read: true, create: {}, update: {} },
		portfolio_settings: { read: true },
		report_subscription: { read: true },
		sys_integration: { read: true },
		sys_envoy: { read: true },
		sys_envoy_channel: { read: true }
	}
});
