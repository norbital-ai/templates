import { secrets } from '@norbital-ai/fuselage';

/** Sealed OAuth client credentials for Autodesk Platform Services / Construction Cloud (ACC). */
export default secrets({
	AUTODESK_CLIENT_ID: {
		label: 'secrets.AUTODESK_CLIENT_ID.label',
		description: 'secrets.AUTODESK_CLIENT_ID.description'
	},
	AUTODESK_CLIENT_SECRET: {
		label: 'secrets.AUTODESK_CLIENT_SECRET.label',
		description: 'secrets.AUTODESK_CLIENT_SECRET.description'
	}
});
