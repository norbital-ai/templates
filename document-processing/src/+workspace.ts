import { workspace } from '@norbital-ai/fuselage';

export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: ['en', 'zh'],
	currency: 'SGD',
	apps: ['documents', 'configuration'],
	ai: {},
	convert: { to: ['pdf', 'docx'] }
});
