import { workspace } from '@norbital-ai/fuselage';
import { documentLanguages, workspaceCurrency } from './lib/workspace-defaults.js';
export default workspace({
	tz: 'Asia/Singapore',
	locale: 'en-SG',
	languages: documentLanguages,
	currency: workspaceCurrency,
	theme: { palette: 'crisp', accent: 'blue', radius: 'default' },
	convert: { to: ['pdf'] }
});
