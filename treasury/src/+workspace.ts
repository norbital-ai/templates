import { workspace } from '@norbital-ai/fuselage';
/** Treasury and purchasing, with Singapore reporting dates. */
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: ['en', 'zh'],
	apps: ['treasury', 'hedging', 'purchasing', 'configuration'],
	convert: { to: ['pdf'] }
});
