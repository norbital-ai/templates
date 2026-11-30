import { workspace } from '@norbital-ai/fuselage';

/**
 * Company CRM workspace. Documents of the template catalogue are previewed in the browser and rendered to PDF by the
 * host when sent (`convert`); meetings and voice notes are transcribed by the host's ingest (Norbital Convert); research,
 * filing and extraction run on its AI facility.
 */
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: ['en', 'zh'],
	currency: 'SGD',
	apps: ['crm', 'configuration'],
	connections: [
		{
			type: 'email',
			title: 'Sales Inbox',
			description:
				'Syncs shared customer email threads and attachments into CRM activities and deals.'
		},
		{
			type: 'whatsapp',
			title: 'Sales WhatsApp',
			description:
				'Syncs shared customer WhatsApp conversations and voice notes into CRM activities.'
		},
		{
			type: 'telegram',
			title: 'Sales Telegram',
			description: 'Syncs shared customer Telegram messages into CRM activities and deal timelines.'
		},
		{
			type: 'slack',
			title: 'Customer Slack',
			description: 'Syncs customer Slack channels into CRM activities and account updates.'
		},
		{
			type: 'discord',
			title: 'Community Discord',
			description: 'Syncs customer Discord channels into CRM activities and follow-ups.'
		}
	],
	ai: {},
	convert: { to: ['pdf'] }
});
