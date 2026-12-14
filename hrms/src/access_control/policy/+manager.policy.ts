import { policy } from '@norbital-ai/fuselage';
import { NON_CONFIDENTIAL_ENTITY, scopedReadGrants } from './grants.js';

export default policy({
	description:
		'L1 read-only oversight of non-confidential companies only. No automation starts or decisions.',
	capabilities: { apps: ['hr_controller', 'work'] },
	grants: scopedReadGrants(NON_CONFIDENTIAL_ENTITY)
});
