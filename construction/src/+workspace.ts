import { workspace } from '@norbital-ai/fuselage';

/**
 * Contractor workspace for both main contractors managing subcontractors and subcontractors managing
 * their own projects: structures WhatsApp, email, Autodesk ACC, and BIM IFC inputs into cashflow
 * (contracts, PO/DO/invoices/claims), progression (large-scale WBS schedules with their activity: comments, issues and meetings), and
 * quantifiable BIM + non-BIM cost estimations.
 */
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: ['en', 'zh'],
	currency: 'SGD',
	apps: ['operations', 'configuration'],
	connections: [
		{
			type: 'whatsapp',
			title: 'connections.whatsapp.title',
			description: 'connections.whatsapp.description'
		},
		{
			type: 'email',
			title: 'connections.email.title',
			description: 'connections.email.description'
		}
	],
	personal_connections: [
		{
			type: 'personal_whatsapp',
			policies: ['construction_delivery', 'construction_commercial', 'construction_admin']
		},
		{
			type: 'personal_email',
			policies: ['construction_delivery', 'construction_commercial', 'construction_admin']
		}
	],
	ai: {},
	convert: { to: ['pdf'] },
	limits: {
		construction_read: { act: '600/min', read: '600/min', agent: '100/h' }
	}
});
