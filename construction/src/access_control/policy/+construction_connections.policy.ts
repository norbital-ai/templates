import { policy } from '@norbital-ai/fuselage';

/** Personal WhatsApp & email connection management and Configuration app access. */
export default policy({
	description: 'Connect personal WhatsApp and email accounts and access workspace configuration.',
	capabilities: {
		apps: ['configuration'],
		personal_connections: ['personal_whatsapp', 'personal_email']
	},
	grants: {}
});
