import { workspace } from '@norbital-ai/fuselage';
/** Treasury and purchasing, with Singapore reporting dates. */
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: ['en', 'zh'],
	apps: ['treasury', 'hedging', 'purchasing', 'configuration'],
	convert: { to: ['pdf'] },
	theme: {
		palette: 'neutral',
		accent: '#1467a6',
		light: { primary: '#1467a6', 'primary-foreground': '#ffffff' },
		dark: { primary: '#3b8fd4', 'primary-foreground': '#0b0e13' }
	}
});
