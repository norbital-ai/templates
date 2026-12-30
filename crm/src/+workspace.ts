import { workspace } from '@norbital-ai/fuselage';

/**
 * Company CRM workspace. Meetings and voice notes are transcribed by the host's ingest (Norbital Convert); research,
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
			title: 'connections.email.title',
			description: 'connections.email.description'
		},
		{
			type: 'whatsapp',
			title: 'connections.whatsapp.title',
			description: 'connections.whatsapp.description'
		},
		{
			type: 'telegram',
			title: 'connections.telegram.title',
			description: 'connections.telegram.description'
		},
		{
			type: 'slack',
			title: 'connections.slack.title',
			description: 'connections.slack.description'
		},
		{
			type: 'discord',
			title: 'connections.discord.title',
			description: 'connections.discord.description'
		}
	],
	personal_connections: [
		{ type: 'personal_whatsapp', policies: ['sales'] },
		{ type: 'personal_email', policies: ['sales'] }
	],
	ai: {}
});
