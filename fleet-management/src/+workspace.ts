import { workspace } from '@norbital-ai/fuselage';

/**
 * Commercial fleet management workspace: live GPS transponder tracking (Traccar & generic
 * gateways), compressed trip tracks, circle & polygon geofences, compliance-gated dispatch,
 * multi-stop deliveries with Proof of Delivery (POD), public live tracking, and unified
 * vehicle logs for DVIR inspections, maintenance, fuel/tolls, and traffic incidents.
 */
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: ['en', 'zh'],
	currency: 'SGD',
	theme: { palette: 'crisp', accent: 'blue', radius: 'default' },
	apps: ['operations', 'configuration', 'tracking'],
	connections: [
		{
			type: 'whatsapp',
			title: 'Driver & Dispatch WhatsApp',
			description:
				'Receives driver POD photos, pre-trip DVIR defects, fuel receipts, and incident reports for automated filing.'
		},
		{
			type: 'email',
			title: 'Fleet Operations Email',
			description:
				'Receives workshop invoices, statutory inspection certificates, and traffic summons notices for automated filing.'
		}
	],
	ai: {},
	convert: { to: ['pdf'] },
	limits: {
		fleet_read: { act: '300/min', read: '600/min', agent: '60/h' },
		// a token is a guess away from someone's delivery: each address may ask this often
		fleet_tracking: { act: { rate: '120/h', per: 'ip' } }
	}
});
