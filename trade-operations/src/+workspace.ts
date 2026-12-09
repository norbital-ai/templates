import { workspace } from '@norbital-ai/fuselage';
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: ['en', 'zh'],
	currency: 'SGD',
	theme: { palette: 'crisp', accent: 'blue', radius: 'default' },
	convert: { to: ['pdf'] }
});
