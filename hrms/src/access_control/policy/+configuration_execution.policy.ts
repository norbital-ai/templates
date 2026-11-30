import { policy } from '@norbital-ai/fuselage';
import { READ_ALL, CONFIGURATION } from './grants.js';

export default policy({
	description:
		'Canonical jurisdiction configuration research and cloning. This policy is held only by declared system automations.',
	grants: { ...READ_ALL, ...CONFIGURATION },
	capabilities: {
		tools: ['web_search', 'browser']
	}
});
