import { workspace } from '@norbital-ai/fuselage';

export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: ['en', 'zh'],
	currency: 'SGD',
	theme: {
		palette: 'neutral',
		accent: 'amber',
		radius: 'default'
	},
	apps: ['field_ops_controller', 'field_ops_contractor'],
	ai: { embeddings: ['scene', 'default'] },
	connections: [
		{
			type: 'whatsapp',
			title: 'workspace.connections.whatsapp.title',
			description: 'workspace.connections.whatsapp.description'
		}
	],
	limits: {
		field_ops_contractor: { act: '600/min', read: '600/min', agent: '100/h' },
		field_ops_controller: { act: '600/min', read: '600/min', agent: '100/h' },
		field_ops_whatsapp: {
			act: '60/min',
			'envoys.receive': [
				{ rate: '30/min', per: 'sender' },
				{ rate: '300/min', per: 'subject' }
			]
		},
		suspicion_review_automation: { act: '600/min', read: '600/min', agent: '500/h' }
	}
});
